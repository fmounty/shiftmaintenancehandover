# Management Hub – David Lloyd Newbury

An internal web app for shift handovers, the maintenance log and need-to-know information between shifts.
Each member of staff signs in with their own **username and password**. Flagged maintenance issues email the
people you choose (for example you, the maintenance operative and the assistant general manager).

> Internal staff tool – not an official David Lloyd product.

Live at: **https://nbymanagementhub.com** (GitHub Pages custom domain; the old github.io address redirects)

## How it fits together

| Part | What it does | Where it lives |
|---|---|---|
| Website (`index.html`, `css/`, `js/`) | What staff see and use | GitHub Pages |
| Database (`supabase/schema.sql`) | Stores accounts, handovers and issues; checks every request | Supabase project **Shift/Maintenance Hub** |
| Email function (`supabase/functions/notify-flagged-issue`) | Sends the flagged-issue email | Supabase Edge Functions |
| Email sending | Delivers the emails | Resend |

No build step: the site is plain HTML, CSS and JavaScript.

### How logins work
Logins don't use Supabase's built-in email accounts. Like the Ops Assistant Hub, accounts live in the app's
own `staff` table:

- Passwords are stored as bcrypt hashes, never in plain text.
- Signing in gives the browser a random session token that lasts 12 hours and is extended while in use.
- Five wrong passwords lock that username for 5 minutes.
- Every table is locked, so the public key can't read anything directly. All reads and writes go through
  `app_*` database functions, which check the token and the person's role.
- **Admins create accounts** in *Admin → Team*. The app generates a temporary password to hand over in person,
  and the person picks their own the first time they sign in.
- **Forgotten passwords:** an admin clicks *Reset password* to issue a new temporary one.

## Build progress

- [x] **Step 1** – structure, database, username/password logins, roles, team admin, email-alert recipients, email function
- [x] **Step 2** – shift handovers, outstanding actions, acknowledgements (`supabase/step2_handovers.sql`)
- [x] **Step 3** – maintenance log with flagging and email alerts (`supabase/step3_maintenance.sql`)
- [x] **Step 4** – history and search, activity log, CSV download (`supabase/step4_history.sql`)
- [x] **Step 5** – photos on maintenance issues, notice board, print or save a handover as PDF (`supabase/step5_photos_notices.sql`)
- [ ] ~~Step 6 – shift checklists~~: built, then removed from the app on 05/12/2026 (checks are done in house). The database tables in `supabase/step6_checklists.sql` are unused.
- [x] **Step 7** – Start my shift briefing, night mode, live updates and menu badges (`supabase/step7_live.sql`)
- [x] **Step 8** – Insights page, planned maintenance schedule and quick search (Cmd/Ctrl+K) (`supabase/step8_insights_planned.sql`)
- [x] **Step 9** – Works offline (`sw.js` plus saved copies of pages already opened), a 07:00 daily summary email, and phone notifications (`supabase/step9_summary_push.sql`, edge functions `daily-summary` and `push-notify`)

- [x] **Step 10** – Monthly report for the GM (print or PDF) and saving with no signal: new handovers and fault reports (with photos) wait on the device and send themselves when signal returns (`supabase/step10_report_outbox.sql`, `js/outbox.js`, `js/report.js`)
- [x] **Step 11** – Contractor key log: lend a key with an optional signature, see who has it and when it's due back, sign it back in. Overdue keys show on the dashboard, the menu badge and the 07:00 summary (`supabase/step11_keys.sql`, `js/keys.js`)

### How the daily summary and phone alerts are started
The database holds a random secret in Supabase Vault (only its hash is in `app_settings`).
pg_cron calls `daily-summary` at 07:00 UK time, and triggers call `push-notify` when an issue is
flagged, a handover is written or an important notice is posted. Both go out through pg_net and
pass the secret, which the functions hand back to the database to get their data. No admin key is used.
Phone notifications also need a `VAPID_PRIVATE_KEY` secret, made on the Alerts page.

## Setup

Already done: the database is created, the email function is deployed and `js/config.js` is filled in.

1. **Switch on GitHub Pages.** In the repo, go to **Settings → Pages → Deploy from a branch → main → / (root) → Save**.
2. **Create your admin account.** Open the live site. The first visit shows a one-time *Welcome* screen. Enter your
   name, a username and a password. That account becomes the admin, and the screen never appears again.
3. **Add the team** in *Admin → Team*.
4. **Email alerts:**
   1. Sign up at <https://resend.com>, then go to **API Keys → Create API key**.
      (To email anyone other than yourself, also add and verify a domain under **Domains**.)
   2. In Supabase, open **Edge Functions → Secrets** and add:
      | Name | Value |
      |---|---|
      | `RESEND_API_KEY` | the key from Resend |
      | `EMAIL_FROM` | e.g. `Management Hub <alerts@your-domain.co.uk>` (`onboarding@resend.dev` while testing) |
      | `APP_URL` | `https://nbymanagementhub.com/` |
   3. In the app, add the people who should get alerts under *Admin → Email alerts*.

## Roles

| | Staff | Duty Manager | Admin |
|---|:-:|:-:|:-:|
| Write handovers, report and flag issues | ✓ | ✓ | ✓ |
| Edit anyone's handover, delete actions or issues | | ✓ | ✓ |
| See email-alert recipients and the audit trail | | ✓ | ✓ |
| Add people, reset passwords, manage email recipients | | | ✓ |

Every change to accounts, handovers, actions, issues and recipients is recorded in `audit_log`, along with who made it.
