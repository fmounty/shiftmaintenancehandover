-- =====================================================================
-- Step 6 – shift checklists (opening, closing, pool readings…)
-- Admins edit the lists in the app. Items are either a tick, or a reading
-- with an optional safe range (e.g. pH 7.2–7.6) that is flagged if outside.
-- =====================================================================

create table public.checklist_templates (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (length(name) between 1 and 80),
  description  text not null default '',
  active       boolean not null default true,
  sort         int not null default 0,
  created_at   timestamptz not null default now()
);

create table public.checklist_items (
  id           uuid primary key default gen_random_uuid(),
  template_id  uuid not null references public.checklist_templates(id) on delete cascade,
  label        text not null check (length(label) between 1 and 200),
  hint         text not null default '',
  kind         text not null default 'tick' check (kind in ('tick', 'reading')),
  unit         text not null default '',
  min_value    numeric,
  max_value    numeric,
  sort         int not null default 0,
  active       boolean not null default true
);
create index on public.checklist_items (template_id, sort);

create table public.checklist_runs (
  id            uuid primary key default gen_random_uuid(),
  template_id   uuid not null references public.checklist_templates(id) on delete cascade,
  shift_date    date not null default (now() at time zone 'Europe/London')::date,
  started_by    uuid not null references public.staff(id),
  started_at    timestamptz not null default now(),
  completed_by  uuid references public.staff(id),
  completed_at  timestamptz,
  notes         text not null default ''
);
create index on public.checklist_runs (shift_date desc, template_id);

create table public.checklist_answers (
  run_id       uuid not null references public.checklist_runs(id) on delete cascade,
  item_id      uuid not null references public.checklist_items(id) on delete cascade,
  done         boolean,
  value        numeric,
  note         text not null default '',
  answered_by  uuid not null references public.staff(id),
  answered_at  timestamptz not null default now(),
  primary key (run_id, item_id)
);

alter table public.checklist_templates enable row level security;
alter table public.checklist_items     enable row level security;
alter table public.checklist_runs      enable row level security;
alter table public.checklist_answers   enable row level security;
create trigger audit_checklist_templates after insert or update or delete on public.checklist_templates for each row execute function public.write_audit();
create trigger audit_checklist_runs      after insert or update or delete on public.checklist_runs      for each row execute function public.write_audit();

-- Items that belong to a run: everything active now, plus anything already answered.
create or replace function public._run_items(p_run uuid)
returns setof public.checklist_items language sql stable security definer set search_path = public as $$
  select i.* from public.checklist_items i
    join public.checklist_runs r on r.template_id = i.template_id and r.id = p_run
   where i.active or exists (select 1 from public.checklist_answers a where a.run_id = p_run and a.item_id = i.id)
   order by i.sort, i.label
$$;

create or replace function public._out_of_range(i public.checklist_items, v numeric)
returns boolean language sql immutable set search_path = public as $$
  select i.kind = 'reading' and v is not null and ((i.min_value is not null and v < i.min_value) or (i.max_value is not null and v > i.max_value))
$$;

-- Progress and problems for one run.
create or replace function public._run_summary(p_run uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with it as (
    select i.*, a.done, a.value, a.note, (a.item_id is not null) as answered
      from public._run_items(p_run) i
      left join public.checklist_answers a on a.run_id = p_run and a.item_id = i.id)
  select jsonb_build_object(
    'total', (select count(*) from it),
    'answered', (select count(*) from it where answered and (kind = 'reading' and value is not null or kind = 'tick' and done is not null)),
    'not_done', coalesce((select jsonb_agg(label order by sort) from it where kind = 'tick' and done is false), '[]'::jsonb),
    'missing', coalesce((select jsonb_agg(label order by sort) from it
                          where (kind = 'tick' and done is null) or (kind = 'reading' and value is null)), '[]'::jsonb),
    'out_of_range', coalesce((select jsonb_agg(jsonb_build_object('label', label, 'value', value, 'unit', unit,
                                  'min', min_value, 'max', max_value) order by sort)
                               from it where kind = 'reading' and value is not null
                                and ((min_value is not null and value < min_value) or (max_value is not null and value > max_value))), '[]'::jsonb))
$$;

create or replace function public._run_json(r public.checklist_runs)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', r.id, 'template_id', r.template_id, 'shift_date', r.shift_date,
    'template_name', (select name from public.checklist_templates where id = r.template_id),
    'started_by', (select full_name from public.staff where id = r.started_by), 'started_at', r.started_at,
    'completed_by', (select full_name from public.staff where id = r.completed_by), 'completed_at', r.completed_at,
    'notes', r.notes, 'summary', public._run_summary(r.id))
$$;

-- Today's checklists with their runs.
create or replace function public.app_checklists_today(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', t.id, 'name', t.name, 'description', t.description,
             'item_count', (select count(*) from public.checklist_items i where i.template_id = t.id and i.active),
             'runs', coalesce((select jsonb_agg(public._run_json(r) order by r.started_at)
                                 from public.checklist_runs r
                                where r.template_id = t.id and r.shift_date = (now() at time zone 'Europe/London')::date), '[]'::jsonb))
           order by t.sort, t.name)
      from public.checklist_templates t where t.active
  ), '[]'::jsonb);
end $$;

create or replace function public.app_checklist_start(p_token text, p_template uuid)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); rid uuid;
begin
  if not exists (select 1 from public.checklist_templates where id = p_template and active) then raise exception 'not_found'; end if;
  insert into public.checklist_runs (template_id, started_by) values (p_template, me.id) returning id into rid;
  return rid;
end $$;

create or replace function public.app_checklist_run_get(p_token text, p_run uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); r public.checklist_runs%rowtype;
begin
  select * into r from public.checklist_runs where id = p_run;
  if not found then raise exception 'not_found'; end if;
  return public._run_json(r) || jsonb_build_object(
    'description', (select description from public.checklist_templates where id = r.template_id),
    'can_discard', r.completed_at is null and (r.started_by = me.id or public._is_manager(me.role)),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
                'id', i.id, 'label', i.label, 'hint', i.hint, 'kind', i.kind, 'unit', i.unit,
                'min', i.min_value, 'max', i.max_value, 'done', a.done, 'value', a.value, 'note', a.note,
                'answered_by', s.full_name, 'answered_at', a.answered_at,
                'out_of_range', public._out_of_range(i, a.value)) order by i.sort, i.label)
              from public._run_items(r.id) i
              left join public.checklist_answers a on a.run_id = r.id and a.item_id = i.id
              left join public.staff s on s.id = a.answered_by), '[]'::jsonb));
end $$;

-- Save one answer. p_clear removes it.
create or replace function public.app_checklist_answer(p_token text, p_run uuid, p_item uuid, p_done boolean, p_value numeric,
                                                       p_note text default '', p_clear boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); r public.checklist_runs%rowtype; i public.checklist_items%rowtype;
begin
  select * into r from public.checklist_runs where id = p_run;
  if not found then raise exception 'not_found'; end if;
  if r.completed_at is not null then raise exception 'run_completed'; end if;
  select * into i from public.checklist_items where id = p_item and template_id = r.template_id;
  if not found then raise exception 'not_found'; end if;
  if coalesce(p_clear, false) then
    delete from public.checklist_answers where run_id = p_run and item_id = p_item;
  else
    insert into public.checklist_answers (run_id, item_id, done, value, note, answered_by, answered_at)
    values (p_run, p_item, case when i.kind = 'tick' then p_done end, case when i.kind = 'reading' then p_value end,
            left(coalesce(trim(p_note), ''), 500), me.id, now())
    on conflict (run_id, item_id) do update
      set done = excluded.done, value = excluded.value, note = excluded.note,
          answered_by = excluded.answered_by, answered_at = excluded.answered_at;
  end if;
  return jsonb_build_object('out_of_range', public._out_of_range(i, case when i.kind = 'reading' and not coalesce(p_clear, false) then p_value end),
                            'summary', public._run_summary(p_run));
end $$;

create or replace function public.app_checklist_complete(p_token text, p_run uuid, p_notes text default '')
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); r public.checklist_runs%rowtype;
begin
  select * into r from public.checklist_runs where id = p_run;
  if not found then raise exception 'not_found'; end if;
  if r.completed_at is not null then raise exception 'run_completed'; end if;
  update public.checklist_runs set completed_by = me.id, completed_at = now(), notes = left(coalesce(trim(p_notes), ''), 2000)
   where id = p_run returning * into r;
  return public._run_json(r);
end $$;

-- Throw away a run started by mistake (only while unfinished).
create or replace function public.app_checklist_discard(p_token text, p_run uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); r public.checklist_runs%rowtype;
begin
  select * into r from public.checklist_runs where id = p_run;
  if not found then return; end if;
  if r.completed_at is not null then raise exception 'run_completed'; end if;
  if r.started_by <> me.id and not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  delete from public.checklist_runs where id = p_run;
end $$;

-- Past runs.
create or replace function public.app_checklist_runs(p_token text, p_from date default null, p_to date default null, p_template uuid default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(public._run_json(r) order by r.started_at desc)
      from public.checklist_runs r
     where r.id in (select r2.id from public.checklist_runs r2
                     where (p_from is null or r2.shift_date >= p_from) and (p_to is null or r2.shift_date <= p_to)
                       and (p_template is null or r2.template_id = p_template)
                     order by r2.started_at desc limit 200)
  ), '[]'::jsonb);
end $$;

-- ---------- Editing the lists (admins) ---------------------------------
create or replace function public.app_checklist_templates(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'description', t.description, 'active', t.active, 'sort', t.sort,
             'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'label', i.label, 'hint', i.hint, 'kind', i.kind,
                                   'unit', i.unit, 'min', i.min_value, 'max', i.max_value) order by i.sort)
                                  from public.checklist_items i where i.template_id = t.id and i.active), '[]'::jsonb))
           order by t.sort, t.name)
      from public.checklist_templates t
  ), '[]'::jsonb);
end $$;

-- p_items: [{id?, label, hint, kind, unit, min, max}] in display order. Items left out are retired (kept for history).
create or replace function public.app_checklist_template_save(p_token text, p_id uuid, p_name text, p_description text,
                                                              p_active boolean, p_items jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); tid uuid; it jsonb; n int := 0; keep uuid[] := '{}'; iid uuid;
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  if coalesce(trim(p_name), '') = '' or jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then raise exception 'bad_request'; end if;
  if p_id is null then
    insert into public.checklist_templates (name, description, active, sort)
    values (trim(p_name), trim(coalesce(p_description, '')), coalesce(p_active, true),
            coalesce((select max(sort) + 1 from public.checklist_templates), 0))
    returning id into tid;
  else
    update public.checklist_templates set name = trim(p_name), description = trim(coalesce(p_description, '')), active = coalesce(p_active, true)
     where id = p_id returning id into tid;
    if tid is null then raise exception 'not_found'; end if;
  end if;

  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    continue when coalesce(trim(it->>'label'), '') = '';
    n := n + 1;
    iid := nullif(it->>'id', '')::uuid;
    if iid is not null and exists (select 1 from public.checklist_items where id = iid and template_id = tid) then
      update public.checklist_items set label = trim(it->>'label'), hint = trim(coalesce(it->>'hint', '')),
             kind = case when it->>'kind' = 'reading' then 'reading' else 'tick' end, unit = trim(coalesce(it->>'unit', '')),
             min_value = nullif(it->>'min', '')::numeric, max_value = nullif(it->>'max', '')::numeric, sort = n, active = true
       where id = iid;
    else
      insert into public.checklist_items (template_id, label, hint, kind, unit, min_value, max_value, sort)
      values (tid, trim(it->>'label'), trim(coalesce(it->>'hint', '')), case when it->>'kind' = 'reading' then 'reading' else 'tick' end,
              trim(coalesce(it->>'unit', '')), nullif(it->>'min', '')::numeric, nullif(it->>'max', '')::numeric, n)
      returning id into iid;
    end if;
    keep := keep || iid;
  end loop;
  update public.checklist_items set active = false where template_id = tid and not (id = any(keep));
  return tid;
end $$;

create or replace function public.app_checklist_template_order(p_token text, p_ids uuid[])
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  update public.checklist_templates t set sort = x.n - 1 from unnest(p_ids) with ordinality x(id, n) where t.id = x.id;
end $$;

revoke execute on function public._run_items(uuid), public._out_of_range(public.checklist_items, numeric),
  public._run_summary(uuid), public._run_json(public.checklist_runs) from public, anon, authenticated;
grant execute on function
  public.app_checklists_today(text), public.app_checklist_start(text, uuid), public.app_checklist_run_get(text, uuid),
  public.app_checklist_answer(text, uuid, uuid, boolean, numeric, text, boolean), public.app_checklist_complete(text, uuid, text),
  public.app_checklist_discard(text, uuid), public.app_checklist_runs(text, date, date, uuid),
  public.app_checklist_templates(text), public.app_checklist_template_save(text, uuid, text, text, boolean, jsonb),
  public.app_checklist_template_order(text, uuid[])
  to anon, authenticated;

-- ---------- Starter lists (edit them in Admin → Checklists) ------------
do $$
declare t uuid;
begin
  insert into public.checklist_templates (name, description, sort) values
    ('Opening checks', 'Before the doors open.', 0) returning id into t;
  insert into public.checklist_items (template_id, label, hint, sort) values
    (t, 'Fire exits clear and unlocked', '', 1),
    (t, 'Fire alarm panel showing no faults', '', 2),
    (t, 'Reception systems, tills and entry gates working', '', 3),
    (t, 'Gym floor walked: equipment safe and working', 'Report anything faulty in Maintenance', 4),
    (t, 'Changing rooms clean, stocked and free of hazards', '', 5),
    (t, 'Pool hall rescue equipment in place', 'Rescue poles, throw lines, spinal board', 6),
    (t, 'First aid kits and defibrillator checked', 'Defibrillator status light OK, pads in date', 7),
    (t, 'Sauna, steam room and hot tub up to temperature', '', 8),
    (t, 'Clubroom clean and ready', '', 9);

  insert into public.checklist_templates (name, description, sort) values
    ('Pool checks', 'Water tests. The ranges are starting values: set them to match your pool operating procedures.', 1) returning id into t;
  insert into public.checklist_items (template_id, label, hint, kind, unit, min_value, max_value, sort) values
    (t, 'Main pool – free chlorine', '', 'reading', 'mg/l', 1.0, 2.0, 1),
    (t, 'Main pool – combined chlorine', '', 'reading', 'mg/l', null, 1.0, 2),
    (t, 'Main pool – pH', '', 'reading', '', 7.2, 7.6, 3),
    (t, 'Main pool – water temperature', '', 'reading', '°C', 27, 30, 4),
    (t, 'Main pool – bottom clearly visible', 'Main drain visible from the poolside', 'tick', '', null, null, 5),
    (t, 'Hot tub – free chlorine', '', 'reading', 'mg/l', 3.0, 5.0, 6),
    (t, 'Hot tub – pH', '', 'reading', '', 7.0, 7.6, 7),
    (t, 'Hot tub – temperature', '', 'reading', '°C', 36, 40, 8);

  insert into public.checklist_templates (name, description, sort) values
    ('Closing checks', 'After the last member has left.', 2) returning id into t;
  insert into public.checklist_items (template_id, label, hint, sort) values
    (t, 'Building cleared of members and guests', 'Including changing rooms, spa and courts', 1),
    (t, 'Sauna and steam room switched off', '', 2),
    (t, 'Pool hall secured', '', 3),
    (t, 'Gym equipment switched off where required', '', 4),
    (t, 'Cash up done and safe locked', '', 5),
    (t, 'Windows and external doors locked', '', 6),
    (t, 'Lights off in unused areas', '', 7),
    (t, 'Alarm set', '', 8);
end $$;
