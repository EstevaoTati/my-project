# Supabase — setup and data model

AI Business Intelligence accounts (Supabase Auth), their projects, contact
leads and product metrics are stored in Supabase. This is the setup.

## 1. Create a project for MWINDA alone

1. https://supabase.com → **New project**, in its own organisation or at
   least its own project. **Do not reuse a project that serves another
   product:** a project has one user list, one set of auth e-mails and one
   set of keys, so a second product would share MWINDA's sign-ups and any
   incident on one would reach the other. The free plan allows two active
   projects per organisation; if both are taken, pause one or upgrade
   (a paid decision for the founder).
2. Region: closest to the users — for the DRC, `eu-central-1` (Frankfurt).
3. Save the database password in a password manager.

## 2. Create the tables

SQL Editor → New query → run each file of `supabase/migrations/` **in
order** (`0001` … `0006`). `0004` schedules the reference refresh and the
retention purge with `pg_cron`; `0006` adds accounts: `projects.user_id`
(cascading delete), the `bi_usage` quota table and `bi_take_credit()`, and
schedules the 31-day usage purge.

Then **Advisors → Security advisor**: it must report no "RLS disabled" and
no "public can execute SECURITY DEFINER function" item.

## 3. Configure Auth (Authentication → settings)

| Setting | Value | Why |
|---|---|---|
| Sign-ups | enabled, **Confirm email ON** | No account works before its address is verified |
| Site URL | the production URL, e.g. `https://<site>.netlify.app` | Links in e-mails point here |
| Redirect URLs | `https://<site>/account/confirm`, `https://<site>/account/reset` | Nothing else may receive a token |
| Minimum password length | 12 | Matches the server-side policy |
| Leaked password protection | ON (where the plan offers it) | Refuses passwords from known breaches |
| Session time-box / inactivity timeout | e.g. 30 days / 7 days (plan permitting) | Bounds a stolen refresh token |
| Email OTP length | 8 or more | A short code is guessable |
| SMTP | a custom sender (Resend, Postmark, SES…) before launch | The built-in sender is rate-limited and for testing only |

**E-mail templates** (Authentication → Email templates). The site verifies
tokens itself, so the links must carry the token hash to its pages:

- *Confirm signup*:
  `{{ .SiteURL }}/account/confirm?token_hash={{ .TokenHash }}&type=email`
- *Reset password*:
  `{{ .SiteURL }}/account/reset?token_hash={{ .TokenHash }}&type=recovery`
- *Change email address*:
  `{{ .SiteURL }}/account/confirm?token_hash={{ .TokenHash }}&type=email_change`

## 4. Wire it to the site

Project Settings → API. Netlify → Site configuration → Environment variables:

| Supabase field | Netlify variable |
|---|---|
| Project URL | `SUPABASE_URL` |
| `anon` / publishable key | `SUPABASE_ANON_KEY` (used **server-side** for Auth calls) |
| `service_role` / secret key | `SUPABASE_SERVICE_KEY` |

Add `BI_DISPATCH_SECRET` (`openssl rand -hex 32`) and `ALLOWED_ORIGINS` too —
see `.env.example`. Redeploy.

**The `service_role` key bypasses every rule in the database.** Netlify env
vars only — never the repository, a page, a chat. The browser never receives
any Supabase key, not even the anon key.

## 5. Check it works

1. `/bi` signed out shows the product page with *Create a free account*.
2. Sign up → the confirmation e-mail arrives → its link opens
   `/account/confirm` and lands on `/bi`.
3. Type an idea: the line under the button turns to *Saved to your MWINDA
   account*; Table Editor → `projects` shows the row with your `user_id`.
4. Sign in as a second account and open the first account's project link:
   it must say the project cannot be opened.

---

## Security model

The important decisions, and why:

**The browser holds no Supabase credential.** Every read and write goes
through a Netlify function (`project.mjs`, `lead.mjs`) that holds the
`service_role` key server-side. There is no anon key in the page to leak.

**RLS is on, with no policies.** `service_role` bypasses RLS; `anon` and
`authenticated` therefore get nothing. If a key ever leaked, or someone
pointed a Supabase client at the project, they would read zero rows. Deny by
default.

**Projects belong to an account.** `project.mjs` takes the owner from the
session (Supabase validates the cookie's token on every call) and filters
every query by `user_id`. Another account's project answers 404. The
`authenticated` owner policy on `projects` is defence in depth only: table
grants stay revoked, so PostgREST serves nothing even with a user token.
Rows created before accounts existed (token-owned, `user_id` null) are not
reachable through the app any more; this new project starts empty.

**Personal data.** `leads` holds names, emails and messages. The contact form
says so next to the submit button, and the privacy page states the same
retention as the code (18 months for leads, 12 for events). `0002_retention.sql` makes the promise
real: `purge_expired()` deletes leads older than 18 months and events older
than 12, and `erase_lead('someone@example.com')` handles an erasure request
without hand-written SQL. `0004` schedules the purge weekly with `pg_cron`, so
the promise is now kept automatically rather than depending on someone
remembering.

**`events` holds no personal data** — an event name, an optional project id,
and a small JSON blob. No IP addresses, no cross-site tracking.

**`reference_indicators` holds public statistics**, not user data — World Bank
and UNDP figures per country. It is still service_role-only, because the
browser has no Supabase credential and adding one for "harmless" data would
undo that. Refreshed by `scripts/fetch-reference-data.mjs`; see
`docs/reference-data.md`.

---

## What is deliberately NOT in Supabase

**Chat conversations.** The OS page states publicly: *"Conversations are not
stored by this site."* Storing them would make that statement false. If you
ever want them stored, the sentence has to change first, and visitors should
be told before the change, not after.

**Monday briefs and decision records.** These stay as markdown in the
repository. That is not an oversight — it is the MWINDA OS memory model in
`CLAUDE.md`: decisions are versioned, reviewable in a pull request, and
survive any database. Moving them into Supabase would break the Monday routine
(which opens a PR) and lose the audit trail.

---

## Cost

The Supabase free tier covers this comfortably: these tables are small (a full
dossier is 40–80 KB of JSON) and traffic is low. The limit to watch on the free
tier is **project pausing after 7 days of inactivity** — if the site goes quiet
for a week, the database sleeps and the first request afterwards fails. The
site degrades to local storage rather than breaking, but plan for the paid tier
once you have real users.

## Operations

- **Kill switch:** remove `SUPABASE_URL` from Netlify. Everything falls back to
  browser storage within a minute.
- **KPIs:** the `kpi_overview` view answers "is this being used?" — projects
  created, completion rate, dossiers exported, leads. Query it in the SQL
  editor, or via the founder-gated `stats` action on `/.netlify/functions/project`.
- **Backups:** Supabase takes daily backups on paid plans. On free, export
  periodically from the dashboard.
