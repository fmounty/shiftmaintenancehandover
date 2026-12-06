-- Step 14: report maintenance issues as part of a handover.
-- Issues written in the handover form go on the Maintenance log as normal issues
-- (flagging still emails the Alerts list), and are linked back to the handover.

alter table public.maintenance_issues add column if not exists handover_id uuid references public.handovers(id) on delete set null;
create index if not exists maintenance_issues_handover on public.maintenance_issues (handover_id) where handover_id is not null;

-- app_issue_save_ref gains p_handover_ref (the handover's client_ref). It links the issue to that
-- handover only if the caller wrote the handover. Works for offline saves too, as long as the
-- handover is sent first (the outbox sends handovers before issues).
drop function if exists public.app_issue_save_ref(text, uuid, timestamptz, public.club_area, text, text, text, public.priority_level, boolean, text);
create or replace function public.app_issue_save_ref(
  p_token text, p_ref uuid, p_written_at timestamptz, p_area public.club_area, p_location text, p_title text,
  p_description text, p_priority public.priority_level, p_flag boolean default false, p_flag_reason text default '',
  p_handover_ref uuid default null)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare me public.staff%rowtype := public._me(p_token); iid uuid; hid uuid;
begin
  if p_ref is null then raise exception 'bad_request'; end if;
  perform pg_advisory_xact_lock(hashtext(p_ref::text));
  select id into iid from public.maintenance_issues where client_ref = p_ref;
  if not found then
    iid := public.app_issue_save(p_token, null, p_area, p_location, p_title, p_description, p_priority, p_flag, p_flag_reason);
    update public.maintenance_issues
       set client_ref = p_ref,
           written_offline_at = case when p_written_at between now() - interval '14 days' and now() then p_written_at end
     where id = iid;
  end if;
  if p_handover_ref is not null then
    select id into hid from public.handovers where client_ref = p_handover_ref and author_id = me.id;
    if hid is not null then
      update public.maintenance_issues set handover_id = hid where id = iid and handover_id is null and reported_by = me.id;
    end if;
  end if;
  return iid;
end $$;
grant execute on function public.app_issue_save_ref(text, uuid, timestamptz, public.club_area, text, text, text, public.priority_level, boolean, text, uuid) to anon, authenticated;

-- app_handover_get also returns 'issues': the issues reported in that handover
-- (id, title, area, location, priority, status, flagged).

-- Every new issue is emailed (06/12/2026): app_flag_email_payload no longer raises 'not_flagged'.
-- The notify-flagged-issue edge function (v12) sends a "New maintenance issue" email for unflagged
-- issues and the red "Flagged" email for flagged ones. The app calls it after every new issue
-- (Report an issue, handover issues, and queued issues in the outbox), and again when an
-- existing issue is flagged later.
