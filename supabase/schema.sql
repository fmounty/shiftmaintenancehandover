-- =====================================================================
-- Management Hub – database schema (username + password logins)
--
-- Logins do NOT use Supabase Auth. Staff accounts live in public.staff with
-- a username and a bcrypt-hashed password. Signing in returns a random
-- session token; every read/write goes through the app_* functions below,
-- which check that token and the person's role. Every table has Row Level
-- Security switched on with no policies, so nothing can be read or written
-- directly with the public key – only through these functions.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- New functions are private unless granted explicitly.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- ---------- Types ----------------------------------------------------
create type public.user_role      as enum ('staff', 'duty_manager', 'admin');
create type public.priority_level as enum ('low', 'medium', 'high', 'urgent');
create type public.issue_status   as enum ('open', 'in_progress', 'resolved');
create type public.action_status  as enum ('open', 'done');
create type public.club_area      as enum (
  'gym_floor', 'pools', 'spa', 'courts', 'changing_rooms', 'clubroom', 'plant_room', 'other'
);

-- ---------- Accounts and sessions --------------------------------------
create table public.staff (
  id                    uuid primary key default gen_random_uuid(),
  username              text not null unique check (username ~ '^[a-z0-9._-]{2,30}$'),
  full_name             text not null default '',
  role                  public.user_role not null default 'staff',
  active                boolean not null default true,
  password_hash         text not null,
  must_change_password  boolean not null default true,
  created_at            timestamptz not null default now(),
  last_login_at         timestamptz
);

create table public.sessions (
  token_hash  text primary key,
  staff_id    uuid not null references public.staff(id) on delete cascade,
  expires     timestamptz not null
);

create table public.login_attempts (
  username      text primary key,
  fails         integer not null default 0,
  locked_until  timestamptz
);

-- ---------- Shift handovers ------------------------------------------
create table public.handovers (
  id                      uuid primary key default gen_random_uuid(),
  author_id               uuid not null references public.staff(id),
  shift_date              date not null default current_date,
  shift_start             time,
  shift_end               time,
  on_duty                 text not null default '',
  summary                 text not null default '',
  actions_completed       text not null default '',
  member_incidents        text not null default '',
  first_aid               text not null default '',
  pool_checks             text not null default '',
  opening_closing_checks  text not null default '',
  other_notes             text not null default '',
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create table public.handover_actions (
  id            uuid primary key default gen_random_uuid(),
  handover_id   uuid not null references public.handovers(id) on delete cascade,
  description   text not null,
  assignee_id   uuid references public.staff(id),
  priority      public.priority_level not null default 'medium',
  status        public.action_status not null default 'open',
  completed_by  uuid references public.staff(id),
  completed_at  timestamptz,
  created_at    timestamptz not null default now()
);

create table public.handover_acknowledgements (
  handover_id      uuid not null references public.handovers(id) on delete cascade,
  staff_id         uuid not null references public.staff(id),
  acknowledged_at  timestamptz not null default now(),
  primary key (handover_id, staff_id)
);

-- ---------- Maintenance log ------------------------------------------
create table public.maintenance_issues (
  id            uuid primary key default gen_random_uuid(),
  area          public.club_area not null,
  location      text not null default '',
  title         text not null,
  description   text not null default '',
  priority      public.priority_level not null default 'medium',
  status        public.issue_status not null default 'open',
  reported_by   uuid not null references public.staff(id),
  flagged       boolean not null default false,
  flag_reason   text not null default '',
  flagged_by    uuid references public.staff(id),
  flagged_at    timestamptz,
  resolved_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.maintenance_comments (
  id          uuid primary key default gen_random_uuid(),
  issue_id    uuid not null references public.maintenance_issues(id) on delete cascade,
  author_id   uuid not null references public.staff(id),
  body        text not null,
  created_at  timestamptz not null default now()
);

-- Who gets emailed when an issue is flagged.
create table public.notification_recipients (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  email       text not null,
  job_title   text not null default '',
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.notification_log (
  id          uuid primary key default gen_random_uuid(),
  issue_id    uuid references public.maintenance_issues(id) on delete set null,
  recipients  text[] not null default '{}',
  success     boolean not null,
  detail      text not null default '',
  sent_at     timestamptz not null default now()
);

-- ---------- Audit trail -----------------------------------------------
create table public.audit_log (
  id          bigint generated always as identity primary key,
  table_name  text not null,
  record_id   uuid,
  action      text not null,
  changed_by  uuid,
  old_data    jsonb,
  new_data    jsonb,
  changed_at  timestamptz not null default now()
);

-- Who is making the change: set by _me() for the current request.
create or replace function public._current_staff()
returns uuid language sql stable set search_path = public as $$
  select nullif(current_setting('app.staff_id', true), '')::uuid
$$;

create or replace function public.write_audit()
returns trigger language plpgsql security definer set search_path = public as $$
declare o jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'password_hash' end;
        n jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'password_hash' end;
begin
  insert into public.audit_log (table_name, record_id, action, changed_by, old_data, new_data)
  values (tg_table_name, coalesce((n->>'id')::uuid, (o->>'id')::uuid), tg_op, public._current_staff(), o, n);
  return coalesce(new, old);
end $$;

create trigger audit_staff              after insert or update or delete on public.staff              for each row execute function public.write_audit();
create trigger audit_handovers          after insert or update or delete on public.handovers          for each row execute function public.write_audit();
create trigger audit_handover_actions   after insert or update or delete on public.handover_actions   for each row execute function public.write_audit();
create trigger audit_maintenance_issues after insert or update or delete on public.maintenance_issues for each row execute function public.write_audit();
create trigger audit_recipients         after insert or update or delete on public.notification_recipients for each row execute function public.write_audit();

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;

create trigger handovers_touch before update on public.handovers          for each row execute function public.touch_updated_at();
create trigger issues_touch    before update on public.maintenance_issues for each row execute function public.touch_updated_at();

create or replace function public.issue_status_fields()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.flagged and (tg_op = 'INSERT' or not old.flagged) then
    new.flagged_by := public._current_staff();
    new.flagged_at := now();
  end if;
  if new.status = 'resolved' and (tg_op = 'INSERT' or old.status <> 'resolved') then
    new.resolved_at := now();
  elsif new.status <> 'resolved' then
    new.resolved_at := null;
  end if;
  return new;
end $$;

create trigger issues_status_fields before insert or update on public.maintenance_issues
  for each row execute function public.issue_status_fields();

-- ---------- Lock every table ---------------------------------------
alter table public.staff                     enable row level security;
alter table public.sessions                  enable row level security;
alter table public.login_attempts            enable row level security;
alter table public.handovers                 enable row level security;
alter table public.handover_actions          enable row level security;
alter table public.handover_acknowledgements enable row level security;
alter table public.maintenance_issues        enable row level security;
alter table public.maintenance_comments      enable row level security;
alter table public.notification_recipients   enable row level security;
alter table public.notification_log          enable row level security;
alter table public.audit_log                 enable row level security;

-- ---------- Internal helpers ---------------------------------------
create or replace function public._hash(t text)
returns text language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(coalesce(t, ''), 'sha256'), 'hex')
$$;

create or replace function public._valid_password(p text)
returns boolean language sql immutable set search_path = public as $$
  select length(coalesce(p, '')) between 8 and 72
$$;

-- Checks a session token, extends it, records who is acting, returns the account.
create or replace function public._me(p_token text)
returns public.staff language plpgsql security definer set search_path = public, extensions as $$
declare s public.sessions%rowtype; me public.staff%rowtype;
begin
  select * into s from public.sessions where token_hash = public._hash(p_token) and expires > now();
  if not found then raise exception 'not_signed_in'; end if;
  select * into me from public.staff where id = s.staff_id and active;
  if not found then
    delete from public.sessions where token_hash = s.token_hash;
    raise exception 'not_signed_in';
  end if;
  update public.sessions set expires = now() + interval '12 hours'
   where token_hash = s.token_hash and expires < now() + interval '11 hours';
  perform set_config('app.staff_id', me.id::text, true);
  return me;
end $$;

create or replace function public._is_manager(r public.user_role)
returns boolean language sql immutable set search_path = public as $$ select r in ('duty_manager', 'admin') $$;

create or replace function public._staff_json(s public.staff)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('id', s.id, 'username', s.username, 'full_name', s.full_name,
    'role', s.role, 'must_change_password', s.must_change_password)
$$;

create or replace function public._start_session(p_staff uuid)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare tok text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into public.sessions values (public._hash(tok), p_staff, now() + interval '12 hours');
  perform set_config('app.staff_id', p_staff::text, true);
  update public.staff set last_login_at = now() where id = p_staff;
  return tok;
end $$;

-- ---------- Sign in / out -------------------------------------------
create or replace function public.app_setup_needed()
returns boolean language sql security definer set search_path = public as $$
  select not exists (select 1 from public.staff)
$$;

-- Only works while there are no accounts at all: creates the first admin.
create or replace function public.app_setup_first_admin(p_username text, p_full_name text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare u text := lower(trim(coalesce(p_username, ''))); me public.staff%rowtype;
begin
  lock table public.staff in exclusive mode;
  if exists (select 1 from public.staff) then raise exception 'already_set_up'; end if;
  if u !~ '^[a-z0-9._-]{2,30}$' then raise exception 'bad_username'; end if;
  if not public._valid_password(p_password) then raise exception 'bad_password'; end if;
  insert into public.staff (username, full_name, role, password_hash, must_change_password)
  values (u, trim(coalesce(p_full_name, '')), 'admin', extensions.crypt(p_password, extensions.gen_salt('bf', 10)), false)
  returning * into me;
  return jsonb_build_object('token', public._start_session(me.id), 'staff', public._staff_json(me));
end $$;

create or replace function public.app_login(p_username text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare u text := lower(trim(coalesce(p_username, ''))); a public.login_attempts%rowtype; me public.staff%rowtype;
begin
  delete from public.sessions where expires < now();

  select * into a from public.login_attempts where username = u;
  if found and a.locked_until is not null and a.locked_until > now() then
    return jsonb_build_object('error', 'locked');
  end if;

  select * into me from public.staff where username = u;
  if not found or not me.active or me.password_hash <> extensions.crypt(coalesce(p_password, ''), me.password_hash) then
    insert into public.login_attempts as t (username, fails) values (u, 1)
      on conflict (username) do update
      set fails = case when t.locked_until is not null and t.locked_until <= now() then 1 else t.fails + 1 end,
          locked_until = case when (case when t.locked_until is not null and t.locked_until <= now() then 1 else t.fails + 1 end) >= 5
                              then now() + interval '5 minutes' else null end;
    -- returned (not raised) so the failed attempt is saved
    return jsonb_build_object('error', 'invalid_login');
  end if;

  delete from public.login_attempts where username = u;
  return jsonb_build_object('token', public._start_session(me.id), 'staff', public._staff_json(me));
end $$;

create or replace function public.app_logout(p_token text)
returns void language sql security definer set search_path = public, extensions as $$
  delete from public.sessions where token_hash = public._hash(p_token)
$$;

create or replace function public.app_whoami(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype;
begin
  begin
    me := public._me(p_token);
  exception when others then return null;
  end;
  return public._staff_json(me);
end $$;

-- ---------- My account --------------------------------------------
create or replace function public.app_change_password(p_token text, p_current text, p_new text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if me.password_hash <> extensions.crypt(coalesce(p_current, ''), me.password_hash) then raise exception 'wrong_password'; end if;
  if not public._valid_password(p_new) then raise exception 'bad_password'; end if;
  update public.staff set password_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 10)), must_change_password = false
   where id = me.id;
  -- sign out everywhere else
  delete from public.sessions where staff_id = me.id and token_hash <> public._hash(p_token);
end $$;

create or replace function public.app_update_my_name(p_token text, p_full_name text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  update public.staff set full_name = trim(coalesce(p_full_name, '')) where id = me.id;
end $$;

-- ---------- Team (admin) --------------------------------------------
-- Everyone signed in can see the team (for assigning actions); admins also see inactive accounts.
create or replace function public.app_staff_list(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', s.id, 'username', s.username, 'full_name', s.full_name,
             'role', s.role, 'active', s.active, 'created_at', s.created_at,
             'last_login_at', case when me.role = 'admin' then s.last_login_at end)
           order by s.active desc, lower(s.full_name), s.username)
      from public.staff s
     where s.active or me.role = 'admin'), '[]'::jsonb);
end $$;

create or replace function public.app_staff_create(p_token text, p_username text, p_full_name text, p_role public.user_role, p_temp_password text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); u text := lower(trim(coalesce(p_username, ''))); new_id uuid;
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  if u !~ '^[a-z0-9._-]{2,30}$' then raise exception 'bad_username'; end if;
  if exists (select 1 from public.staff where username = u) then raise exception 'username_taken'; end if;
  if not public._valid_password(p_temp_password) then raise exception 'bad_password'; end if;
  insert into public.staff (username, full_name, role, password_hash, must_change_password)
  values (u, trim(coalesce(p_full_name, '')), coalesce(p_role, 'staff'),
          extensions.crypt(p_temp_password, extensions.gen_salt('bf', 10)), true)
  returning id into new_id;
  return new_id;
end $$;

create or replace function public.app_staff_update(p_token text, p_id uuid, p_full_name text, p_role public.user_role, p_active boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  if p_id = me.id and (p_role <> 'admin' or not p_active) then raise exception 'cannot_change_self'; end if;
  update public.staff set full_name = trim(coalesce(p_full_name, full_name)), role = p_role, active = p_active
   where id = p_id;
  if not p_active then delete from public.sessions where staff_id = p_id; end if;
end $$;

create or replace function public.app_staff_reset_password(p_token text, p_id uuid, p_temp_password text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); u text;
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  if not public._valid_password(p_temp_password) then raise exception 'bad_password'; end if;
  update public.staff set password_hash = extensions.crypt(p_temp_password, extensions.gen_salt('bf', 10)),
         must_change_password = (id <> me.id)
   where id = p_id returning username into u;
  if u is null then raise exception 'not_found'; end if;
  delete from public.sessions where staff_id = p_id and staff_id <> me.id;
  delete from public.login_attempts where username = u;
end $$;

-- ---------- Email-alert recipients ----------------------------------
create or replace function public.app_recipients_list(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  return coalesce((select jsonb_agg(to_jsonb(r) order by r.name) from public.notification_recipients r), '[]'::jsonb);
end $$;

create or replace function public.app_recipient_save(p_token text, p_id uuid, p_name text, p_email text, p_job_title text, p_active boolean)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); rid uuid;
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  if coalesce(trim(p_name), '') = '' or coalesce(trim(p_email), '') !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'bad_request';
  end if;
  if p_id is null then
    insert into public.notification_recipients (name, email, job_title, active)
    values (trim(p_name), lower(trim(p_email)), trim(coalesce(p_job_title, '')), coalesce(p_active, true))
    returning id into rid;
  else
    update public.notification_recipients
       set name = trim(p_name), email = lower(trim(p_email)), job_title = trim(coalesce(p_job_title, '')), active = coalesce(p_active, true)
     where id = p_id returning id into rid;
  end if;
  return rid;
end $$;

create or replace function public.app_recipient_delete(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  delete from public.notification_recipients where id = p_id;
end $$;

-- ---------- Who can call what ---------------------------------------
-- Nothing is callable through the API unless listed here. Each app_*
-- function checks the session token and role itself.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.app_setup_needed(), public.app_setup_first_admin(text, text, text),
  public.app_login(text, text), public.app_logout(text), public.app_whoami(text),
  public.app_change_password(text, text, text), public.app_update_my_name(text, text),
  public.app_staff_list(text), public.app_staff_create(text, text, text, public.user_role, text),
  public.app_staff_update(text, uuid, text, public.user_role, boolean),
  public.app_staff_reset_password(text, uuid, text),
  public.app_recipients_list(text), public.app_recipient_save(text, uuid, text, text, text, boolean),
  public.app_recipient_delete(text, uuid)
  to anon, authenticated;

-- ---------- Helpful indexes -------------------------------------------
create index on public.sessions (staff_id);
create index on public.handovers (shift_date desc, created_at desc);
create index on public.handover_actions (status);
create index on public.maintenance_issues (status, priority);
create index on public.maintenance_issues (flagged) where flagged;
create index on public.audit_log (table_name, record_id);

-- ---------- Dashboard ---------------------------------------------------
create or replace function public.app_dashboard(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); h record; res jsonb;
begin
  select ho.id, ho.shift_date, ho.shift_start, ho.shift_end, ho.summary, ho.created_at,
         s.full_name as author_name, s.id as author_id
    into h
    from public.handovers ho join public.staff s on s.id = ho.author_id
   order by ho.shift_date desc, ho.created_at desc limit 1;

  res := jsonb_build_object(
    'latest_handover', case when h.id is null then null else jsonb_build_object(
        'id', h.id, 'shift_date', h.shift_date, 'shift_start', h.shift_start, 'shift_end', h.shift_end,
        'summary', left(h.summary, 400), 'created_at', h.created_at, 'author_name', h.author_name,
        'is_mine', h.author_id = me.id,
        'acknowledged_by_me', exists (select 1 from public.handover_acknowledgements a where a.handover_id = h.id and a.staff_id = me.id),
        'ack_count', (select count(*) from public.handover_acknowledgements a where a.handover_id = h.id),
        'open_actions', (select count(*) from public.handover_actions x where x.handover_id = h.id and x.status = 'open'))
      end,
    'open_actions', (select count(*) from public.handover_actions where status = 'open'),
    'my_actions', (select count(*) from public.handover_actions where status = 'open' and assignee_id = me.id),
    'issues_by_area', coalesce((select jsonb_object_agg(area, n) from (
        select area, count(*) n from public.maintenance_issues where status <> 'resolved' group by area) t), '{}'::jsonb),
    'open_issues', (select count(*) from public.maintenance_issues where status <> 'resolved'),
    'attention', coalesce((select jsonb_agg(x order by x.flagged desc, x.prio desc, x.created_at) from (
        select i.id, i.title, i.area, i.location, i.priority, i.status, i.flagged, i.created_at,
               case i.priority when 'urgent' then 4 when 'high' then 3 when 'medium' then 2 else 1 end prio
          from public.maintenance_issues i
         where i.status <> 'resolved' and (i.flagged or i.priority in ('urgent', 'high'))
         order by i.flagged desc, prio desc, i.created_at limit 8) x), '[]'::jsonb),
    'resolved_this_week', (select count(*) from public.maintenance_issues where resolved_at > now() - interval '7 days'),
    'on_today', coalesce((select jsonb_agg(jsonb_build_object('full_name', full_name, 'role', role) order by last_login_at)
        from public.staff where active and last_login_at >= date_trunc('day', now() at time zone 'Europe/London') at time zone 'Europe/London'), '[]'::jsonb)
  );
  return res;
end $$;
grant execute on function public.app_dashboard(text) to anon, authenticated;
