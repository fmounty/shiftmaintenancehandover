-- Step 10 (Wave 4): monthly report and saving with no signal.

-- ---------- Saving with no signal --------------------------------------------
-- Entries written offline are kept on the device and sent later. Each one carries
-- a reference made on the device, so if a send is repeated (signal dropped before
-- the answer came back) it is stored once, not twice.
alter table public.handovers          add column if not exists client_ref uuid unique;
alter table public.handovers          add column if not exists written_offline_at timestamptz;
alter table public.maintenance_issues add column if not exists client_ref uuid unique;
alter table public.maintenance_issues add column if not exists written_offline_at timestamptz;
alter table public.issue_photos       add column if not exists client_ref uuid unique;

create or replace function public.app_handover_save_ref(
  p_token text, p_ref uuid, p_written_at timestamptz, p_data jsonb, p_new_actions jsonb default '[]'::jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); hid uuid;
begin
  if p_ref is null then raise exception 'bad_request'; end if;
  perform pg_advisory_xact_lock(hashtext(p_ref::text));
  select id into hid from public.handovers where client_ref = p_ref;
  if found then return hid; end if;
  hid := public.app_handover_save(p_token, null, p_data, p_new_actions);
  update public.handovers
     set client_ref = p_ref,
         written_offline_at = case when p_written_at between now() - interval '14 days' and now() then p_written_at end
   where id = hid;
  return hid;
end $$;

create or replace function public.app_issue_save_ref(
  p_token text, p_ref uuid, p_written_at timestamptz, p_area public.club_area, p_location text, p_title text,
  p_description text, p_priority public.priority_level, p_flag boolean default false, p_flag_reason text default '')
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); iid uuid;
begin
  if p_ref is null then raise exception 'bad_request'; end if;
  perform pg_advisory_xact_lock(hashtext(p_ref::text));
  select id into iid from public.maintenance_issues where client_ref = p_ref;
  if found then return iid; end if;
  iid := public.app_issue_save(p_token, null, p_area, p_location, p_title, p_description, p_priority, p_flag, p_flag_reason);
  update public.maintenance_issues
     set client_ref = p_ref,
         written_offline_at = case when p_written_at between now() - interval '14 days' and now() then p_written_at end
   where id = iid;
  return iid;
end $$;

create or replace function public.app_issue_photo_add_ref(
  p_token text, p_ref uuid, p_issue uuid, p_mime text, p_data text, p_thumb text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); pid uuid;
begin
  if p_ref is null then raise exception 'bad_request'; end if;
  perform pg_advisory_xact_lock(hashtext(p_ref::text));
  select id into pid from public.issue_photos where client_ref = p_ref;
  if found then return pid; end if;
  pid := public.app_issue_photo_add(p_token, p_issue, p_mime, p_data, p_thumb);
  update public.issue_photos set client_ref = p_ref where id = pid;
  return pid;
end $$;

-- ---------- Monthly report ----------------------------------------------------
-- Headline numbers for any stretch of time (used for the month and the one before).
create or replace function public._period_stats(p_from timestamptz, p_to timestamptz)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'reported',   (select count(*) from maintenance_issues where created_at >= p_from and created_at < p_to),
    'fixed',      (select count(*) from maintenance_issues where resolved_at >= p_from and resolved_at < p_to),
    'flagged',    (select count(*) from maintenance_issues where flagged_at >= p_from and flagged_at < p_to),
    'urgent',     (select count(*) from maintenance_issues where created_at >= p_from and created_at < p_to and priority = 'urgent'),
    'median_fix_days', (select round((percentile_cont(0.5) within group (order by extract(epoch from resolved_at - created_at)) / 86400.0)::numeric, 1)
                          from maintenance_issues where resolved_at >= p_from and resolved_at < p_to),
    'open_at_end', (select count(*) from maintenance_issues where created_at < p_to and (resolved_at is null or resolved_at >= p_to)),
    'handovers',  (select count(*) from handovers where created_at >= p_from and created_at < p_to),
    'handovers_read', (select count(*) from handovers h where created_at >= p_from and created_at < p_to
                         and exists (select 1 from handover_acknowledgements a where a.handover_id = h.id and a.staff_id <> h.author_id)),
    'incidents',  (select count(*) from handovers where created_at >= p_from and created_at < p_to and member_incidents <> ''),
    'first_aid',  (select count(*) from handovers where created_at >= p_from and created_at < p_to and first_aid <> ''),
    'actions_new',  (select count(*) from handover_actions where created_at >= p_from and created_at < p_to),
    'actions_done', (select count(*) from handover_actions where completed_at >= p_from and completed_at < p_to),
    'pm_done',    (select count(*) from pm_log where done_at >= p_from and done_at < p_to),
    'pm_on_time', (select count(*) from pm_log where done_at >= p_from and done_at < p_to
                     and (due_was is null or (done_at at time zone 'Europe/London')::date <= due_was)),
    'notices',    (select count(*) from notices where created_at >= p_from and created_at < p_to))
$$;

create or replace function public.app_monthly_report(p_token text, p_month date default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  me public.staff%rowtype := public._me(p_token);
  m date := date_trunc('month', coalesce(p_month, (now() at time zone 'Europe/London')::date))::date;
  t0 timestamptz := m::timestamp at time zone 'Europe/London';
  t1 timestamptz := (m + interval '1 month')::timestamp at time zone 'Europe/London';
  p0 timestamptz := (m - interval '1 month')::timestamp at time zone 'Europe/London';
  first_month date := (select date_trunc('month', min(created_at) at time zone 'Europe/London')::date from public.handovers);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  return jsonb_build_object(
    'month', m,
    'is_current', now() < t1,
    'first_month', least(coalesce(first_month, m),
                         coalesce((select date_trunc('month', min(created_at) at time zone 'Europe/London')::date from public.maintenance_issues), m)),
    'generated_at', now(),
    'generated_by', me.full_name,
    'stats', public._period_stats(t0, t1),
    'prev', public._period_stats(p0, t0),
    'by_area', coalesce((select jsonb_agg(x order by (x->>'reported')::int desc, x->>'area') from (
        select jsonb_build_object(
          'area', a.area,
          'reported', (select count(*) from maintenance_issues i where i.area = a.area and i.created_at >= t0 and i.created_at < t1),
          'fixed', (select count(*) from maintenance_issues i where i.area = a.area and i.resolved_at >= t0 and i.resolved_at < t1),
          'open_at_end', (select count(*) from maintenance_issues i where i.area = a.area and i.created_at < t1 and (i.resolved_at is null or i.resolved_at >= t1)),
          'median_fix_days', (select round((percentile_cont(0.5) within group (order by extract(epoch from i.resolved_at - i.created_at)) / 86400.0)::numeric, 1)
                                from maintenance_issues i where i.area = a.area and i.resolved_at >= t0 and i.resolved_at < t1)) as x
        from (select unnest(enum_range(null::public.club_area)) as area) a) s
        where (x->>'reported')::int + (x->>'fixed')::int + (x->>'open_at_end')::int > 0), '[]'::jsonb),
    'flagged_list', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'title', i.title, 'area', i.area, 'flagged_at', i.flagged_at, 'status', i.status,
        'fix_days', case when i.resolved_at is not null then round(extract(epoch from i.resolved_at - i.created_at) / 86400.0, 1) end)
        order by i.flagged_at)
      from maintenance_issues i where i.flagged_at >= t0 and i.flagged_at < t1), '[]'::jsonb),
    'still_open', coalesce((select jsonb_agg(x order by (x->>'days')::int desc) from (
        select jsonb_build_object('id', i.id, 'title', i.title, 'area', i.area, 'priority', i.priority, 'flagged', i.flagged,
               'days', ((least(t1, now()) at time zone 'Europe/London')::date - (i.created_at at time zone 'Europe/London')::date)) as x
        from maintenance_issues i where i.created_at < t1 and (i.resolved_at is null or i.resolved_at >= t1)
        order by i.created_at limit 8) s), '[]'::jsonb),
    'repeat_spots', coalesce((select jsonb_agg(jsonb_build_object('area', area, 'location', loc, 'count', n) order by n desc) from (
        select area, min(location) as loc, count(*) as n from maintenance_issues
        where created_at >= t0 and created_at < t1 and trim(location) <> ''
        group by area, lower(trim(location)) having count(*) >= 2 order by count(*) desc limit 6) s), '[]'::jsonb),
    'incidents', coalesce((select jsonb_agg(jsonb_build_object(
        'id', h.id, 'shift_date', h.shift_date, 'author', s.full_name,
        'incident', left(h.member_incidents, 400), 'first_aid', left(h.first_aid, 400)) order by h.shift_date, h.created_at)
      from handovers h join staff s on s.id = h.author_id
      where h.created_at >= t0 and h.created_at < t1 and (h.member_incidents <> '' or h.first_aid <> '')), '[]'::jsonb),
    'handover_authors', coalesce((select jsonb_agg(jsonb_build_object('name', s.full_name, 'count', n) order by n desc, s.full_name) from (
        select author_id, count(*) as n from handovers where created_at >= t0 and created_at < t1 group by author_id) c
        join staff s on s.id = c.author_id), '[]'::jsonb),
    'pm_overdue_now', case when now() < t1 then (select count(*) from pm_tasks where active and next_due < (now() at time zone 'Europe/London')::date) end
  );
end $$;

revoke all on function public._period_stats(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function
  public.app_handover_save_ref(text, uuid, timestamptz, jsonb, jsonb),
  public.app_issue_save_ref(text, uuid, timestamptz, public.club_area, text, text, text, public.priority_level, boolean, text),
  public.app_issue_photo_add_ref(text, uuid, uuid, text, text, text),
  public.app_monthly_report(text, date)
  to anon, authenticated;
