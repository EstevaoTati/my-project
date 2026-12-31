# Incident response

Owner: the founder (single responder today). Escalation: Netlify support,
Supabase support, Anthropic support, then legal counsel when personal data
is involved. Keep a dated log of every action in `docs/decisions/` once the
incident is closed. Never paste a secret into the log, a ticket or a chat.

## Severity

| Level | Examples | Act within |
|---|---|---|
| SEV1 | Secret exposed (`SUPABASE_SERVICE_KEY`, `ANTHROPIC_API_KEY`); evidence that one account read another's dossier; site defaced | Immediately |
| SEV2 | Spend spike; credential-stuffing wave; worker invoked without a valid signature at volume | Same day |
| SEV3 | Single suspicious account; bot leads; dependency advisory affecting deployed code | Within a week |

## First 15 minutes — contain

1. **Stop the spend or the leak, then diagnose.** Netlify → Environment
   variables:
   - `BI_ENABLED=false` stops AI Business Intelligence generation.
   - `CHAT_ENABLED=false` stops the chat.
   - Removing `SUPABASE_URL` takes accounts and storage offline (the site stays up).
   Changes apply on the next function invocation after a redeploy (Deploys →
   Trigger deploy → Clear cache and deploy).
2. **Roll back a bad deploy:** Netlify → Deploys → pick the last good deploy →
   *Publish deploy*. Then revert the commit on `main`.

## Credential exposure (SEV1)

Removing a value from the code does **not** revoke it. Rotate in this order
so the site is never left with a dead key:

| Secret | Rotate at | Then |
|---|---|---|
| `ANTHROPIC_API_KEY` | console.anthropic.com → new key | Update Netlify, redeploy, delete the old key |
| `SUPABASE_SERVICE_KEY` / `SUPABASE_ANON_KEY` | Supabase → Project settings → API → roll keys | Update Netlify, redeploy |
| `BI_DISPATCH_SECRET` | `openssl rand -hex 32` | Update Netlify, redeploy (in-flight jobs fail once and are retried by users) |
| `FOUNDER_KEY` | `openssl rand -hex 16` | Update Netlify, redeploy |
| Supabase JWT secret (suspected forged sessions) | Supabase → JWT settings → rotate | Every user is signed out; expected |

If a secret reached the git history, rotation is the fix; history rewriting
is optional and does not help once the repository has been cloned or cached.

## Account compromise

- One user: Supabase → Authentication → Users → the user → *Sign out all
  sessions*; ask them to reset their password through `/account/forgot`.
- Many users (suspected credential stuffing): confirm in logs
  (`auth.login_failed`, `auth.login_locked`), lower the login rate limit, consider
  enabling Supabase CAPTCHA, and notify affected users.

## Unauthorised data access

1. Preserve evidence: export function logs for the window (they are not
   retained long by default).
2. Identify affected rows from logs (`project.load_denied`,
   `project.save_denied` show attempts; successes show `project.loaded` with the
   user id).
3. If personal data of EU/UK residents was exposed, a supervisory-authority
   notification may be due within 72 hours. If other jurisdictions apply,
   take legal advice. Notify affected users in plain language.

## Where to look

- Netlify → Logs → Functions: JSON lines from `audit()`. Useful events:
  `auth.*`, `project.*`, `bi.worker_unsigned`, `bi.worker_stale`,
  `bi.worker_replay`, `bi.dispatched`, `bi.daily_quota_reached`,
  `bi.token_budget_exhausted`, `chat.completed` (token counts), `*.rate_limited`.
- Supabase → Logs (Auth, API, Postgres).
- Anthropic console → Usage.

## After the incident

Write a short post-incident note in `docs/decisions/`: timeline, root cause,
what was changed, what test now covers it. Add that test to
`scripts/bi-harness/security.mjs` before closing.
