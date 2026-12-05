-- =====================================================================
-- Step 8 – insights (trends and stats) and planned maintenance
-- =====================================================================

-- ---------- Insights --------------------------------------------------
-- Everything for the Insights page in one call. p_days = the period for totals (e.g. 90).
create or replace function public.app_insights(p_token text, p_days int default 90)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
        d int := least(greatest(coalesce(p_days, 90), 7), 730);
        since timestamptz := now() - make_interval(days => d);
        wk0 date := (date_trunc('week', now() at time zone 'Europe/London') - interval '11 weeks')::date;
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  return jsonb_build_object(
    'days', d,
    -- last 12 weeks, Monday-based
    'weekly', (select jsonb_agg(jsonb_build_object(
                  'week', w::date,
                  'reported', (select count(*) from public.maintenance_issues i
                                where (i.created_at at time zone 'Europe/London')::date >= w and (i.created_at at time zone 'Europe/London')::date < w + 7),
                  'fixed', (select count(*) from public.maintenance_issues i
                             where (i.resolved_at at time zone 'Europe/London')::date >= w and (i.resolved_at at time zone 'Europe/London')::date < w + 7))
                order by w)
                 from (select g::date w from generate_series(wk0::timestamp, (wk0 + 77)::timestamp, interval '7 days') g) s),
    'issues', jsonb_build_object(
        'reported', (select count(*) from public.maintenance_issues where created_at >= since),
        'fixed', (select count(*) from public.maintenance_issues where resolved_at >= since),
        'open', (select count(*) from public.maintenance_issues where status <> 'resolved'),
        'flagged', (select count(*) from public.maintenance_issues where flagged_at >= since),
        'oldest_open_days', (select floor(extract(epoch from now() - min(created_at)) / 86400) from public.maintenance_issues where status <> 'resolved'),
        'median_fix_hours', (select round((percentile_cont(.5) within group (order by extract(epoch from resolved_at - created_at) / 3600))::numeric, 1)
                               from public.maintenance_issues where resolved_at >= since)),
    'fix_by_area', coalesce((select jsonb_agg(x order by x->>'area') from (
        select jsonb_build_object('area', area, 'fixed', count(*),
                 'median_hours', round((percentile_cont(.5) within group (order by extract(epoch from resolved_at - created_at) / 3600))::numeric, 1)) x
          from public.maintenance_issues where resolved_at >= since group by area) t), '[]'::jsonb),
    'open_by_area', coalesce((select jsonb_object_agg(area, n) from (
        select area, count(*) n from public.maintenance_issues where status <> 'resolved' group by area) t), '{}'::jsonb),
    'open_by_priority', coalesce((select jsonb_object_agg(priority, n) from (
        select priority, count(*) n from public.maintenance_issues where status <> 'resolved' group by priority) t), '{}'::jsonb),
    -- the same spot coming up again and again
    'repeat_spots', coalesce((select jsonb_agg(x order by (x->>'count')::int desc, x->>'last' desc) from (
        select jsonb_build_object('area', area, 'location', min(location), 'count', count(*),
                 'open', count(*) filter (where status <> 'resolved'), 'last', max(created_at),
                 'titles', (array_agg(title order by created_at desc))[1:3]) x
          from public.maintenance_issues
         where created_at >= since and trim(location) <> ''
         group by area, lower(trim(location)) having count(*) >= 2
         order by count(*) desc limit 8) t), '[]'::jsonb),
    'handovers', jsonb_build_object(
        'written', (select count(*) from public.handovers where created_at >= since),
        'acknowledged', (select count(*) from public.handovers h where created_at >= since
                           and exists (select 1 from public.handover_acknowledgements a where a.handover_id = h.id)),
        'median_hours_to_read', (select round((percentile_cont(.5) within group (order by hrs))::numeric, 1) from (
             select extract(epoch from min(a.acknowledged_at) - h.created_at) / 3600 hrs
               from public.handovers h join public.handover_acknowledgements a on a.handover_id = h.id
              where h.created_at >= since group by h.id, h.created_at) t),
        'by_author', coalesce((select jsonb_agg(x order by (x->>'count')::int desc) from (
             select jsonb_build_object('name', s.full_name, 'count', count(*)) x
               from public.handovers h join public.staff s on s.id = h.author_id
              where h.created_at >= since group by s.full_name order by count(*) desc limit 10) t), '[]'::jsonb)),
    'actions', jsonb_build_object(
        'created', (select count(*) from public.handover_actions where created_at >= since),
        'done', (select count(*) from public.handover_actions where created_at >= since and status = 'done'),
        'open', (select count(*) from public.handover_actions where status = 'open'),
        'median_hours_to_done', (select round((percentile_cont(.5) within group (order by extract(epoch from completed_at - created_at) / 3600))::numeric, 1)
                                   from public.handover_actions where completed_at >= since)),
    'emails_sent', (select count(*) from public.notification_log where success and sent_at >= since)
  );
end $$;

-- ---------- Planned maintenance ---------------------------------------
create table public.pm_tasks (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (length(title) between 1 and 140),
  area        public.club_area not null,
  location    text not null default '',
  notes       text not null default '',
  every_n     int not null check (every_n between 1 and 365),
  unit        text not null check (unit in ('day', 'week', 'month')),
  next_due    date not null,
  active      boolean not null default true,
  created_by  uuid references public.staff(id),
  created_at  timestamptz not null default now()
);
create table public.pm_log (
  id        uuid primary key default gen_random_uuid(),
  task_id   uuid not null references public.pm_tasks(id) on delete cascade,
  done_by   uuid not null references public.staff(id),
  done_at   timestamptz not null default now(),
  due_was   date,
  note      text not null default ''
);
create index on public.pm_log (task_id, done_at desc);
alter table public.pm_tasks enable row level security;
alter table public.pm_log enable row level security;
create trigger audit_pm_tasks after insert or update or delete on public.pm_tasks for each row execute function public.write_audit();

create or replace function public._london_today() returns date
language sql stable set search_path = public as $$ select (now() at time zone 'Europe/London')::date $$;

create or replace function public._pm_json(t public.pm_tasks, me public.staff)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(t) || jsonb_build_object(
    'days_until', t.next_due - public._london_today(),
    'state', case when not t.active then 'paused'
                  when t.next_due < public._london_today() then 'overdue'
                  when t.next_due = public._london_today() then 'today'
                  when t.next_due <= public._london_today() + 7 then 'soon'
                  else 'later' end,
    'last_done', (select jsonb_build_object('at', l.done_at, 'by', s.full_name, 'note', l.note)
                    from public.pm_log l join public.staff s on s.id = l.done_by
                   where l.task_id = t.id order by l.done_at desc limit 1),
    'can_edit', public._is_manager(me.role))
$$;

create or replace function public.app_pm_list(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((select jsonb_agg(public._pm_json(t, me) order by t.active desc, t.next_due, t.title) from public.pm_tasks t), '[]'::jsonb);
end $$;

create or replace function public.app_pm_save(p_token text, p_id uuid, p_title text, p_area public.club_area, p_location text,
                                              p_notes text, p_every int, p_unit text, p_next_due date, p_active boolean)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); tid uuid;
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  if coalesce(trim(p_title), '') = '' or p_area is null or p_every is null or p_every < 1 or p_unit not in ('day', 'week', 'month') then
    raise exception 'bad_request';
  end if;
  if p_id is null then
    insert into public.pm_tasks (title, area, location, notes, every_n, unit, next_due, active, created_by)
    values (trim(p_title), p_area, trim(coalesce(p_location, '')), trim(coalesce(p_notes, '')), p_every, p_unit,
            coalesce(p_next_due, public._london_today()), coalesce(p_active, true), me.id)
    returning id into tid;
  else
    update public.pm_tasks set title = trim(p_title), area = p_area, location = trim(coalesce(p_location, '')), notes = trim(coalesce(p_notes, '')),
           every_n = p_every, unit = p_unit, next_due = coalesce(p_next_due, next_due), active = coalesce(p_active, true)
     where id = p_id returning id into tid;
    if tid is null then raise exception 'not_found'; end if;
  end if;
  return tid;
end $$;

-- Mark a job done: logs it and moves the due date on from today.
create or replace function public.app_pm_done(p_token text, p_id uuid, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); t public.pm_tasks%rowtype; nxt date;
begin
  select * into t from public.pm_tasks where id = p_id;
  if not found then raise exception 'not_found'; end if;
  nxt := (public._london_today() + case t.unit when 'day' then make_interval(days => t.every_n)
                                               when 'week' then make_interval(weeks => t.every_n)
                                               else make_interval(months => t.every_n) end)::date;
  insert into public.pm_log (task_id, done_by, due_was, note) values (t.id, me.id, t.next_due, left(coalesce(trim(p_note), ''), 1000));
  update public.pm_tasks set next_due = nxt where id = t.id returning * into t;
  return public._pm_json(t, me);
end $$;

create or replace function public.app_pm_history(p_token text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('done_at', l.done_at, 'by', s.full_name, 'note', l.note, 'due_was', l.due_was,
                                     'late_days', greatest(0, (l.done_at at time zone 'Europe/London')::date - l.due_was)) order by l.done_at desc)
                     from (select * from public.pm_log where task_id = p_id order by done_at desc limit 30) l
                     join public.staff s on s.id = l.done_by), '[]'::jsonb);
end $$;

create or replace function public.app_pm_delete(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  delete from public.pm_tasks where id = p_id;
end $$;

-- Menu badge and dashboard: how many planned jobs are due today or overdue.
create or replace function public.app_pulse(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); latest uuid; sig text;
begin
  select id into latest from public.handovers order by shift_date desc, created_at desc limit 1;
  sig := md5(concat_ws('|',
    (select max(changed_at) from public.audit_log),
    (select max(created_at) from public.maintenance_comments),
    (select max(acknowledged_at) from public.handover_acknowledgements),
    (select max(done_at) from public.pm_log),
    (select max(read_at) from public.notice_reads where staff_id = me.id),
    public._london_today()));
  return jsonb_build_object(
    'sig', sig,
    'unread_notices', (select count(*) from public.notices n
                        where (n.expires_on is null or n.expires_on >= public._london_today())
                          and not exists (select 1 from public.notice_reads r where r.notice_id = n.id and r.staff_id = me.id)),
    'unread_handover', latest is not null
                       and not exists (select 1 from public.handovers h where h.id = latest and h.author_id = me.id)
                       and not exists (select 1 from public.handover_acknowledgements a where a.handover_id = latest and a.staff_id = me.id),
    'flagged', (select count(*) from public.maintenance_issues where flagged and status <> 'resolved'),
    'my_actions', (select count(*) from public.handover_actions where status = 'open' and assignee_id = me.id),
    'pm_due', (select count(*) from public.pm_tasks where active and next_due <= public._london_today()));
end $$;

revoke execute on function public._pm_json(public.pm_tasks, public.staff), public._london_today() from public, anon, authenticated;
grant execute on function
  public.app_insights(text, int), public.app_pm_list(text),
  public.app_pm_save(text, uuid, text, public.club_area, text, text, int, text, date, boolean),
  public.app_pm_done(text, uuid, text), public.app_pm_history(text, uuid), public.app_pm_delete(text, uuid),
  public.app_pulse(text)
  to anon, authenticated;
