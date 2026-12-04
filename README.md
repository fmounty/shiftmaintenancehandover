# Duty Handover – David Lloyd Newbury

An internal web app for shift handovers, the maintenance log and need-to-know information between shifts.
Each member of staff has their own login. Flagged maintenance issues email the people you choose (for example
you, the maintenance operative and the assistant general manager).

> Internal staff tool – not an official David Lloyd product.

## How it fits together

| Part | What it does | Where it lives |
|---|---|---|
| Website (`index.html`, `css/`, `js/`) | What staff see and use | GitHub Pages (free) |
| Database + logins | Stores handovers, issues and accounts; enforces who can do what | Supabase (free tier) |
| Email function (`supabase/functions/notify-flagged-issue`) | Sends the flagged-issue email | Supabase Edge Functions |
| Email sending | Delivers the emails | Resend (free tier) |

No build step is needed: the site is plain HTML, CSS and JavaScript.

## Build progress

- [x] **Step 1** – project structure, database, logins, roles, team admin, email-alert recipients, email function
- [ ] **Step 2** – shift handovers, outstanding actions, acknowledgements
- [ ] **Step 3** – maintenance log with flagging (sends the emails)
- [ ] **Step 4** – dashboard, history and search

---

## One-off setup

### 1. Create the Supabase project
1. Go to <https://supabase.com>, sign up and click **New project**.
2. Name it (e.g. `duty-handover`), set a database password (save it somewhere safe) and choose the **London (eu-west-2)** region.
3. Wait a minute or two for it to finish setting up.

### 2. Create the database
1. In Supabase, open **SQL Editor → New query**.
2. Paste in everything from `supabase/schema.sql` and click **Run**. You should see "Success".

### 3. Lock down sign-ups and set the web address
1. **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up". Only people you invite can get in.
2. **Authentication → URL Configuration**:
   - **Site URL**: your GitHub Pages address, e.g. `https://YOUR-USERNAME.github.io/duty-handover/`
   - **Redirect URLs**: add the same address.

### 4. Make yourself the first admin
1. **Authentication → Users → Add user → Send invitation**, enter your own email.
2. Open the email and click the link. It will open the app, where you set your name and password.
3. Back in **SQL Editor**, run this (with your email):
   ```sql
   update public.profiles set role = 'admin' where email = 'you@example.com';
   ```
4. Refresh the app. You'll now see the **Admin** section.

Invite everyone else the same way (step 4.1). They start as Staff, and you can change their role in **Admin → Team**.

### 5. Connect the website to Supabase
1. In Supabase, open **Project Settings → API** (or **API Keys**).
2. Copy the **Project URL** and the **anon / publishable** key.
3. Paste them into `js/config.js`.
   *(The anon key is safe to publish. **Never** put the `service_role` / secret key in the website.)*

### 6. Put it on GitHub Pages
1. Create a new repository on GitHub (e.g. `duty-handover`) and upload these files.
2. In the repo, go to **Settings → Pages**.
3. Under **Source** choose **Deploy from a branch**, then branch **main** and folder **/ (root)**, then **Save**.
4. After a minute your app is live at `https://YOUR-USERNAME.github.io/duty-handover/`.

### 7. Set up the flagged-issue emails
**a. Resend (sends the emails)**
1. Sign up at <https://resend.com>.
2. **Domains → Add domain**, add a domain you own and follow the DNS steps. Until a domain is verified,
   Resend will only deliver to *your own* signup email, which is fine for testing.
3. **API Keys → Create API key**, then copy it.

**b. The email function in Supabase**
1. Open **Edge Functions → Deploy a new function → Via Editor**.
2. Name it exactly `notify-flagged-issue`.
3. Replace the example code with everything from `supabase/functions/notify-flagged-issue/index.ts`, then click **Deploy**.
4. Open **Edge Functions → Secrets** and add:
   | Name | Value |
   |---|---|
   | `RESEND_API_KEY` | the key from Resend |
   | `EMAIL_FROM` | e.g. `Duty Handover <alerts@your-domain.co.uk>` (use `onboarding@resend.dev` while testing) |
   | `APP_URL` | your GitHub Pages address |

**c. Choose who gets the emails**
In the app go to **Admin → Email alerts** and add yourself, the maintenance operative and the assistant general manager.

---

## Roles

| | Staff | Duty Manager | Admin |
|---|:-:|:-:|:-:|
| Write handovers, report and flag issues | ✓ | ✓ | ✓ |
| Edit anyone's handover, delete actions or issues | | ✓ | ✓ |
| See the audit trail and email log | | ✓ | ✓ |
| Manage the team and email recipients | | | ✓ |

Every change to handovers, actions, issues, profiles and recipients is recorded in `audit_log`.
