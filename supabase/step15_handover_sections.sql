-- Step 15: handover sections (06/12/2026).
-- Star of the shift, Health & Safety, Hourly club walks & findings, Cleaning & Club Standards,
-- Pools & Spa, Gym & GroupEx, Maintenance notes, Deliveries, Member Experience (% score + notes),
-- Energy & Utilities. The older boxes (actions_completed, member_incidents, first_aid, pool_checks,
-- opening_closing_checks, other_notes) stay for older handovers and still display.

alter table public.handovers
  add column if not exists star_of_shift text not null default '',
  add column if not exists health_safety text not null default '',
  add column if not exists club_walks text not null default '',
  add column if not exists cleaning_standards text not null default '',
  add column if not exists pools_spa text not null default '',
  add column if not exists gym_groupex text not null default '',
  add column if not exists maintenance_notes text not null default '',
  add column if not exists deliveries text not null default '',
  add column if not exists member_experience_score smallint check (member_experience_score between 0 and 100),
  add column if not exists member_experience_notes text not null default '',
  add column if not exists energy_utilities text not null default '';

-- app_handover_save was rewritten: only keys present in p_data are changed (so editing never wipes
-- sections the form doesn't show), text capped at 10,000 characters, and member_experience_score
-- validated (0-100, else 'bad_score'). See the live definition for the full body.

-- Also updated in place:
--   app_handover_list and app_search_handovers leave the long section text out of results;
--     search matches the new sections too.
--   _period_stats: 'incidents' counts health_safety or member_incidents; adds mx_avg and mx_count.
--   app_monthly_report: the incident list uses health_safety (falling back to member_incidents).
--   app_daily_summary: 'incidents' includes health_safety; each handover carries mx_score.
