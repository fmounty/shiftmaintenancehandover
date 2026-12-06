-- Step 16 (06/12/2026): email the Alerts list when an issue is resolved.
-- The payload now also says who resolved it, when, and their note.
-- The email log no longer refuses unflagged issues (every new issue is emailed since step 14).

create or replace function public.app_flag_email_payload(p_token text, p_issue uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token); i public.maintenance_issues%rowtype; r record;
begin
  select * into i from public.maintenance_issues where id = p_issue;
  if not found then raise exception 'not_found'; end if;
  select c.created_at, s.full_name,
         nullif(btrim(substr(c.body, length('resolved') + 1), E' \n\r\t'), '') as note
    into r
    from public.maintenance_comments c left join public.staff s on s.id = c.author_id
   where c.issue_id = i.id and c.kind = 'status' and split_part(c.body, E'\n', 1) = 'resolved'
   order by c.created_at desc limit 1;
  return jsonb_build_object(
    'caller_name', me.full_name,
    'issue', to_jsonb(i) || jsonb_build_object(
       'reporter_name', (select full_name from public.staff where id = i.reported_by),
       'flagger_name', (select full_name from public.staff where id = i.flagged_by),
       'resolver_name', r.full_name,
       'resolved_note', r.note,
       'resolved_logged_at', r.created_at),
    'recipients', coalesce((select jsonb_agg(email) from public.notification_recipients where active), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('mime', mime, 'data', public._b64(data)) order by created_at)
                          from (select * from public.issue_photos where issue_id = i.id order by created_at limit 4) p), '[]'::jsonb));
end $$;

create or replace function public.app_flag_email_log(p_token text, p_issue uuid, p_recipients text[], p_success boolean, p_detail text)
returns void language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not exists (select 1 from public.maintenance_issues where id = p_issue) then raise exception 'not_found'; end if;
  insert into public.notification_log (issue_id, recipients, success, detail)
  values (p_issue, coalesce(p_recipients, '{}'), coalesce(p_success, false), left(coalesce(p_detail, ''), 500));
end $$;

grant execute on function public.app_flag_email_payload(text, uuid) to anon, authenticated;
grant execute on function public.app_flag_email_log(text, uuid, text[], boolean, text) to anon, authenticated;
