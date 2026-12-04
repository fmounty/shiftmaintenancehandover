-- =====================================================================
-- Step 3 – maintenance log, status changes, comments and flagging
-- (applied after step2_handovers.sql)
-- =====================================================================

-- Timeline entries: a comment can be a note, or record a change.
alter table public.maintenance_comments add column if not exists kind text not null default 'note'
  check (kind in ('note', 'status', 'flag', 'unflag', 'created', 'edited'));

create or replace function public._issue_json(i public.maintenance_issues, me public.staff)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(i) || jsonb_build_object(
    'reporter_name', (select full_name from public.staff where id = i.reported_by),
    'flagger_name', (select full_name from public.staff where id = i.flagged_by),
    'can_edit', i.reported_by = me.id or public._is_manager(me.role),
    'can_delete', public._is_manager(me.role),
    'comment_count', (select count(*) from public.maintenance_comments c where c.issue_id = i.id and c.kind = 'note'))
$$;

create or replace function public._issue_note(p_issue uuid, p_kind text, p_body text)
returns void language sql security definer set search_path = public as $$
  insert into public.maintenance_comments (issue_id, author_id, body, kind)
  values (p_issue, public._current_staff(), coalesce(p_body, ''), p_kind)
$$;

-- p_filter: 'open' (not resolved), 'flagged', 'resolved' or 'all'. p_area optional.
create or replace function public.app_issue_list(p_token text, p_filter text default 'open', p_area public.club_area default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(public._issue_json(i, me) order by
             (i.status = 'resolved'), i.flagged desc,
             case i.priority when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end,
             coalesce(i.resolved_at, i.created_at) desc)
      from public.maintenance_issues i
     where (p_area is null or i.area = p_area)
       and case coalesce(p_filter, 'open')
             when 'open' then i.status <> 'resolved'
             when 'flagged' then i.flagged and i.status <> 'resolved'
             when 'resolved' then i.status = 'resolved'
             else true end
     limit 300
  ), '[]'::jsonb);
end $$;

create or replace function public.app_issue_get(p_token text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); i public.maintenance_issues%rowtype;
begin
  select * into i from public.maintenance_issues where id = p_id;
  if not found then raise exception 'not_found'; end if;
  return public._issue_json(i, me) || jsonb_build_object(
    'timeline', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'body', c.body, 'created_at', c.created_at,
                                   'author_name', s.full_name) order by c.created_at)
                            from public.maintenance_comments c left join public.staff s on s.id = c.author_id
                           where c.issue_id = i.id), '[]'::jsonb),
    'emails', case when public._is_manager(me.role) then coalesce((
                select jsonb_agg(jsonb_build_object('sent_at', n.sent_at, 'recipients', n.recipients, 'success', n.success,
                                 'detail', case when n.success then '' else left(n.detail, 200) end) order by n.sent_at desc)
                  from public.notification_log n where n.issue_id = i.id), '[]'::jsonb) end);
end $$;

-- Report (p_id null) or edit an issue. Reporting can flag it straight away.
create or replace function public.app_issue_save(p_token text, p_id uuid, p_area public.club_area, p_location text, p_title text,
                                                 p_description text, p_priority public.priority_level,
                                                 p_flag boolean default false, p_flag_reason text default '')
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); cur public.maintenance_issues%rowtype; iid uuid;
begin
  if coalesce(trim(p_title), '') = '' or p_area is null then raise exception 'bad_request'; end if;
  if p_id is null then
    insert into public.maintenance_issues (area, location, title, description, priority, reported_by, flagged, flag_reason)
    values (p_area, trim(coalesce(p_location, '')), trim(p_title), trim(coalesce(p_description, '')),
            coalesce(p_priority, 'medium'), me.id, coalesce(p_flag, false), trim(coalesce(p_flag_reason, '')))
    returning id into iid;
    perform public._issue_note(iid, 'created', '');
    if coalesce(p_flag, false) then perform public._issue_note(iid, 'flag', trim(coalesce(p_flag_reason, ''))); end if;
  else
    select * into cur from public.maintenance_issues where id = p_id;
    if not found then raise exception 'not_found'; end if;
    if cur.reported_by <> me.id and not public._is_manager(me.role) then raise exception 'forbidden'; end if;
    update public.maintenance_issues
       set area = p_area, location = trim(coalesce(p_location, '')), title = trim(p_title),
           description = trim(coalesce(p_description, '')), priority = coalesce(p_priority, priority)
     where id = p_id;
    perform public._issue_note(p_id, 'edited', '');
    iid := p_id;
  end if;
  return iid;
end $$;

create or replace function public.app_issue_set_status(p_token text, p_id uuid, p_status public.issue_status, p_note text default '')
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); cur public.maintenance_issues%rowtype;
begin
  select * into cur from public.maintenance_issues where id = p_id;
  if not found then raise exception 'not_found'; end if;
  if cur.status = p_status then return; end if;
  update public.maintenance_issues
     set status = p_status,
         -- a resolved issue no longer needs to be flagged
         flagged = case when p_status = 'resolved' then false else flagged end
   where id = p_id;
  perform public._issue_note(p_id, 'status', p_status::text || case when coalesce(trim(p_note), '') <> '' then E'\n' || trim(p_note) else '' end);
end $$;

-- Flag (emails are sent by the notify-flagged-issue function afterwards) or remove the flag.
create or replace function public.app_issue_flag(p_token text, p_id uuid, p_flag boolean, p_reason text default '')
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); cur public.maintenance_issues%rowtype;
begin
  select * into cur from public.maintenance_issues where id = p_id;
  if not found then raise exception 'not_found'; end if;
  if p_flag and cur.status = 'resolved' then raise exception 'bad_request'; end if;
  if cur.flagged = p_flag then return; end if;
  update public.maintenance_issues
     set flagged = p_flag, flag_reason = case when p_flag then trim(coalesce(p_reason, '')) else flag_reason end
   where id = p_id;
  perform public._issue_note(p_id, case when p_flag then 'flag' else 'unflag' end, trim(coalesce(p_reason, '')));
end $$;

create or replace function public.app_issue_comment(p_token text, p_id uuid, p_body text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if coalesce(trim(p_body), '') = '' or length(p_body) > 5000 then raise exception 'bad_request'; end if;
  if not exists (select 1 from public.maintenance_issues where id = p_id) then raise exception 'not_found'; end if;
  perform public._issue_note(p_id, 'note', trim(p_body));
end $$;

create or replace function public.app_issue_delete(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  delete from public.maintenance_issues where id = p_id;
end $$;

revoke execute on function public._issue_json(public.maintenance_issues, public.staff), public._issue_note(uuid, text, text)
  from public, anon, authenticated;
grant execute on function
  public.app_issue_list(text, text, public.club_area), public.app_issue_get(text, uuid),
  public.app_issue_save(text, uuid, public.club_area, text, text, text, public.priority_level, boolean, text),
  public.app_issue_set_status(text, uuid, public.issue_status, text), public.app_issue_flag(text, uuid, boolean, text),
  public.app_issue_comment(text, uuid, text), public.app_issue_delete(text, uuid)
  to anon, authenticated;

-- ---------- Email function support (no admin key needed) --------------
create or replace function public.app_flag_email_payload(p_token text, p_issue uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); i public.maintenance_issues%rowtype;
begin
  select * into i from public.maintenance_issues where id = p_issue;
  if not found then raise exception 'not_found'; end if;
  if not i.flagged then raise exception 'not_flagged'; end if;
  return jsonb_build_object(
    'caller_name', me.full_name,
    'issue', to_jsonb(i) || jsonb_build_object(
       'reporter_name', (select full_name from public.staff where id = i.reported_by),
       'flagger_name', (select full_name from public.staff where id = i.flagged_by)),
    'recipients', coalesce((select jsonb_agg(email) from public.notification_recipients where active), '[]'::jsonb));
end $$;

create or replace function public.app_flag_email_log(p_token text, p_issue uuid, p_recipients text[], p_success boolean, p_detail text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not exists (select 1 from public.maintenance_issues where id = p_issue and flagged) then raise exception 'not_flagged'; end if;
  insert into public.notification_log (issue_id, recipients, success, detail)
  values (p_issue, coalesce(p_recipients, '{}'), coalesce(p_success, false), left(coalesce(p_detail, ''), 500));
end $$;

grant execute on function public.app_flag_email_payload(text, uuid), public.app_flag_email_log(text, uuid, text[], boolean, text)
  to anon, authenticated;
