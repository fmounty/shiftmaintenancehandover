-- =====================================================================
-- Duty Handover – database schema
-- Run this once in Supabase: Dashboard → SQL Editor → New query → paste → Run
-- It is safe to run on a fresh project. It creates every table the app
-- needs (including ones used in later build steps) so you only do this once.
-- =====================================================================

-- ---------- Types ----------------------------------------------------
create type public.user_role      as enum ('staff', 'duty_manager', 'admin');
create type public.priority_level as enum ('low', 'medium', 'high', 'urgent');
create type public.issue_status   as enum ('open', 'in_progress', 'resolved');
create type public.action_status  as enum ('open', 'done');
create type public.club_area      as enum (
  'gym_floor', 'pools', 'spa', 'courts', 'changing_rooms', 'cafe', 'plant_room', 'other'
);

-- ---------- Profiles (one per login) ---------------------------------
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  full_name   text not null default '',
  email       text not null,
  role        public.user_role not null default 'staff',
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Create a profile automatically whenever a user is added in Supabase Auth.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''));
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Helpers used by the security rules below.
create or replace function public.my_role()
returns public.user_role language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and active
$$;

create or replace function public.is_active_user()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active)
$$;

create or replace function public.is_manager()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('duty_manager', 'admin'), false)
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'admin', false)
$$;

-- Stop non-admins from promoting themselves or reactivating their account.
create or replace function public.protect_profile_fields()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- auth.uid() is null when run from the SQL Editor / dashboard, which is allowed.
  if auth.uid() is not null and not public.is_admin() then
    new.role   := old.role;
    new.active := old.active;
    new.email  := old.email;
  end if;
  return new;
end $$;

create trigger profiles_protect_fields
  before update on public.profiles
  for each row execute function public.protect_profile_fields();

-- ---------- Shift handovers ------------------------------------------
create table public.handovers (
  id                      uuid primary key default gen_random_uuid(),
  author_id               uuid not null references public.profiles(id) default auth.uid(),
  shift_date              date not null default current_date,
  shift_start             time,
  shift_end               time,
  on_duty                 text not null default '',   -- who was on shift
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
  assignee_id   uuid references public.profiles(id),
  priority      public.priority_level not null default 'medium',
  status        public.action_status not null default 'open',
  completed_by  uuid references public.profiles(id),
  completed_at  timestamptz,
  created_at    timestamptz not null default now()
);

create table public.handover_acknowledgements (
  handover_id      uuid not null references public.handovers(id) on delete cascade,
  user_id          uuid not null references public.profiles(id) default auth.uid(),
  acknowledged_at  timestamptz not null default now(),
  primary key (handover_id, user_id)
);

-- ---------- Maintenance log ------------------------------------------
create table public.maintenance_issues (
  id            uuid primary key default gen_random_uuid(),
  area          public.club_area not null,
  location      text not null default '',     -- e.g. "Treadmill 4", "Ladies changing – shower 2"
  title         text not null,
  description   text not null default '',
  priority      public.priority_level not null default 'medium',
  status        public.issue_status not null default 'open',
  reported_by   uuid not null references public.profiles(id) default auth.uid(),
  -- Flagging: a flagged issue emails the people in notification_recipients.
  flagged       boolean not null default false,
  flag_reason   text not null default '',
  flagged_by    uuid references public.profiles(id),
  flagged_at    timestamptz,
  resolved_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.maintenance_comments (
  id          uuid primary key default gen_random_uuid(),
  issue_id    uuid not null references public.maintenance_issues(id) on delete cascade,
  author_id   uuid not null references public.profiles(id) default auth.uid(),
  body        text not null,
  created_at  timestamptz not null default now()
);

-- Who gets emailed when an issue is flagged (you, the maintenance operative,
-- the assistant general manager…). Managed by admins in the app.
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

-- ---------- Timestamps ------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger handovers_touch before update on public.handovers
  for each row execute function public.touch_updated_at();
create trigger issues_touch before update on public.maintenance_issues
  for each row execute function public.touch_updated_at();

-- Fill in flag / resolve details automatically.
create or replace function public.issue_status_fields()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.flagged and (tg_op = 'INSERT' or not old.flagged) then
    new.flagged_by := auth.uid();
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

-- ---------- Audit trail -----------------------------------------------
-- Every insert / update / delete on the main tables is recorded here,
-- so edits are tracked rather than silently overwritten.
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

create or replace function public.write_audit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_log (table_name, record_id, action, changed_by, old_data, new_data)
  values (
    tg_table_name,
    coalesce((to_jsonb(new)->>'id')::uuid, (to_jsonb(old)->>'id')::uuid),
    tg_op,
    auth.uid(),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end
  );
  return coalesce(new, old);
end $$;

create trigger audit_handovers          after insert or update or delete on public.handovers          for each row execute function public.write_audit();
create trigger audit_handover_actions   after insert or update or delete on public.handover_actions   for each row execute function public.write_audit();
create trigger audit_maintenance_issues after insert or update or delete on public.maintenance_issues for each row execute function public.write_audit();
create trigger audit_profiles           after update or delete            on public.profiles           for each row execute function public.write_audit();
create trigger audit_recipients         after insert or update or delete on public.notification_recipients for each row execute function public.write_audit();

-- ---------- Row Level Security (who can see / do what) ----------------
alter table public.profiles                  enable row level security;
alter table public.handovers                 enable row level security;
alter table public.handover_actions          enable row level security;
alter table public.handover_acknowledgements enable row level security;
alter table public.maintenance_issues        enable row level security;
alter table public.maintenance_comments      enable row level security;
alter table public.notification_recipients   enable row level security;
alter table public.notification_log          enable row level security;
alter table public.audit_log                 enable row level security;

-- Profiles: everyone active can see the team list; you can edit your own name;
-- admins can change roles / deactivate people.
create policy "profiles: read"        on public.profiles for select using (public.is_active_user() or id = auth.uid());
create policy "profiles: update self" on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
create policy "profiles: admin"       on public.profiles for update using (public.is_admin()) with check (public.is_admin());

-- Handovers: all active staff can read and write. Authors can edit their own;
-- duty managers and admins can edit any. Only admins can delete.
create policy "handovers: read"   on public.handovers for select using (public.is_active_user());
create policy "handovers: create" on public.handovers for insert with check (public.is_active_user() and author_id = auth.uid());
create policy "handovers: edit"   on public.handovers for update using (public.is_active_user() and (author_id = auth.uid() or public.is_manager()));
create policy "handovers: delete" on public.handovers for delete using (public.is_admin());

create policy "actions: read"   on public.handover_actions for select using (public.is_active_user());
create policy "actions: create" on public.handover_actions for insert with check (public.is_active_user());
create policy "actions: edit"   on public.handover_actions for update using (public.is_active_user());
create policy "actions: delete" on public.handover_actions for delete using (public.is_manager());

create policy "acks: read"   on public.handover_acknowledgements for select using (public.is_active_user());
create policy "acks: create" on public.handover_acknowledgements for insert with check (public.is_active_user() and user_id = auth.uid());

-- Maintenance: everyone can report, update and flag; only managers can delete.
create policy "issues: read"   on public.maintenance_issues for select using (public.is_active_user());
create policy "issues: create" on public.maintenance_issues for insert with check (public.is_active_user() and reported_by = auth.uid());
create policy "issues: edit"   on public.maintenance_issues for update using (public.is_active_user());
create policy "issues: delete" on public.maintenance_issues for delete using (public.is_manager());

create policy "comments: read"   on public.maintenance_comments for select using (public.is_active_user());
create policy "comments: create" on public.maintenance_comments for insert with check (public.is_active_user() and author_id = auth.uid());

-- Email recipients: managers can see them, admins manage them.
create policy "recipients: read"  on public.notification_recipients for select using (public.is_manager());
create policy "recipients: admin" on public.notification_recipients for all using (public.is_admin()) with check (public.is_admin());

create policy "notify log: read"  on public.notification_log for select using (public.is_manager());
create policy "audit: read"       on public.audit_log        for select using (public.is_manager());

-- ---------- Helpful indexes -------------------------------------------
create index on public.handovers (shift_date desc, created_at desc);
create index on public.handover_actions (status);
create index on public.maintenance_issues (status, priority);
create index on public.maintenance_issues (flagged) where flagged;
create index on public.audit_log (table_name, record_id);

-- ---------- Lock down function access ----------------------------------
-- Trigger functions never need to be called directly.
revoke execute on function public.handle_new_user(), public.protect_profile_fields(), public.write_audit()
  from public, anon, authenticated;
-- Role helpers are only needed by signed-in users (inside the security rules).
revoke execute on function public.my_role(), public.is_active_user(), public.is_manager(), public.is_admin()
  from public, anon;
grant execute on function public.my_role(), public.is_active_user(), public.is_manager(), public.is_admin()
  to authenticated;
