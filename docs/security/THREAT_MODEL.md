# Threat model — MWINDA DIGITAL site and AI Business Intelligence

Version 2026-12-31. Review quarterly and whenever a new endpoint, data store
or third-party service is added (see `SECURITY_MAINTENANCE.md`).

## 1. System in one paragraph

A static site (HTML/CSS/JS, no build) on Netlify's CDN, plus Netlify
Functions (Node) that are the only code allowed to hold secrets. The functions
call three services: **Anthropic** (model inference), **Supabase** (Auth for
AI Business Intelligence accounts, Postgres for projects, leads and events)
and **Netlify Blobs** (generation job records). Accounts exist **only** for AI
Business Intelligence; the rest of the site needs no login.

## 2. Assets, ranked by business impact

| # | Asset | Where it lives | Impact if lost |
|---|---|---|---|
| A1 | Users' business dossiers (ideas, plans, financials) | Supabase `projects` | Confidential plans exposed; trust in the product ends |
| A2 | Account credentials and sessions | Supabase Auth; `__Host-` cookies | Account takeover → A1 |
| A3 | Ability to spend the Anthropic key | Netlify env var | Direct financial loss |
| A4 | `service_role` key | Netlify env var | Total database compromise (bypasses RLS) |
| A5 | Contact leads (name, e-mail, message) | Supabase `leads` | Personal-data breach, notification duty |
| A6 | `FOUNDER_KEY`, briefs, private OS console | env var; bundled function files | Strategy disclosure; founder impersonation |
| A7 | Site integrity (what pages and the chat say) | Git repo → Netlify | Brand damage, phishing from our domain |

## 3. Trust boundaries and data flows

```
 Browser ──HTTPS──▶ Netlify CDN (static files, CSP, headers)
    │
    └─HTTPS, same-origin, cookies──▶ Netlify Functions ──▶ Supabase Auth / PostgREST (service_role)
                                          │            ──▶ Anthropic API
                                          │            ──▶ Netlify Blobs (job records)
                                          └─signed hand-off─▶ bi-run-background (worker)
```

- **TB1 Browser → functions.** Everything from the browser is untrusted: body,
  headers, cookies' presence, the project content, the `prior` stage data.
- **TB2 Functions → Supabase.** Functions hold `service_role`, so they — not
  RLS — enforce ownership. Every projects query is filtered by the session's
  user id (`own(userId, id)` in `project.mjs`).
- **TB3 Dispatcher → background worker.** The worker URL is publicly
  routable; only an HMAC-signed, fresh, single-use hand-off is accepted.
- **TB4 Functions → model.** Model output is untrusted: it is schema-normalised
  (`normalize` in `_bi_stages.mjs`), rendered with `textContent` only, and never
  executed, queried or used to make an authorisation decision.
- **TB5 Repo → production.** Every push to `main` deploys. The repository is
  public, so nothing secret may ever be committed.

## 4. Threats (STRIDE) and the control that answers each

| ID | Threat | Target | Control | Status |
|---|---|---|---|---|
| T1 | Credential stuffing / brute force on login | A2 | Per-email lockout 5/15 min, per-IP 15, generic error | Implemented, tested |
| T2 | Account enumeration via signup, login, reset | A2 | Identical answers whether the address exists or not | Implemented, tested |
| T3 | Session theft via XSS | A2 | HttpOnly `__Host-` cookies; CSP with no inline script except hashed; all rendering via `textContent` | Implemented |
| T4 | CSRF on state-changing calls | A1, A2 | SameSite=Lax, same-origin `Origin` + `Sec-Fetch-Site` check, JSON-only bodies (415 otherwise) | Implemented, tested |
| T5 | IDOR: user B reads/edits user A's project or job | A1 | Owner filter on every query; job records carry `owner`; 404 (not 403) for others | Implemented, tested |
| T6 | Mass assignment (`user_id`, `token_hash` in the body) | A1 | `toRow` allowlist; owner taken from the session only | Implemented, tested |
| T7 | Refresh-token replay after theft | A2 | Rotation on refresh; reuse revokes the whole session family | Implemented, tested (fake GoTrue) |
| T8 | Direct calls to the background worker to spend the key | A3 | HMAC signature, 120 s freshness, job must be `queued` with the same owner | Implemented, tested |
| T9 | Cost abuse by a legitimate account | A3 | Daily per-account quota (`bi_take_credit`), per-user and per-IP rates, hourly token budget, kill switches | Implemented, tested |
| T10 | Prompt injection through the idea / answers / prior stages | A3, A7 | Fenced data, stripped delimiters, stage allowlist, schema-only output, no tools, no side effects | Implemented |
| T11 | Leaked `service_role` key | A4 | Server-side only; secret scan in CI; RLS on every table with no anon policies | Implemented; scan runs in CI |
| T12 | Open redirect after login (`?next=`) | A2 | `safeNext()` accepts only `/bi` and `/account` paths | Implemented |
| T13 | Clickjacking of login or the app | A2 | `frame-ancestors 'none'` + `X-Frame-Options: DENY` on `/account*` and `/bi*` | Implemented |
| T14 | Token in URL leaks via Referer | A2 | `Referrer-Policy: no-referrer` on account pages; token stripped from the URL on arrival | Implemented |
| T15 | Lead/PII harvesting or spam | A5 | Honeypot, minimum time-to-submit, founder-gated listing with lockout, retention purge | Implemented |
| T16 | Supply-chain script injection | A7 | No third-party script origin at all in `script-src`; dependency audit in CI | Implemented |
| T17 | Shared computer: next user sees previous user's dossier | A1 | Browser copy tagged with owner id and discarded for any other account; sign-out clears it | Implemented, tested |
| T18 | Denial of service on functions | availability | Per-instance limits, global buckets, Netlify edge; **no WAF** | Partial — see risks |
| T19 | Malicious commit or compromised GitHub account | A7 | Branch protection + required checks (to configure), signed review | External configuration |

## 5. What is deliberately out of scope

- Physical and endpoint security of the founder's devices.
- Netlify, Supabase and Anthropic platform security (shared-responsibility model).
- Volumetric DDoS beyond what Netlify's edge absorbs.

## 6. Assumptions that, if false, change this model

1. Netlify env vars are readable only by people with Netlify team access.
2. Supabase Auth enforces e-mail confirmation (setting must be ON).
3. The Anthropic console has a monthly spend cap set.
4. Only the founder can push to `main`.
