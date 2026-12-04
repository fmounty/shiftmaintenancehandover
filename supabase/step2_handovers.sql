-- =====================================================================
-- Step 2 – shift handovers, outstanding actions, acknowledgements
-- (applied after schema.sql)
-- =====================================================================

-- A handover as JSON, with names filled in.
create or replace function public._handover_json(h public.handovers, me public.staff)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(h) || jsonb_build_object(
    'author_name', (select full_name from public.staff where id = h.author_id),
    'can_edit', h.author_id = me.id or public._is_manager(me.role),
    'is_mine', h.author_id = me.id,
    'acknowledged_by_me', exists (select 1 from public.handover_acknowledgements a where a.handover_id = h.id and a.staff_id = me.id),
    'ack_count', (select count(*) from public.handover_acknowledgements a where a.handover_id = h.id),
    'open_actions', (select count(*) from public.handover_actions x where x.handover_id = h.id and x.status = 'open'),
    'total_actions', (select count(*) from public.handover_actions x where x.handover_id = h.id))
$$;

create or replace function public._action_json(a public.handover_actions)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(a) || jsonb_build_object(
    'assignee_name', (select full_name from public.staff where id = a.assignee_id),
    'completed_by_name', (select full_name from public.staff where id = a.completed_by))
$$;

-- List of handovers, newest first.
create or replace function public.app_handover_list(p_token text, p_limit int default 30, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(j order by (j->>'shift_date') desc, (j->>'created_at') desc)
      from (select public._handover_json(h, me) - array['actions_completed','member_incidents','first_aid',
                     'pool_checks','opening_closing_checks','other_notes'] j
              from public.handovers h
             order by h.shift_date desc, h.created_at desc
             limit least(greatest(coalesce(p_limit, 30), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) t
  ), '[]'::jsonb);
end $$;

-- One handover with its actions and who has read it.
create or replace function public.app_handover_get(p_token text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); h public.handovers%rowtype;
begin
  select * into h from public.handovers where id = p_id;
  if not found then raise exception 'not_found'; end if;
  return public._handover_json(h, me) || jsonb_build_object(
    'actions', coalesce((select jsonb_agg(public._action_json(a) order by a.status, a.created_at)
                           from public.handover_actions a where a.handover_id = h.id), '[]'::jsonb),
    'acknowledgements', coalesce((select jsonb_agg(jsonb_build_object('full_name', s.full_name, 'acknowledged_at', a.acknowledged_at)
                                                   order by a.acknowledged_at)
                                    from public.handover_acknowledgements a join public.staff s on s.id = a.staff_id
                                   where a.handover_id = h.id), '[]'::jsonb),
    'edited', h.updated_at > h.created_at + interval '1 minute');
end $$;

-- Create (p_id null) or edit a handover. p_new_actions: [{description, assignee_id, priority}] added to it.
create or replace function public.app_handover_save(p_token text, p_id uuid, p_data jsonb, p_new_actions jsonb default '[]'::jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); hid uuid; cur public.handovers%rowtype; a jsonb;
        d jsonb := coalesce(p_data, '{}'::jsonb);
begin
  if jsonb_typeof(d) <> 'object' or length(d::text) > 100000 then raise exception 'bad_request'; end if;
  if p_id is null then
    insert into public.handovers (author_id, shift_date, shift_start, shift_end, on_duty, summary, actions_completed,
                                  member_incidents, first_aid, pool_checks, opening_closing_checks, other_notes)
    values (me.id, coalesce(nullif(d->>'shift_date','')::date, (now() at time zone 'Europe/London')::date),
            nullif(d->>'shift_start','')::time, nullif(d->>'shift_end','')::time,
            coalesce(d->>'on_duty',''), coalesce(d->>'summary',''), coalesce(d->>'actions_completed',''),
            coalesce(d->>'member_incidents',''), coalesce(d->>'first_aid',''), coalesce(d->>'pool_checks',''),
            coalesce(d->>'opening_closing_checks',''), coalesce(d->>'other_notes',''))
    returning id into hid;
  else
    select * into cur from public.handovers where id = p_id;
    if not found then raise exception 'not_found'; end if;
    if cur.author_id <> me.id and not public._is_manager(me.role) then raise exception 'forbidden'; end if;
    update public.handovers set
      shift_date = coalesce(nullif(d->>'shift_date','')::date, shift_date),
      shift_start = nullif(d->>'shift_start','')::time, shift_end = nullif(d->>'shift_end','')::time,
      on_duty = coalesce(d->>'on_duty',''), summary = coalesce(d->>'summary',''),
      actions_completed = coalesce(d->>'actions_completed',''), member_incidents = coalesce(d->>'member_incidents',''),
      first_aid = coalesce(d->>'first_aid',''), pool_checks = coalesce(d->>'pool_checks',''),
      opening_closing_checks = coalesce(d->>'opening_closing_checks',''), other_notes = coalesce(d->>'other_notes','')
     where id = p_id;
    hid := p_id;
  end if;

  for a in select * from jsonb_array_elements(coalesce(p_new_actions, '[]'::jsonb)) loop
    if coalesce(trim(a->>'description'), '') <> '' then
      insert into public.handover_actions (handover_id, description, assignee_id, priority)
      values (hid, trim(a->>'description'), nullif(a->>'assignee_id','')::uuid,
              coalesce(nullif(a->>'priority','')::public.priority_level, 'medium'));
    end if;
  end loop;
  return hid;
end $$;

create or replace function public.app_handover_acknowledge(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not exists (select 1 from public.handovers where id = p_id) then raise exception 'not_found'; end if;
  insert into public.handover_acknowledgements (handover_id, staff_id) values (p_id, me.id)
  on conflict do nothing;
end $$;

-- Actions
create or replace function public.app_action_add(p_token text, p_handover uuid, p_description text, p_assignee uuid, p_priority public.priority_level)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); aid uuid;
begin
  if coalesce(trim(p_description), '') = '' then raise exception 'bad_request'; end if;
  if not exists (select 1 from public.handovers where id = p_handover) then raise exception 'not_found'; end if;
  insert into public.handover_actions (handover_id, description, assignee_id, priority)
  values (p_handover, trim(p_description), p_assignee, coalesce(p_priority, 'medium')) returning id into aid;
  return aid;
end $$;

create or replace function public.app_action_update(p_token text, p_id uuid, p_status public.action_status, p_assignee uuid, p_priority public.priority_level)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); cur public.handover_actions%rowtype;
begin
  select * into cur from public.handover_actions where id = p_id;
  if not found then raise exception 'not_found'; end if;
  update public.handover_actions set
    status = coalesce(p_status, status),
    assignee_id = p_assignee,
    priority = coalesce(p_priority, priority),
    completed_by = case when coalesce(p_status, status) = 'done' then coalesce(case when cur.status = 'done' then cur.completed_by end, me.id) end,
    completed_at = case when coalesce(p_status, status) = 'done' then coalesce(case when cur.status = 'done' then cur.completed_at end, now()) end
   where id = p_id;
end $$;

create or replace function public.app_action_delete(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  delete from public.handover_actions where id = p_id;
end $$;

-- Open actions across all handovers (p_mine: only mine).
create or replace function public.app_actions_open(p_token text, p_mine boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(public._action_json(a) || jsonb_build_object('shift_date', h.shift_date,
             'handover_author', (select full_name from public.staff where id = h.author_id))
           order by case a.priority when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end, a.created_at)
      from public.handover_actions a join public.handovers h on h.id = a.handover_id
     where a.status = 'open' and (not coalesce(p_mine, false) or a.assignee_id = me.id)
  ), '[]'::jsonb);
end $$;

revoke execute on function public._handover_json(public.handovers, public.staff), public._action_json(public.handover_actions)
  from public, anon, authenticated;
grant execute on function
  public.app_handover_list(text, int, int), public.app_handover_get(text, uuid),
  public.app_handover_save(text, uuid, jsonb, jsonb), public.app_handover_acknowledge(text, uuid),
  public.app_action_add(text, uuid, text, uuid, public.priority_level),
  public.app_action_update(text, uuid, public.action_status, uuid, public.priority_level),
  public.app_action_delete(text, uuid), public.app_actions_open(text, boolean)
  to anon, authenticated;
