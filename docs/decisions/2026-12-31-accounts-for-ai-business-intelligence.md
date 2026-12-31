# 2026-12-31 — Accounts, for AI Business Intelligence only

## Objective

Founders asked for a personal space: sign up, find their dossiers on any
device, keep them private. The founder also set a rule: **the website itself
stays open to everyone — accounts exist only for AI Business Intelligence.**

## Decisions

1. **Supabase Auth, driven from Netlify Functions** (`_auth.mjs`, `auth.mjs`).
   The browser never holds a Supabase key or a readable token: sessions live
   in `__Host-` HttpOnly cookies set by our functions. Chosen over a
   browser-side Supabase client because it keeps the existing rule "no
   credential in the browser" and lets every endpoint share one session
   check.
2. **A dedicated Supabase project for MWINDA.** The founder chose it over
   reusing the project of another product: one project means one user list
   and one blast radius. *Pending:* the free plan's two-project limit blocked
   creation; the founder must pause a project or upgrade.
3. **Sign-in is required to generate** (founder's choice). Every generation
   costs money; tying it to a verified account makes the daily quota
   (`BI_DAILY_STAGES`, default 60 stages/day) enforceable per person.
4. **Ownership comes from the session.** Projects carry `user_id`; jobs carry
   `owner`. The token-based "access link" is retired: a `#p=<id>` link opens a
   project only for its owner.
5. **No sign-in anywhere else.** The header, menu and footer have no account
   link; `/account/*` pages are labelled "MWINDA AI Business Intelligence".
6. **The background worker accepts only signed hand-offs** (HMAC, 120 s,
   single use). Before this, anyone who found its URL could spend the API key.

## Trade-offs accepted

- Passwords are hashed by Supabase Auth (bcrypt), not Argon2id; there is no
  supported way to change Supabase's algorithm. Acceptable at ASVS L2.
- No MFA for end users yet (Supabase TOTP is the next step).
- Rate limits are per warm function instance; the per-account daily quota is
  the shared ceiling.

## Verification

`scripts/bi-harness/security.mjs` (24 checks: enumeration, lockouts,
sessions, IDOR, mass assignment, signed worker, quota, reset links) and the
browser suite (18 scenarios incl. 7 devices) signing in through the real
login page. See `docs/security/SECURITY_REPORT.md`.
