-- Step 9 (Wave 3): daily summary email and phone notifications.
--
-- How it fits together:
--   * A random "internal secret" lives in Supabase Vault. Only its hash is kept in app_settings.
--   * pg_cron asks the daily-summary edge function to run at 07:00 UK time.
--   * Triggers ask the push-notify edge function to run when an issue is flagged,
--     a handover is written, or an important notice is posted.
--   * Both calls go out through pg_net, which only sends after the change is saved.
--   * The functions pass the secret back to the database to get what they need,
--     so no admin key is used anywhere.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ---------- Settings ------------------------------------------------------
create table if not exists public.app_settings (
  key         text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);
alter table public.app_settings enable row level security;

create or replace function public._setting(p_key text)
returns text language sql stable security definer set search_path = public as $$
  select value from public.app_settings where key = p_key
$$;

create or replace function public._set_setting(p_key text, p_value text)
returns void language sql security definer set search_path = public as $$
  insert into public.app_settings (key, value) values (p_key, p_value)
  on conflict (key) do update set value = excluded.value, updated_at = now()
$$;

-- True when the caller passed the internal secret.
create or replace function public._internal_ok(p_secret text)
returns boolean language sql stable security definer set search_path = public, extensions as $$
  select p_secret is not null and length(p_secret) >= 32
     and public._hash(p_secret) = public._setting('internal_secret_hash')
$$;

-- Ask an edge function to run. Never makes the user's save fail.
create or replace function public._call_function(p_name text, p_body jsonb)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s text;
begin
  select decrypted_secret into s from vault.decrypted_secrets where name = 'mh_internal_secret';
  if s is null then return; end if;
  perform net.http_post(
    url := 'https://hqkgmdfiabkosuatgykk.supabase.co/functions/v1/' || p_name,
    body := p_body,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_zitPp-Qnzhic3DgbigzARA_E5GxbUBA',
      'x-internal-secret', s),
    timeout_milliseconds := 15000);
exception when others then
  raise warning 'could not call %: %', p_name, sqlerrm;
end $$;

-- ---------- Daily summary -------------------------------------------------
alter table public.notification_recipients add column if not exists daily_summary boolean not null default true;

create or replace function public.app_recipient_set_summary(p_token text, p_id uuid, p_on boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  update public.notification_recipients set daily_summary = coalesce(p_on, false) where id = p_id;
end $$;

-- Everything the 07:00 email needs. Called by the edge function with either the
-- internal secret (the scheduled run) or an admin's session token ("Send now").
create or replace function public.app_daily_summary(p_secret text default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  me public.staff%rowtype;
  since timestamptz := now() - interval '24 hours';
  today date := (now() at time zone 'Europe/London')::date;
  result jsonb;
begin
  if p_token is not null then
    me := public._me(p_token);
    if me.role <> 'admin' then raise exception 'forbidden'; end if;
  elsif not public._internal_ok(p_secret) then
    raise exception 'forbidden';
  elsif public._setting('summary_last_sent') = today::text then
    return jsonb_build_object('skip', 'already_sent_today');
  end if;

  select jsonb_build_object(
    'today', today,
    'since', since,
    'recipients', coalesce((select jsonb_agg(r.email order by r.name) from public.notification_recipients r
                             where r.active and r.daily_summary), '[]'::jsonb),
    'handovers', coalesce((select jsonb_agg(jsonb_build_object(
        'id', h.id, 'author', s.full_name, 'shift_date', h.shift_date,
        'shift_start', h.shift_start, 'shift_end', h.shift_end,
        'summary', left(h.summary, 400),
        'incidents', h.member_incidents <> '', 'first_aid', h.first_aid <> '',
        'open_actions', (select count(*) from public.handover_actions a where a.handover_id = h.id and a.status = 'open'),
        'acks', (select count(*) from public.handover_acknowledgements k where k.handover_id = h.id)
      ) order by h.created_at)
      from public.handovers h join public.staff s on s.id = h.author_id
      where h.created_at >= since), '[]'::jsonb),
    'reported', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'title', i.title, 'area', i.area, 'priority', i.priority, 'flagged', i.flagged,
        'status', i.status, 'by', s.full_name) order by i.created_at)
      from public.maintenance_issues i join public.staff s on s.id = i.reported_by
      where i.created_at >= since), '[]'::jsonb),
    'resolved', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'title', i.title, 'area', i.area,
        'days', round(extract(epoch from i.resolved_at - i.created_at) / 86400.0, 1)) order by i.resolved_at)
      from public.maintenance_issues i
      where i.status = 'resolved' and i.resolved_at >= since), '[]'::jsonb),
    'open', (select jsonb_build_object(
        'total', count(*),
        'flagged', count(*) filter (where flagged),
        'urgent', count(*) filter (where priority = 'urgent'),
        'high', count(*) filter (where priority = 'high'))
      from public.maintenance_issues where status <> 'resolved'),
    'attention', coalesce((select jsonb_agg(x order by x->>'rank', x->>'created_at') from (
        select jsonb_build_object(
          'id', i.id, 'title', i.title, 'area', i.area, 'priority', i.priority, 'flagged', i.flagged,
          'status', i.status, 'days_open', (today - (i.created_at at time zone 'Europe/London')::date),
          'created_at', i.created_at,
          'rank', case when i.flagged then 0 when i.priority = 'urgent' then 1 else 2 end) as x
        from public.maintenance_issues i
        where i.status <> 'resolved' and (i.flagged or i.priority in ('urgent', 'high'))
        order by case when i.flagged then 0 when i.priority = 'urgent' then 1 else 2 end, i.created_at
        limit 12) t), '[]'::jsonb),
    'pm_overdue', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'title', t.title, 'area', t.area, 'next_due', t.next_due) order by t.next_due)
      from public.pm_tasks t where t.active and t.next_due < today), '[]'::jsonb),
    'pm_today', (select count(*) from public.pm_tasks t where t.active and t.next_due = today),
    'pm_done', (select count(*) from public.pm_log l where l.done_at >= since),
    'actions_open', (select count(*) from public.handover_actions where status = 'open'),
    'actions_new', (select count(*) from public.handover_actions where created_at >= since),
    'actions_done', (select count(*) from public.handover_actions where status = 'done' and completed_at >= since),
    'notices', coalesce((select jsonb_agg(jsonb_build_object(
        'title', n.title, 'important', n.important, 'author', s.full_name) order by n.created_at)
      from public.notices n join public.staff s on s.id = n.author_id
      where n.created_at >= since), '[]'::jsonb)
  ) into result;
  return result;
end $$;

-- Record how the send went. A successful scheduled send stops a second one that day.
create or replace function public.app_daily_summary_log(
  p_secret text, p_token text, p_recipients text[], p_success boolean, p_detail text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype;
begin
  if p_token is not null then
    me := public._me(p_token);
    if me.role <> 'admin' then raise exception 'forbidden'; end if;
  elsif not public._internal_ok(p_secret) then
    raise exception 'forbidden';
  end if;
  insert into public.notification_log (issue_id, recipients, success, detail)
  values (null, coalesce(p_recipients, '{}'), coalesce(p_success, false),
          'Daily summary' || case when p_token is not null then ' (sent by hand)' else '' end || ': ' || left(coalesce(p_detail, ''), 900));
  if p_token is null and p_success then
    perform public._set_setting('summary_last_sent', ((now() at time zone 'Europe/London')::date)::text);
  end if;
end $$;

-- When the last summaries went, for the Email alerts page.
create or replace function public.app_daily_summary_status(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  return jsonb_build_object(
    'scheduled', exists (select 1 from cron.job where jobname = 'mh-daily-summary'),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('sent_at', l.sent_at, 'success', l.success,
                         'count', cardinality(l.recipients), 'detail', left(l.detail, 160)) order by l.sent_at desc)
                        from (select * from public.notification_log where detail like 'Daily summary%'
                              order by sent_at desc limit 5) l), '[]'::jsonb));
end $$;

-- ---------- Phone notifications ---------------------------------------------
create table if not exists public.push_subscriptions (
  id              uuid primary key default gen_random_uuid(),
  staff_id        uuid not null references public.staff(id) on delete cascade,
  endpoint        text not null unique check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  p256dh          text not null check (length(p256dh) between 40 and 200),
  auth            text not null check (length(auth) between 10 and 100),
  device          text not null default '',
  want_flags      boolean not null default true,
  want_handovers  boolean not null default true,
  want_notices    boolean not null default true,
  created_at      timestamptz not null default now(),
  last_sent_at    timestamptz
);
alter table public.push_subscriptions enable row level security;
create index if not exists push_subscriptions_staff on public.push_subscriptions (staff_id);

-- Is push set up, and which of my devices are signed up?
create or replace function public.app_push_status(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return jsonb_build_object(
    'public_key', public._setting('vapid_public_key'),
    'devices', coalesce((select jsonb_agg(jsonb_build_object(
        'endpoint', p.endpoint, 'device', p.device, 'want_flags', p.want_flags,
        'want_handovers', p.want_handovers, 'want_notices', p.want_notices,
        'created_at', p.created_at) order by p.created_at)
      from public.push_subscriptions p where p.staff_id = me.id), '[]'::jsonb),
    'total_devices', case when me.role = 'admin' then (select count(*) from public.push_subscriptions) end);
end $$;

create or replace function public.app_push_subscribe(
  p_token text, p_endpoint text, p_p256dh text, p_auth text, p_device text,
  p_flags boolean, p_handovers boolean, p_notices boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if public._setting('vapid_public_key') is null then raise exception 'push_not_set_up'; end if;
  insert into public.push_subscriptions (staff_id, endpoint, p256dh, auth, device, want_flags, want_handovers, want_notices)
  values (me.id, p_endpoint, p_p256dh, p_auth, left(coalesce(p_device, ''), 80),
          coalesce(p_flags, true), coalesce(p_handovers, true), coalesce(p_notices, true))
  on conflict (endpoint) do update set
    staff_id = excluded.staff_id, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device,
    want_flags = excluded.want_flags, want_handovers = excluded.want_handovers, want_notices = excluded.want_notices;
end $$;

create or replace function public.app_push_unsubscribe(p_token text, p_endpoint text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  delete from public.push_subscriptions where endpoint = p_endpoint and staff_id = me.id;
end $$;

-- Admin turns phone notifications on with a key made in their own browser.
-- A new key means every device has to sign up again, so the old sign-ups are removed.
create or replace function public.app_push_set_key(p_token text, p_public_key text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if me.role <> 'admin' then raise exception 'forbidden'; end if;
  if p_public_key is null then
    delete from public.app_settings where key = 'vapid_public_key';
  elsif p_public_key !~ '^[A-Za-z0-9_-]{86,88}$' then
    raise exception 'bad_request';
  else
    perform public._set_setting('vapid_public_key', p_public_key);
  end if;
  delete from public.push_subscriptions where id is not null; -- Supabase refuses a DELETE with no WHERE
  insert into public.audit_log (table_name, record_id, action, changed_by, new_data)
  values ('app_settings', null, case when p_public_key is null then 'push_off' else 'push_key_set' end, me.id, null);
end $$;

-- What to send and to whom. Only the push-notify function can call this (it holds
-- the secret for that one request). Never includes the person who caused it.
create or replace function public.app_push_targets(p_secret text, p_kind text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  actor uuid; title text; body text; url text; tag text; want text;
  i public.maintenance_issues%rowtype; h public.handovers%rowtype; n public.notices%rowtype;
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
                and case want when 'want_flags' then p.want_flags
                              when 'want_handovers' then p.want_handovers
                              else p.want_notices end), '[]'::jsonb));
end $$;

-- A test message to the caller's own devices, from My account.
create or replace function public.app_push_test(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if public._setting('vapid_public_key') is null then raise exception 'push_not_set_up'; end if;
  return jsonb_build_object(
    'public_key', public._setting('vapid_public_key'),
    'message', jsonb_build_object('title', 'Notifications are working',
      'body', 'This device will now get Management Hub alerts.', 'url', './#/account', 'tag', 'test'),
    'subs', coalesce((select jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'keys',
                jsonb_build_object('p256dh', p.p256dh, 'auth', p.auth)))
              from public.push_subscriptions p where p.staff_id = me.id), '[]'::jsonb));
end $$;

-- After sending: note what worked and forget devices that have gone (uninstalled, signed out of the phone).
create or replace function public.app_push_result(p_secret text, p_token text, p_ok text[], p_gone text[])
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype;
begin
  if p_token is not null then
    me := public._me(p_token);
    update public.push_subscriptions set last_sent_at = now() where staff_id = me.id and endpoint = any(coalesce(p_ok, '{}'));
    delete from public.push_subscriptions where staff_id = me.id and endpoint = any(coalesce(p_gone, '{}'));
  elsif public._internal_ok(p_secret) then
    update public.push_subscriptions set last_sent_at = now() where endpoint = any(coalesce(p_ok, '{}'));
    delete from public.push_subscriptions where endpoint = any(coalesce(p_gone, '{}'));
  else
    raise exception 'forbidden';
  end if;
end $$;

-- ---------- Triggers that start a phone notification ------------------------
create or replace function public._push_on_change()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  if public._setting('vapid_public_key') is null then return null; end if;
  if tg_table_name = 'maintenance_issues' then
    if new.flagged and (tg_op = 'INSERT' or not old.flagged) then
      perform public._call_function('push-notify', jsonb_build_object('kind', 'flag', 'id', new.id));
    end if;
  elsif tg_table_name = 'handovers' then
    perform public._call_function('push-notify', jsonb_build_object('kind', 'handover', 'id', new.id));
  elsif tg_table_name = 'notices' then
    if new.important and (tg_op = 'INSERT' or not old.important) then
      perform public._call_function('push-notify', jsonb_build_object('kind', 'notice', 'id', new.id));
    end if;
  end if;
  return null;
end $$;

drop trigger if exists push_issue on public.maintenance_issues;
create trigger push_issue after insert or update of flagged on public.maintenance_issues
  for each row execute function public._push_on_change();
drop trigger if exists push_handover on public.handovers;
create trigger push_handover after insert on public.handovers
  for each row execute function public._push_on_change();
drop trigger if exists push_notice on public.notices;
create trigger push_notice after insert or update of important on public.notices
  for each row execute function public._push_on_change();

-- ---------- Who can call what ------------------------------------------------
revoke all on function public._setting(text), public._set_setting(text, text), public._internal_ok(text),
  public._call_function(text, jsonb), public._push_on_change() from public, anon, authenticated;

grant execute on function
  public.app_recipient_set_summary(text, uuid, boolean),
  public.app_daily_summary(text, text),
  public.app_daily_summary_log(text, text, text[], boolean, text),
  public.app_daily_summary_status(text),
  public.app_push_status(text),
  public.app_push_subscribe(text, text, text, text, text, boolean, boolean, boolean),
  public.app_push_unsubscribe(text, text),
  public.app_push_set_key(text, text),
  public.app_push_targets(text, text, uuid),
  public.app_push_test(text),
  public.app_push_result(text, text, text[], text[])
  to anon, authenticated;

-- ---------- One-off setup (run once, not part of re-runs) -----------------------
-- The internal secret is made here and never shown:
--   do $$ declare s text := encode(extensions.gen_random_bytes(32), 'hex'); begin
--     perform vault.create_secret(s, 'mh_internal_secret', 'Lets the database start Management Hub edge functions');
--     perform public._set_setting('internal_secret_hash', public._hash(s));
--   end $$;
-- The 07:00 UK schedule (cron runs in UTC, so it fires at 06:00 and 07:00 UTC and
-- only the one that lands on 07:00 UK time goes ahead):
--   select cron.schedule('mh-daily-summary', '0 6,7 * * *', $$
--     select public._call_function('daily-summary', '{}'::jsonb)
--      where extract(hour from now() at time zone 'Europe/London') = 7 $$);
