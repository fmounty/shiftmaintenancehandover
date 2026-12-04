-- =====================================================================
-- Step 5 – photos on maintenance issues, and the notice board
-- (applied after step4_history.sql)
--
-- Photos are resized in the browser (max 1600px JPEG + a 360px thumbnail)
-- and stored in the database, so they go through the same token checks as
-- everything else – no separate storage permissions to manage.
-- =====================================================================

-- ---------- Photos ----------------------------------------------------
-- base64 without the line breaks Postgres adds every 76 characters
create or replace function public._b64(b bytea)
returns text language sql immutable set search_path = public as $$ select translate(encode(b, 'base64'), E'\n', '') $$;

create table public.issue_photos (
  id          uuid primary key default gen_random_uuid(),
  issue_id    uuid not null references public.maintenance_issues(id) on delete cascade,
  staff_id    uuid not null references public.staff(id),
  mime        text not null default 'image/jpeg' check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  data        bytea not null check (octet_length(data) <= 1500000),
  thumb       bytea not null check (octet_length(thumb) <= 120000),
  created_at  timestamptz not null default now()
);
create index on public.issue_photos (issue_id, created_at);
alter table public.issue_photos enable row level security;

alter table public.maintenance_comments drop constraint if exists maintenance_comments_kind_check;
alter table public.maintenance_comments add constraint maintenance_comments_kind_check
  check (kind in ('note', 'status', 'flag', 'unflag', 'created', 'edited', 'photo'));

create or replace function public.app_issue_photo_add(p_token text, p_issue uuid, p_mime text, p_data text, p_thumb text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); pid uuid;
begin
  if not exists (select 1 from public.maintenance_issues where id = p_issue) then raise exception 'not_found'; end if;
  if (select count(*) from public.issue_photos where issue_id = p_issue) >= 6 then raise exception 'too_many_photos'; end if;
  insert into public.issue_photos (issue_id, staff_id, mime, data, thumb)
  values (p_issue, me.id, coalesce(p_mime, 'image/jpeg'), decode(p_data, 'base64'), decode(p_thumb, 'base64'))
  returning id into pid;
  perform public._issue_note(p_issue, 'photo', '');
  return pid;
end $$;

create or replace function public.app_issue_photo_get(p_token text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); ph public.issue_photos%rowtype;
begin
  select * into ph from public.issue_photos where id = p_id;
  if not found then raise exception 'not_found'; end if;
  return jsonb_build_object('mime', ph.mime, 'data', public._b64(ph.data));
end $$;

create or replace function public.app_issue_photo_delete(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); ph public.issue_photos%rowtype;
begin
  select * into ph from public.issue_photos where id = p_id;
  if not found then return; end if;
  if ph.staff_id <> me.id and not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  delete from public.issue_photos where id = p_id;
end $$;

-- Issue page: add thumbnails (full images are fetched one at a time when tapped).
create or replace function public.app_issue_get(p_token text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); i public.maintenance_issues%rowtype;
begin
  select * into i from public.maintenance_issues where id = p_id;
  if not found then raise exception 'not_found'; end if;
  return public._issue_json(i, me) || jsonb_build_object(
    'timeline', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'body', c.body, 'created_at', c.created_at,
                                   'author_name', s.full_name) order by c.created_at)
                            from public.maintenance_comments c left join public.staff s on s.id = c.author_id
                           where c.issue_id = i.id), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('id', ph.id, 'thumb', public._b64(ph.thumb), 'mime', ph.mime,
                                 'by', s.full_name, 'created_at', ph.created_at,
                                 'can_delete', ph.staff_id = me.id or public._is_manager(me.role)) order by ph.created_at)
                          from public.issue_photos ph join public.staff s on s.id = ph.staff_id
                         where ph.issue_id = i.id), '[]'::jsonb),
    'emails', case when public._is_manager(me.role) then coalesce((
                select jsonb_agg(jsonb_build_object('sent_at', n.sent_at, 'recipients', n.recipients, 'success', n.success,
                                 'detail', case when n.success then '' else left(n.detail, 200) end) order by n.sent_at desc)
                  from public.notification_log n where n.issue_id = i.id), '[]'::jsonb) end);
end $$;

-- Lists show a photo count.
create or replace function public._issue_json(i public.maintenance_issues, me public.staff)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(i) || jsonb_build_object(
    'reporter_name', (select full_name from public.staff where id = i.reported_by),
    'flagger_name', (select full_name from public.staff where id = i.flagged_by),
    'can_edit', i.reported_by = me.id or public._is_manager(me.role),
    'can_delete', public._is_manager(me.role),
    'comment_count', (select count(*) from public.maintenance_comments c where c.issue_id = i.id and c.kind = 'note'),
    'photo_count', (select count(*) from public.issue_photos p where p.issue_id = i.id))
$$;

-- The email function attaches the photos.
create or replace function public.app_flag_email_payload(p_token text, p_issue uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); i public.maintenance_issues%rowtype;
begin
  select * into i from public.maintenance_issues where id = p_issue;
  if not found then raise exception 'not_found'; end if;
  if not i.flagged then raise exception 'not_flagged'; end if;
  return jsonb_build_object(
    'caller_name', me.full_name,
    'issue', to_jsonb(i) || jsonb_build_object(
       'reporter_name', (select full_name from public.staff where id = i.reported_by),
       'flagger_name', (select full_name from public.staff where id = i.flagged_by)),
    'recipients', coalesce((select jsonb_agg(email) from public.notification_recipients where active), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('mime', mime, 'data', public._b64(data)) order by created_at)
                          from (select * from public.issue_photos where issue_id = i.id order by created_at limit 4) p), '[]'::jsonb));
end $$;

-- ---------- Notice board ---------------------------------------------
create table public.notices (
  id          uuid primary key default gen_random_uuid(),
  author_id   uuid not null references public.staff(id),
  title       text not null check (length(title) between 1 and 140),
  body        text not null default '' check (length(body) <= 5000),
  important   boolean not null default false,
  pinned      boolean not null default false,
  expires_on  date,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create table public.notice_reads (
  notice_id  uuid not null references public.notices(id) on delete cascade,
  staff_id   uuid not null references public.staff(id),
  read_at    timestamptz not null default now(),
  primary key (notice_id, staff_id)
);
alter table public.notices enable row level security;
alter table public.notice_reads enable row level security;
create trigger notices_touch before update on public.notices for each row execute function public.touch_updated_at();
create trigger audit_notices after insert or update or delete on public.notices for each row execute function public.write_audit();

create or replace function public._notice_json(n public.notices, me public.staff)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(n) || jsonb_build_object(
    'author_name', (select full_name from public.staff where id = n.author_id),
    'read_by_me', exists (select 1 from public.notice_reads r where r.notice_id = n.id and r.staff_id = me.id),
    'read_count', (select count(*) from public.notice_reads r where r.notice_id = n.id),
    'staff_count', (select count(*) from public.staff where active),
    'expired', n.expires_on is not null and n.expires_on < (now() at time zone 'Europe/London')::date,
    'can_edit', public._is_manager(me.role))
$$;

-- p_scope: 'current' (not expired) or 'all'.
create or replace function public.app_notice_list(p_token text, p_scope text default 'current')
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((
    select jsonb_agg(public._notice_json(n, me) order by n.pinned desc, n.important desc, n.created_at desc)
      from public.notices n
     where coalesce(p_scope, 'current') = 'all'
        or n.expires_on is null or n.expires_on >= (now() at time zone 'Europe/London')::date
  ), '[]'::jsonb);
end $$;

create or replace function public.app_notice_save(p_token text, p_id uuid, p_title text, p_body text,
                                                  p_important boolean, p_pinned boolean, p_expires_on date)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); nid uuid;
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  if coalesce(trim(p_title), '') = '' then raise exception 'bad_request'; end if;
  if p_id is null then
    insert into public.notices (author_id, title, body, important, pinned, expires_on)
    values (me.id, trim(p_title), trim(coalesce(p_body, '')), coalesce(p_important, false), coalesce(p_pinned, false), p_expires_on)
    returning id into nid;
    -- the author has obviously read it
    insert into public.notice_reads (notice_id, staff_id) values (nid, me.id);
  else
    update public.notices set title = trim(p_title), body = trim(coalesce(p_body, '')), important = coalesce(p_important, false),
           pinned = coalesce(p_pinned, false), expires_on = p_expires_on
     where id = p_id returning id into nid;
    if nid is null then raise exception 'not_found'; end if;
  end if;
  return nid;
end $$;

create or replace function public.app_notice_delete(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  delete from public.notices where id = p_id;
end $$;

create or replace function public.app_notice_read(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  insert into public.notice_reads (notice_id, staff_id) values (p_id, me.id) on conflict do nothing;
end $$;

-- Who has / hasn't read a notice (managers).
create or replace function public.app_notice_readers(p_token text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  return jsonb_build_object(
    'read', coalesce((select jsonb_agg(jsonb_build_object('full_name', s.full_name, 'read_at', r.read_at) order by r.read_at)
                        from public.notice_reads r join public.staff s on s.id = r.staff_id where r.notice_id = p_id), '[]'::jsonb),
    'not_read', coalesce((select jsonb_agg(s.full_name order by s.full_name) from public.staff s
                           where s.active and not exists (select 1 from public.notice_reads r where r.notice_id = p_id and r.staff_id = s.id)), '[]'::jsonb));
end $$;

revoke execute on function public._notice_json(public.notices, public.staff), public._b64(bytea) from public, anon, authenticated;
grant execute on function
  public.app_issue_photo_add(text, uuid, text, text, text), public.app_issue_photo_get(text, uuid),
  public.app_issue_photo_delete(text, uuid),
  public.app_notice_list(text, text), public.app_notice_save(text, uuid, text, text, boolean, boolean, date),
  public.app_notice_delete(text, uuid), public.app_notice_read(text, uuid), public.app_notice_readers(text, uuid)
  to anon, authenticated;
