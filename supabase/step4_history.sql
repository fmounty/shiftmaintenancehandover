-- =====================================================================
-- Step 4 – history and search, plus a plain-English activity log for managers
-- (applied after step3_maintenance.sql)
-- =====================================================================

-- Handovers matching a keyword (any text field or action), date range (shift date) and author.
create or replace function public.app_search_handovers(p_token text, p_q text default '', p_from date default null,
                                                       p_to date default null, p_person uuid default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); q text := '%' || coalesce(trim(p_q), '') || '%';
begin
  return coalesce((
    select jsonb_agg(public._handover_json(h, me) - array['actions_completed','member_incidents','first_aid',
                       'pool_checks','opening_closing_checks','other_notes','on_duty']
                     order by h.shift_date desc, h.created_at desc)
      from public.handovers h
     where h.id in (select h.id from public.handovers h
             where (p_from is null or h.shift_date >= p_from)
               and (p_to is null or h.shift_date <= p_to)
               and (p_person is null or h.author_id = p_person)
               and (coalesce(trim(p_q), '') = '' or
                    concat_ws(' ', h.on_duty, h.summary, h.actions_completed, h.member_incidents, h.first_aid,
                              h.pool_checks, h.opening_closing_checks, h.other_notes) ilike q
                    or exists (select 1 from public.handover_actions a where a.handover_id = h.id and a.description ilike q))
             order by h.shift_date desc, h.created_at desc
             limit 200)
  ), '[]'::jsonb);
end $$;

-- Issues matching a keyword (title, details, spot, updates), date reported, reporter, area and status.
create or replace function public.app_search_issues(p_token text, p_q text default '', p_from date default null,
                                                    p_to date default null, p_person uuid default null,
                                                    p_area public.club_area default null, p_status public.issue_status default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); q text := '%' || coalesce(trim(p_q), '') || '%';
begin
  return coalesce((
    select jsonb_agg(public._issue_json(i, me) order by i.created_at desc)
      from public.maintenance_issues i
     where i.id in (select i.id from public.maintenance_issues i
             where (p_from is null or (i.created_at at time zone 'Europe/London')::date >= p_from)
               and (p_to is null or (i.created_at at time zone 'Europe/London')::date <= p_to)
               and (p_person is null or i.reported_by = p_person)
               and (p_area is null or i.area = p_area)
               and (p_status is null or i.status = p_status)
               and (coalesce(trim(p_q), '') = '' or
                    concat_ws(' ', i.title, i.description, i.location, i.flag_reason) ilike q
                    or exists (select 1 from public.maintenance_comments c where c.issue_id = i.id and c.kind in ('note','status') and c.body ilike q))
             order by i.created_at desc
             limit 300)
  ), '[]'::jsonb);
end $$;

-- What changed, by whom, in plain terms (managers only).
create or replace function public.app_activity(p_token text, p_from date default null, p_to date default null, p_person uuid default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'at', l.changed_at, 'who', s.full_name, 'table', l.table_name, 'action', l.action, 'record_id', l.record_id,
             'link_id', case l.table_name when 'handover_actions' then coalesce(l.new_data, l.old_data)->>'handover_id' else l.record_id::text end,
             'label', case l.table_name
                 when 'handovers' then 'Handover for ' || to_char((coalesce(l.new_data, l.old_data)->>'shift_date')::date, 'DD/MM/YYYY')
                 when 'handover_actions' then coalesce(l.new_data, l.old_data)->>'description'
                 when 'maintenance_issues' then coalesce(l.new_data, l.old_data)->>'title'
                 when 'staff' then coalesce(l.new_data, l.old_data)->>'full_name' || ' (' || (coalesce(l.new_data, l.old_data)->>'username') || ')'
                 when 'notification_recipients' then coalesce(l.new_data, l.old_data)->>'name'
                 else '' end,
             'changed', case when l.action = 'UPDATE' then (
                 select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from jsonb_object_keys(l.new_data) k
                  where k not in ('updated_at', 'last_login_at') and l.new_data->k is distinct from l.old_data->k) end)
           order by l.changed_at desc)
      from (select * from public.audit_log l
             where (p_from is null or (l.changed_at at time zone 'Europe/London')::date >= p_from)
               and (p_to is null or (l.changed_at at time zone 'Europe/London')::date <= p_to)
               and (p_person is null or l.changed_by = p_person)
               -- sign-ins only touch last_login_at: leave them out
               and not (l.table_name = 'staff' and l.action = 'UPDATE'
                        and (l.new_data - 'last_login_at') = (l.old_data - 'last_login_at'))
             order by l.changed_at desc
             limit 300) l
      left join public.staff s on s.id = l.changed_by
  ), '[]'::jsonb);
end $$;

grant execute on function
  public.app_search_handovers(text, text, date, date, uuid),
  public.app_search_issues(text, text, date, date, uuid, public.club_area, public.issue_status),
  public.app_activity(text, date, date, uuid)
  to anon, authenticated;
