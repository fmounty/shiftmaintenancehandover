-- Step 17 (06/12/2026): actions that aren't part of a handover.
-- Anyone can assign an action to someone (or to anyone), with a priority and an optional due date.
-- The person it's assigned to gets a phone notification if they've turned those on.

alter table public.handover_actions alter column handover_id drop not null;
alter table public.handover_actions add column if not exists created_by uuid references public.staff(id);
alter table public.handover_actions add column if not exists assigned_by uuid references public.staff(id);
alter table public.handover_actions add column if not exists due_date date;
alter table public.handover_actions add column if not exists client_ref uuid unique;

create or replace function public._action_json(a public.handover_actions)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select to_jsonb(a) || jsonb_build_object(
    'assignee_name', (select full_name from public.staff where id = a.assignee_id),
    'completed_by_name', (select full_name from public.staff where id = a.completed_by),
    'created_by_name', (select full_name from public.staff where id = a.created_by),
    'assigned_by_name', (select full_name from public.staff where id = a.assigned_by),
    'overdue', a.status = 'open' and a.due_date is not null and a.due_date < public._london_today())
$$;

-- New stand-alone action. p_ref makes a repeated send save it once.
create or replace function public.app_action_create(p_token text, p_ref uuid, p_description text, p_assignee uuid,
  p_priority public.priority_level, p_due date default null)
returns uuid language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token); aid uuid;
begin
  if p_ref is not null then
    select id into aid from public.handover_actions where client_ref = p_ref;
    if found then return aid; end if;
  end if;
  if coalesce(trim(p_description), '') = '' or length(p_description) > 500 then raise exception 'bad_request'; end if;
  if p_assignee is not null and not exists (select 1 from public.staff where id = p_assignee and active) then raise exception 'not_found'; end if;
  if p_due is not null and (p_due < public._london_today() - 1 or p_due > public._london_today() + 366) then raise exception 'bad_due'; end if;
  insert into public.handover_actions (description, assignee_id, priority, due_date, created_by, assigned_by, client_ref)
  values (trim(p_description), p_assignee, coalesce(p_priority, 'medium'), p_due, me.id,
          case when p_assignee is not null then me.id end, p_ref)
  returning id into aid;
  return aid;
end $$;

-- Handover actions now also record who added them.
create or replace function public.app_action_add(p_token text, p_handover uuid, p_description text, p_assignee uuid, p_priority public.priority_level)
returns uuid language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token); aid uuid;
begin
  if coalesce(trim(p_description), '') = '' then raise exception 'bad_request'; end if;
  if not exists (select 1 from public.handovers where id = p_handover) then raise exception 'not_found'; end if;
  insert into public.handover_actions (handover_id, description, assignee_id, priority, created_by, assigned_by)
  values (p_handover, trim(p_description), p_assignee, coalesce(p_priority, 'medium'), me.id,
          case when p_assignee is not null then me.id end) returning id into aid;
  return aid;
end $$;

-- Tick, untick, reassign or change priority. Reassigning records who did it.
create or replace function public.app_action_update(p_token text, p_id uuid, p_status public.action_status, p_assignee uuid, p_priority public.priority_level)
returns void language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token); cur public.handover_actions%rowtype;
begin
  select * into cur from public.handover_actions where id = p_id;
  if not found then raise exception 'not_found'; end if;
  update public.handover_actions set
    status = coalesce(p_status, status),
    assignee_id = p_assignee,
    assigned_by = case when p_assignee is distinct from cur.assignee_id then case when p_assignee is not null then me.id end else assigned_by end,
    priority = coalesce(p_priority, priority),
    completed_by = case when coalesce(p_status, status) = 'done' then coalesce(case when cur.status = 'done' then cur.completed_by end, me.id) end,
    completed_at = case when coalesce(p_status, status) = 'done' then coalesce(case when cur.status = 'done' then cur.completed_at end, now()) end
   where id = p_id;
end $$;

-- Change the words, priority or due date of a stand-alone action (its creator or a manager).
create or replace function public.app_action_edit(p_token text, p_id uuid, p_description text, p_priority public.priority_level, p_due date)
returns void language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token); cur public.handover_actions%rowtype;
begin
  select * into cur from public.handover_actions where id = p_id;
  if not found then raise exception 'not_found'; end if;
  if not (public._is_manager(me.role) or cur.created_by = me.id) then raise exception 'forbidden'; end if;
  if coalesce(trim(p_description), '') = '' or length(p_description) > 500 then raise exception 'bad_request'; end if;
  if p_due is not null and p_due is distinct from cur.due_date and (p_due < public._london_today() - 1 or p_due > public._london_today() + 366) then raise exception 'bad_due'; end if;
  update public.handover_actions set description = trim(p_description), priority = coalesce(p_priority, priority), due_date = p_due where id = p_id;
end $$;

-- Managers can delete any action; anyone can delete a stand-alone action they created.
create or replace function public.app_action_delete(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not (public._is_manager(me.role)
          or exists (select 1 from public.handover_actions where id = p_id and handover_id is null and created_by = me.id)) then
    raise exception 'forbidden';
  end if;
  delete from public.handover_actions where id = p_id;
end $$;

-- Open actions, from handovers or not. Overdue first, then by priority, then due date.
create or replace function public.app_actions_open(p_token text, p_mine boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(public._action_json(a) || jsonb_build_object('shift_date', h.shift_date,
             'handover_author', (select full_name from public.staff where id = h.author_id))
           order by (a.due_date is not null and a.due_date < public._london_today()) desc,
                    case a.priority when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end,
                    a.due_date nulls last, a.created_at)
      from public.handover_actions a left join public.handovers h on h.id = a.handover_id
     where a.status = 'open' and (not coalesce(p_mine, false) or a.assignee_id = me.id)
  ), '[]'::jsonb);
end $$;

-- Actions finished in the last 7 days, newest first (for the "Done recently" list).
create or replace function public.app_actions_done(p_token text, p_days int default 7)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(public._action_json(a) || jsonb_build_object('shift_date', h.shift_date,
             'handover_author', (select full_name from public.staff where id = h.author_id)) order by a.completed_at desc)
      from (select * from public.handover_actions where status = 'done'
              and completed_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 7), 60)))
            order by completed_at desc limit 50) a
      left join public.handovers h on h.id = a.handover_id
  ), '[]'::jsonb);
end $$;

-- Phone notification to the person an action is assigned to.
create or replace function public._push_on_action()
returns trigger language plpgsql security definer set search_path to 'public', 'extensions' as $$
begin
  if public._setting('vapid_public_key') is null then return null; end if;
  if new.assignee_id is not null and new.status = 'open'
     and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
     and new.assignee_id is distinct from coalesce(new.assigned_by, new.created_by) then
    perform public._call_function('push-notify', jsonb_build_object('kind', 'action', 'id', new.id));
  end if;
  return null;
end $$;
drop trigger if exists push_action on public.handover_actions;
create trigger push_action after insert or update of assignee_id on public.handover_actions
  for each row execute function public._push_on_action();

create or replace function public.app_push_targets(p_secret text, p_kind text, p_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare
  actor uuid; title text; body text; url text; tag text; want text; only_to uuid;
  i public.maintenance_issues%rowtype; h public.handovers%rowtype; n public.notices%rowtype; a public.handover_actions%rowtype;
  area_label text;
begin
  if not public._internal_ok(p_secret) then raise exception 'forbidden'; end if;
  if public._setting('vapid_public_key') is null then return jsonb_build_object('skip', 'not_set_up'); end if;

  if p_kind = 'flag' then
    select * into i from public.maintenance_issues where id = p_id and flagged;
    if not found then return jsonb_build_object('skip', 'not_found'); end if;
    area_label := initcap(replace(i.area::text, '_', ' '));
    actor := i.flagged_by; want := 'want_flags';
    title := '⚑ Flagged: ' || i.title;
    body := area_label || ', ' || i.priority::text || ' priority. '
         || coalesce((select full_name from public.staff where id = i.flagged_by), 'Someone')
         || coalesce(': ' || nullif(left(coalesce(nullif(i.flag_reason, ''), i.description), 120), ''), ' flagged it.');
    url := './#/maintenance/' || i.id; tag := 'issue-' || i.id;
  elsif p_kind = 'handover' then
    select * into h from public.handovers where id = p_id;
    if not found then return jsonb_build_object('skip', 'not_found'); end if;
    actor := h.author_id; want := 'want_handovers';
    title := 'New handover from ' || coalesce(nullif(split_part((select full_name from public.staff where id = h.author_id), ' ', 1), ''), 'the last shift');
    body := coalesce(nullif(left(h.summary, 140), ''), 'Open it to read and acknowledge.');
    url := './#/handovers/' || h.id; tag := 'handover';
  elsif p_kind = 'notice' then
    select * into n from public.notices where id = p_id and important;
    if not found then return jsonb_build_object('skip', 'not_found'); end if;
    actor := n.author_id; want := 'want_notices';
    title := 'Important notice: ' || n.title;
    body := coalesce(nullif(left(n.body, 140), ''), 'Open the notice board to read it.');
    url := './#/notices'; tag := 'notice-' || n.id;
  elsif p_kind = 'action' then
    select * into a from public.handover_actions where id = p_id and status = 'open' and assignee_id is not null;
    if not found then return jsonb_build_object('skip', 'not_found'); end if;
    actor := coalesce(a.assigned_by, a.created_by); only_to := a.assignee_id; want := 'any';
    title := 'New action for you from ' || coalesce(nullif(split_part((select full_name from public.staff where id = actor), ' ', 1), ''), 'a colleague');
    body := left(a.description, 140)
         || case when a.priority in ('urgent', 'high') then ' (' || initcap(a.priority::text) || ' priority)' else '' end
         || case when a.due_date is not null then ' Due ' || to_char(a.due_date, 'DD/MM/YYYY') || '.' else '' end;
    url := './#/actions'; tag := 'action-' || a.id;
  else
    raise exception 'bad_request';
  end if;

  return jsonb_build_object(
    'public_key', public._setting('vapid_public_key'),
    'message', jsonb_build_object('title', title, 'body', body, 'url', url, 'tag', tag),
    'subs', coalesce((select jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'keys',
                jsonb_build_object('p256dh', p.p256dh, 'auth', p.auth)))
              from public.push_subscriptions p join public.staff s on s.id = p.staff_id and s.active
              where p.staff_id is distinct from actor
                and (only_to is null or p.staff_id = only_to)
                and case want when 'want_flags' then p.want_flags
                              when 'want_handovers' then p.want_handovers
                              when 'want_notices' then p.want_notices
                              else true end), '[]'::jsonb));
end $$;

grant execute on function public.app_action_create(text, uuid, text, uuid, public.priority_level, date) to anon, authenticated;
grant execute on function public.app_action_edit(text, uuid, text, public.priority_level, date) to anon, authenticated;
grant execute on function public.app_actions_done(text, int) to anon, authenticated;
grant execute on function public.app_action_add(text, uuid, text, uuid, public.priority_level) to anon, authenticated;
grant execute on function public.app_action_update(text, uuid, public.action_status, uuid, public.priority_level) to anon, authenticated;
grant execute on function public.app_action_delete(text, uuid) to anon, authenticated;
grant execute on function public.app_actions_open(text, boolean) to anon, authenticated;
revoke execute on function public._push_on_action() from public, anon, authenticated;
