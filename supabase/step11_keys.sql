-- Step 11: contractor key log.
-- Keys (plant room, roof, boiler house...) are lent to contractors and signed back in.
-- A key can only be out with one person at a time. Anything not back by its due time
-- shows as overdue on the dashboard, the menu badge and the 07:00 summary.

create table if not exists public.club_keys (
  id          uuid primary key default gen_random_uuid(),
  label       text not null check (length(trim(label)) between 1 and 80),
  tag         text not null default '' check (length(tag) <= 20),       -- number on the key fob, e.g. "K12"
  area        public.club_area,
  notes       text not null default '' check (length(notes) <= 300),
  active      boolean not null default true,
  created_by  uuid references public.staff(id),
  created_at  timestamptz not null default now()
);

create table if not exists public.key_loans (
  id           uuid primary key default gen_random_uuid(),
  key_id       uuid not null references public.club_keys(id) on delete restrict,
  contractor   text not null check (length(trim(contractor)) between 1 and 100),
  company      text not null default '' check (length(company) <= 100),
  phone        text not null default '' check (length(phone) <= 40),
  purpose      text not null default '' check (length(purpose) <= 300),
  issue_id     uuid references public.maintenance_issues(id) on delete set null,
  issued_by    uuid not null references public.staff(id),
  issued_at    timestamptz not null default now(),
  due_back     timestamptz not null,
  returned_at  timestamptz,
  returned_to  uuid references public.staff(id),
  return_note  text not null default '' check (length(return_note) <= 300)
);
create unique index if not exists key_loans_one_out on public.key_loans (key_id) where returned_at is null;
create index if not exists key_loans_issued on public.key_loans (issued_at desc);

-- Kept apart so signature images don't bloat the audit log.
create table if not exists public.key_loan_signatures (
  loan_id  uuid primary key references public.key_loans(id) on delete cascade,
  data     text not null check (data ~ '^data:image/png;base64,' and length(data) < 200000)
);

alter table public.club_keys enable row level security;
alter table public.key_loans enable row level security;
alter table public.key_loan_signatures enable row level security;

drop trigger if exists audit_club_keys on public.club_keys;
create trigger audit_club_keys after insert or update or delete on public.club_keys for each row execute function public.write_audit();
drop trigger if exists audit_key_loans on public.key_loans;
create trigger audit_key_loans after insert or update or delete on public.key_loans for each row execute function public.write_audit();

create or replace function public._loan_json(l public.key_loans)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', l.id, 'key_id', l.key_id, 'contractor', l.contractor, 'company', l.company, 'phone', l.phone,
    'purpose', l.purpose, 'issue_id', l.issue_id,
    'issue_title', (select title from maintenance_issues where id = l.issue_id),
    'issued_at', l.issued_at, 'due_back', l.due_back, 'returned_at', l.returned_at, 'return_note', l.return_note,
    'issued_by_name', (select full_name from staff where id = l.issued_by),
    'returned_to_name', (select full_name from staff where id = l.returned_to),
    'key_label', k.label, 'key_tag', k.tag, 'key_area', k.area,
    'overdue', l.returned_at is null and l.due_back < now(),
    'returned_late', l.returned_at is not null and l.returned_at > l.due_back,
    'signed', exists (select 1 from key_loan_signatures s where s.loan_id = l.id))
  from club_keys k where k.id = l.key_id
$$;

-- Everything the Keys page needs in one go.
create or replace function public.app_key_board(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return jsonb_build_object(
    'can_manage', public._is_manager(me.role),
    'keys', coalesce((select jsonb_agg(jsonb_build_object(
        'id', k.id, 'label', k.label, 'tag', k.tag, 'area', k.area, 'notes', k.notes, 'active', k.active,
        'loan', (select public._loan_json(l) from key_loans l where l.key_id = k.id and l.returned_at is null))
        order by k.active desc, lower(k.label), k.tag)
      from club_keys k), '[]'::jsonb),
    'out', coalesce((select jsonb_agg(public._loan_json(l) order by l.due_back)
      from key_loans l where l.returned_at is null), '[]'::jsonb),
    'contractors', coalesce((select jsonb_agg(c order by c->>'contractor') from (
        select distinct on (lower(contractor), lower(company))
               jsonb_build_object('contractor', contractor, 'company', company, 'phone', phone) as c
        from (select * from key_loans order by issued_at desc limit 300) recent
        order by lower(contractor), lower(company), issued_at desc) d), '[]'::jsonb),
    'open_issues', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'title', i.title, 'area', i.area) order by i.created_at desc)
      from maintenance_issues i where i.status <> 'resolved'), '[]'::jsonb));
end $$;

-- Just the keys that are out, for the dashboard.
create or replace function public.app_keys_out(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  return coalesce((select jsonb_agg(public._loan_json(l) order by l.due_back)
    from key_loans l where l.returned_at is null), '[]'::jsonb);
end $$;

create or replace function public.app_key_save(p_token text, p_id uuid, p_label text, p_tag text,
                                               p_area public.club_area, p_notes text, p_active boolean)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); kid uuid;
begin
  if not public._is_manager(me.role) then raise exception 'forbidden'; end if;
  if length(trim(coalesce(p_label, ''))) = 0 then raise exception 'bad_request'; end if;
  if p_id is null then
    insert into club_keys (label, tag, area, notes, created_by)
    values (trim(p_label), trim(coalesce(p_tag, '')), p_area, trim(coalesce(p_notes, '')), me.id) returning id into kid;
  else
    if not coalesce(p_active, true) and exists (select 1 from key_loans where key_id = p_id and returned_at is null) then
      raise exception 'key_out';
    end if;
    update club_keys set label = trim(p_label), tag = trim(coalesce(p_tag, '')), area = p_area,
                         notes = trim(coalesce(p_notes, '')), active = coalesce(p_active, true)
     where id = p_id returning id into kid;
    if kid is null then raise exception 'not_found'; end if;
  end if;
  return kid;
end $$;

create or replace function public.app_key_lend(p_token text, p_key uuid, p_contractor text, p_company text, p_phone text,
                                               p_purpose text, p_issue uuid, p_due_back timestamptz, p_signature text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); k club_keys%rowtype; lid uuid;
begin
  select * into k from club_keys where id = p_key for update;
  if not found then raise exception 'not_found'; end if;
  if not k.active then raise exception 'key_retired'; end if;
  if exists (select 1 from key_loans where key_id = p_key and returned_at is null) then raise exception 'key_out'; end if;
  if length(trim(coalesce(p_contractor, ''))) = 0 then raise exception 'bad_request'; end if;
  if p_due_back is null or p_due_back < now() - interval '5 minutes' or p_due_back > now() + interval '30 days' then
    raise exception 'bad_due';
  end if;
  insert into key_loans (key_id, contractor, company, phone, purpose, issue_id, issued_by, due_back)
  values (p_key, trim(p_contractor), trim(coalesce(p_company, '')), trim(coalesce(p_phone, '')),
          trim(coalesce(p_purpose, '')), p_issue, me.id, p_due_back)
  returning id into lid;
  if p_signature is not null and p_signature <> '' then
    insert into key_loan_signatures (loan_id, data) values (lid, p_signature);
  end if;
  return lid;
end $$;

create or replace function public.app_key_return(p_token text, p_loan uuid, p_note text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token);
begin
  update key_loans set returned_at = now(), returned_to = me.id, return_note = trim(coalesce(p_note, ''))
   where id = p_loan and returned_at is null;
  if not found then
    if exists (select 1 from key_loans where id = p_loan) then raise exception 'already_returned'; end if;
    raise exception 'not_found';
  end if;
end $$;

create or replace function public.app_key_loan_get(p_token text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); l key_loans%rowtype;
begin
  select * into l from key_loans where id = p_id;
  if not found then raise exception 'not_found'; end if;
  return public._loan_json(l) || jsonb_build_object(
    'signature', (select data from key_loan_signatures where loan_id = l.id));
end $$;

create or replace function public.app_key_history(p_token text, p_key uuid default null, p_q text default null, p_limit int default 100)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); q text := nullif(trim(coalesce(p_q, '')), '');
begin
  return coalesce((select jsonb_agg(public._loan_json(l) order by l.issued_at desc) from (
      select l.* from key_loans l join club_keys k on k.id = l.key_id
      where (p_key is null or l.key_id = p_key)
        and (q is null or l.contractor ilike '%' || q || '%' or l.company ilike '%' || q || '%'
             or k.label ilike '%' || q || '%' or k.tag ilike '%' || q || '%' or l.purpose ilike '%' || q || '%')
      order by l.issued_at desc limit least(greatest(coalesce(p_limit, 100), 1), 500)) l), '[]'::jsonb);
end $$;

-- Menu badge: keys out, and how many are overdue.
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
    (select count(*) from public.key_loans where returned_at is null and due_back < now()),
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
    'pm_due', (select count(*) from public.pm_tasks where active and next_due <= public._london_today()),
    'keys_out', (select count(*) from public.key_loans where returned_at is null),
    'keys_overdue', (select count(*) from public.key_loans where returned_at is null and due_back < now()));
end $$;

revoke all on function public._loan_json(public.key_loans) from public, anon, authenticated;
grant execute on function
  public.app_key_board(text), public.app_keys_out(text),
  public.app_key_save(text, uuid, text, text, public.club_area, text, boolean),
  public.app_key_lend(text, uuid, text, text, text, text, uuid, timestamptz, text),
  public.app_key_return(text, uuid, text), public.app_key_loan_get(text, uuid),
  public.app_key_history(text, uuid, text, int), public.app_pulse(text)
  to anon, authenticated;

-- The 07:00 summary also lists keys still out. Applied by editing app_daily_summary in
-- place (adds a 'keys_out' entry just before 'notices'):
--   'keys_out', coalesce((select jsonb_agg(jsonb_build_object('key', k.label, 'tag', k.tag,
--      'contractor', l.contractor, 'company', l.company, 'issued_at', l.issued_at, 'due_back', l.due_back,
--      'overdue', l.due_back < now()) order by l.due_back)
--    from public.key_loans l join public.club_keys k on k.id = l.key_id where l.returned_at is null), '[]'::jsonb),
