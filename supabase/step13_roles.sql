-- Step 13: job-title roles.
-- Manager-level (same as Duty Manager): General Manager,
--   Health and Safety Manager, Clubroom Manager, Activities Manager.
-- Admin-level (same as Admin): Maintenance Operative, Assistant General Manager, Operations Supervisor.
-- The old Staff role stays in the type (no one has it) but can no longer be given out.

-- Run on its own first: new enum values can't be used in the same transaction.
alter type public.user_role add value if not exists 'general_manager';
alter type public.user_role add value if not exists 'assistant_general_manager';
alter type public.user_role add value if not exists 'health_safety_manager';
alter type public.user_role add value if not exists 'clubroom_manager';
alter type public.user_role add value if not exists 'activities_manager';
alter type public.user_role add value if not exists 'maintenance_operative';
alter type public.user_role add value if not exists 'operations_supervisor';

-- Then:
create or replace function public._is_admin(r public.user_role)
returns boolean language sql immutable set search_path = public as $$
  select r in ('admin', 'maintenance_operative', 'assistant_general_manager', 'operations_supervisor')
$$;
create or replace function public._is_manager(r public.user_role)
returns boolean language sql immutable set search_path = public as $$
  select r in ('duty_manager', 'general_manager', 'assistant_general_manager', 'health_safety_manager',
               'clubroom_manager', 'activities_manager', 'admin', 'maintenance_operative', 'operations_supervisor')
$$;
revoke all on function public._is_admin(public.user_role) from public, anon, authenticated;

-- Every app_* function that checked `me.role <> 'admin'` / `me.role = 'admin'` was rewritten in
-- place to use public._is_admin(me.role); app_staff_update's self-protection uses _is_admin(p_role);
-- app_staff_create defaults to duty_manager; app_staff_create and app_staff_update reject 'staff'
-- with bad_request. (Applied with a DO block over pg_get_functiondef, see migration step13b.)
