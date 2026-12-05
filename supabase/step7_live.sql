-- =====================================================================
-- Step 7 – live updates: a cheap "has anything changed?" check the app
-- polls every 45 seconds, plus badge counts for the menu.
-- =====================================================================
create or replace function public.app_pulse(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); latest uuid; sig text;
begin
  select id into latest from public.handovers order by shift_date desc, created_at desc limit 1;
  sig := md5(concat_ws('|',
    (select max(changed_at) from public.audit_log),
    (select max(created_at) from public.maintenance_comments),
    (select max(acknowledged_at) from public.handover_acknowledgements),
    (select max(answered_at) from public.checklist_answers),
    (select max(read_at) from public.notice_reads where staff_id = me.id)));
  return jsonb_build_object(
    'sig', sig,
    'unread_notices', (select count(*) from public.notices n
                        where (n.expires_on is null or n.expires_on >= (now() at time zone 'Europe/London')::date)
                          and not exists (select 1 from public.notice_reads r where r.notice_id = n.id and r.staff_id = me.id)),
    'unread_handover', latest is not null
                       and not exists (select 1 from public.handovers h where h.id = latest and h.author_id = me.id)
                       and not exists (select 1 from public.handover_acknowledgements a where a.handover_id = latest and a.staff_id = me.id),
    'flagged', (select count(*) from public.maintenance_issues where flagged and status <> 'resolved'),
    'my_actions', (select count(*) from public.handover_actions where status = 'open' and assignee_id = me.id));
end $$;
grant execute on function public.app_pulse(text) to anon, authenticated;
