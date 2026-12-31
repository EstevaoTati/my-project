# Security architecture

How the controls fit together. The threat model (`THREAT_MODEL.md`) says why
each exists; `SECURITY_CHECKLIST.md` maps them to OWASP ASVS 5.0.

## Principles applied

- **The browser holds no secret.** No API key, no Supabase key of any kind,
  no session token readable by script. Every privileged call goes through a
  Netlify Function.
- **Ownership comes from the session, never from the request.** A project id
  in a request is only a lookup key; the owner is the user id that Supabase
  Auth returns for the session cookie.
- **Deny by default.** RLS on every table with no policy for `anon`; default
  privileges revoked; functions `revoke execute … from public`.
- **Fail closed.** Unconfigured auth → 501; quota service unreachable → 503,
  never "allow"; an unverifiable session → signed out.
- **One implementation per primitive** (`_security.mjs`, `_auth.mjs`), reused
  by every endpoint, because re-implementations are where protections were
  lost before.

## Components

| Layer | File(s) | Security role |
|---|---|---|
| Edge / headers | `netlify.toml`, `_headers`, `_redirects` | CSP (generated), HSTS, framing, internal paths forced 404 |
| CSP generator | `scripts/update-csp.mjs` | Hashes every inline script; `--check` fails on drift |
| Shared primitives | `netlify/functions/_security.mjs` | Constant-time compare, rate limits, lockout, origin check, bounded JSON, audit log |
| Accounts | `netlify/functions/_auth.mjs`, `auth.mjs` | Supabase Auth over REST; cookies; validation; lockouts |
| Projects | `netlify/functions/project.mjs`, `_db.mjs` | Per-account CRUD with owner filter; mass-assignment allowlist |
| Generation | `bi.mjs`, `bi-run-background.mjs`, `bi-status.mjs`, `_jobs.mjs` | Quota, signed dispatch, owner-bound jobs |
| Database | `supabase/migrations/*.sql` | RLS, grants, quota function, retention |
| Browser | `account.js`, `bi.js`, `site.js` | `textContent` rendering, safe redirects, owner-tagged local copy |

## Authentication

- **Provider:** Supabase Auth (GoTrue), called only from functions. The anon
  key is used server-side for auth endpoints; the browser never sees it.
- **Registration:** e-mail + password, terms acceptance required, e-mail
  verification required before the first sign-in. Answers are identical
  whether the address is new or already registered (no enumeration).
- **Passwords:** 12+ characters, at most 72 bytes (bcrypt limit), rejected if
  common or containing the e-mail's local part. Hashing is done by Supabase
  Auth (bcrypt); MWINDA never sees or stores a hash. *Argon2id, as the master
  prompt prefers, is not available in Supabase Auth — see the report.*
- **Sessions:** access token in `__Host-mw_session` (1 h), refresh token in
  `__Host-mw_refresh` (7 days). Both `HttpOnly; Secure; SameSite=Lax; Path=/`,
  no `Domain`. Refresh rotates; reuse of a rotated refresh token revokes the
  family. Validation is server-side against `/auth/v1/user`, cached 30 s per
  instance by token hash.
- **Sensitive actions** (password change, account deletion) require the
  current password again. A password change or reset signs out every other
  session.
- **Sign-out:** this device, or all devices (`logout_all`).
- **Lockouts:** 5 failed logins per address per 15 min; 15 per IP.
- **Rate limits:** signup 5/h per IP and 300/h overall; login 20 / 15 min per
  IP; recovery 5/h per IP and 3/h per address; `me` 120/min per IP.

## Authorisation

- Single role (account holder) plus the founder key for operator views.
  There is no user-editable role field, so self-promotion is impossible.
- Every `projects` query is `id=eq.<id>&user_id=eq.<session user>`. A miss
  answers **404**, so ids cannot be probed for existence.
- Generation jobs store `owner`; `bi-status` answers 404 to anyone else and
  acknowledges (deletes) a job only after the ownership check.
- Database: RLS enabled everywhere. An `authenticated` owner policy exists on
  `projects` for defence in depth, but table grants stay revoked, so even a
  leaked anon key plus a user JWT reads nothing through PostgREST.

## CSRF and cross-origin

Cookies make CSRF possible, so three independent checks apply to every POST:
`SameSite=Lax` cookies; `Origin` must be in the allowlist (built from
`ALLOWED_ORIGINS`, never from `Host`) and `Sec-Fetch-Site` must not be
`cross-site`; bodies must be `application/json` (a cross-site HTML form cannot
send that without a preflight, which is refused). No CORS headers are
emitted, so cross-origin reads are blocked by the browser.

## Generation pipeline

1. `bi.mjs`: session required → rate limits → daily quota (atomic Postgres
   function) → job record `{status:"queued", owner}` → signed dispatch.
2. `bi-run-background.mjs`: verifies `x-mwinda-signature` (HMAC-SHA256,
   constant-time), timestamp ≤ 120 s, record is `queued` with the same owner;
   otherwise logs and exits without calling the model.
3. Model output is normalised to a fixed schema; a truncated answer is retried
   once, then reported as an error — never stored half-formed.
4. `bi-status.mjs`: owner-checked polling; ack deletes the record.

## Browser-side

- No inline event handlers; inline scripts only where hashed in the CSP;
  `script-src` has **no third-party origin**.
- All dynamic text goes through `textContent`; `data-i18n-html` is used only
  for strings from the static dictionary, never for user or model data.
- `?next=` after sign-in accepts only `/bi…` or `/account…` paths.
- Verification and reset tokens are removed from the address bar on arrival;
  account pages send no referrer.
- The open project is cached in `localStorage` tagged with the owner's id; a
  different account discards it; sign-out and deletion clear all `mwinda.bi*`
  keys.

## Logging

`audit(event, fields)` writes structured JSON lines to the function log. The
actor is a keyed HMAC of the IP (`pseudonym()` in `_security.mjs`), and an
address appears only as its keyed HMAC (`emailKey`): a plain hash of an IPv4
address or a known e-mail can be reversed by hashing candidates, an HMAC
cannot without the server key. User ids appear; addresses, passwords, tokens
and cookies never do. Retention and alerting depend on a
log drain that is not configured yet (see the report).
