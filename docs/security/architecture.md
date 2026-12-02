# 242Konnect — backend security architecture

**Date:** 2026-12-02 · **Companion documents:** `assessment.md` (findings and
evidence, rounds 1–2), `risk-register.md`, `incident-response.md`,
`deployment-checklist.md`, `policies.md`.

This maps an "advanced backend security" brief (15 algorithms, 10 layers,
OWASP / NIST / ISO references) onto what 242Konnect actually is. It does not
claim compliance with any standard, and it does not claim the platform cannot
be broken into. Each control below is marked:

- **Implemented** — in the code or the database, with a test that fails without it
- **Partial** — part of the control exists; the gap is named
- **Platform** — provided by Supabase or Netlify, configured, not re-implemented
- **Not applicable** — the component does not exist in this product
- **Blocked** — needs a decision, a credential or a component that is not available

## 1. What the backend is

| Component | Where | Notes |
|---|---|---|
| PostgreSQL 17 + PostgREST | Supabase project `abdmdtftnuyjzkdkcwiq` (shared with Mwinda Digital, R-08) | The API *is* the database: every request lands on a table under row-level security or on a function. There is no custom API server in production. |
| Auth (GoTrue) | Supabase | e-mail code at sign-up, password (bcrypt, server-side), refresh tokens |
| Edge Functions (Deno) | `supabase/functions/` | `pin` (second factor), `payment` (MTN / Airtel collection, the only path that marks a request paid), `search-providers` (Dify assistant, shared key) |
| Web app | Netlify, static build `242konnect-web/` | React Native Web; session token in localStorage (R-03) |
| FastAPI service | `242konnect-api/` | **Not deployed.** Tested in CI; not in the production path |
| Administrator agent | `.claude/agents/konnect-admin.md` | Acts only through `admin_*` functions; no platform account |

"Middleware" in this architecture therefore means: PostgREST's role
switching, row-level security policies, triggers and `SECURITY DEFINER`
functions in the database, and the checks at the top of each Edge Function.
No layer was added in front of PostgREST: it would be a second, weaker copy
of rules the database already enforces, and a new component to secure.

## 2. Attack surface and trust boundaries

| Entry point | Who can reach it | Boundary enforced by |
|---|---|---|
| `/rest/v1/<table>` | anyone with the publishable key; most tables need a signed-in user | Grants (anon has none on any table), RLS deny-by-default, column-level grants, CHECK constraints, triggers |
| `/rest/v1/rpc/<function>` | signed-in users: 7 functions (`contact_provider`, `request_action`, `claim_request`, `dismiss_request`, `mark_read`, `my_conversations`, `can_claim`) | Each derives the caller from `auth.uid()`, checks party/eligibility, locks rows it changes |
| `/auth/v1/*` | anyone | Supabase Auth: rate limits, e-mail verification; dashboard settings still open (R-17) |
| `/functions/v1/pin` | signed-in users | Token validated against Auth (revocation-aware), body ≤ 2 KB, attempts reserved atomically, lockout escalation, step-up for reset |
| `/functions/v1/payment` | signed-in users; operator callbacks | Amount copied from the request, never the client; one live collection per request; confirmation only from the operator's status |
| `/functions/v1/search-providers` | Dify, shared key | Constant-time key check, key ≥ 32 chars, public fields of approved listings only |
| Netlify site | anyone | Static files; strict CSP and security headers |
| Supabase dashboard, GitHub, Netlify accounts | the founder | MFA — not yet confirmed (R-17) |
| Administrator agent | the founder's Claude session | Function allowlist by instruction, database guardrails, journal (R-14, R-15) |

## 3. Threat model (STRIDE), as of 2026-12-02

| | Threat | Main controls | Residual |
|---|---|---|---|
| **S**poofing | Stolen password, stolen session token | Server-side password; PIN second factor with atomic lockout (F-17); session revoked at sign-out; no password trace on the device (F-21) | Token in localStorage (R-03) behind strict CSP; MFA/CAPTCHA settings open (R-17) |
| **T**ampering | Client changes amount, status, ownership, verification | Column grants; triggers stamp server-owned fields; status moved only by functions; only `payment` marks paid | — |
| **R**epudiation | "I never did that" | Append-only `security_events`, `admin_actions`, `consent_records` (IP, user agent) | Reads are not logged |
| **I**nformation disclosure | Other users' profiles, addresses, messages, pending listings | RLS per row; address hidden until acceptance; contact details masked in messages and listings (F-19) | Directory is readable by every signed-in user by design |
| **D**enial of service | Floods of requests, messages, PIN guesses | Per-account quotas serialized under concurrency (F-22); body limits; detection pauses contact (this document, §5) | No gateway-level IP rate limit of our own; Supabase's applies |
| **E**levation of privilege | Self-approval, admin functions, SSRF from the database | Admin functions closed to API roles; listing status not grantable; `http` extension closed (F-20) | Agent connector has full rights (R-14) |

## 4. Layers

```mermaid
flowchart TB
  U[Browser / app] -->|HTTPS, strict CSP| N[Netlify static site]
  U -->|JWT + publishable key| G[Supabase gateway]
  G --> A[Auth: password, e-mail code, refresh tokens]
  G --> F[Edge Functions: pin, payment, search-providers]
  G --> R[PostgREST: role switch anon / authenticated]
  R --> P[RLS policies, column grants]
  P --> T[Triggers: stamping, quotas, masking, review guard, suspension / pause guard]
  T --> D[(Tables)]
  F --> S[SECURITY DEFINER functions]
  R --> S
  S --> D
  D --> L[(security_events, admin_actions)]
  L --> X[security_detect every 15 min]
  X --> I[(security_incidents, account_restrictions)]
  I --> O[admin_security_overview → agent report → founder]
```

| Layer | What holds it | Status |
|---|---|---|
| 01 Network and infrastructure | Supabase and Netlify managed; TLS; HSTS preload | Platform |
| 02 API gateway and request filtering | Supabase gateway; body limits in functions; CHECK constraints on every field | Platform + Implemented |
| 03 Authentication and session | Supabase Auth; PIN function; revocation at sign-out | Implemented, R-17 open |
| 04 Risk assessment and abuse prevention | Quotas (atomic), detection engine | Implemented (this round) |
| 05 Authorization and ownership | RLS deny-by-default, function-level checks | Implemented |
| 06 Business logic | Request state machine in `request_action`, `claim_request` row lock, idempotency keys, one live payment collection, one open contact | Implemented |
| 07 Database and storage | Least-privilege grants, append-only logs, no storage buckets | Implemented; identity documents inline (R-12) |
| 08 Encryption and secrets | TLS; secrets as function secrets; gitleaks in CI; publishable key only in the bundle | Platform + Implemented; field-level encryption not done (§6) |
| 09 Monitoring and incident response | Security log, detection, incidents, overview, procedures | Implemented; no outbound alert channel (Blocked) |
| 10 Backup and resilience | Supabase daily backups (plan-dependent) | Platform; restore not rehearsed (§7) |

## 5. Detection engine (implemented 2026-12-02)

Migration `supabase/migrations/20261202000000_security_detection.sql`;
tests `supabase/tests/security_detection_tests.sql` (24 checks).

### 5.1 Risk scoring — `security_risk_assessment(window = 24 h)`

- **Objective:** turn the security log into a per-account risk level that a
  person, or a bounded automatic response, can act on.
- **Threat addressed:** credential guessing with a stolen session, attempts to
  move contact off the platform, listing churn, payment manipulation,
  message/request flooding.
- **Inputs:** `security_events` in the window (kinds below), counts of the
  account's messages and requests in the window and over the previous seven
  days; settings `risk_weights`, `risk_volume_floor`, `risk_thresholds`.
- **Logic:**
  ```
  for each account with any signal in the window:
    points = 4 × PIN failures + 15 × PIN locks + 6 × contact details masked
           + 5 × listings sent back to review + 50 × payment anomalies
           + volume_points(messages) + volume_points(requests)
    volume_points(x) = 0 if x < floor
                       else min(40, max(0, robust_z(x) − 3) × 8)
    robust_z(x) = 0.6745 × (x − median) / max(MAD, 1)   -- baseline: previous 7 days
    score = min(100, round(points));  level by thresholds 25 / 50 / 70 / 90
  ```
- **Outputs:** `(user_id, score 0–100, level, signals)`; accounts at 0 omitted.
- **Complexity:** one pass over the window's events (indexed by time) and
  over the window's and previous week's messages and requests: O(E + M + R).
  Measured on the replica: 50,000 events, 2,000 accounts — 0.2 s per run.
- **Failure conditions:** missing settings fall back to the defaults above;
  an empty baseline gives median 0 and MAD floored at 1.
- **Known limitations:** weights are expert-set, not learned — 16 accounts
  are not enough data to calibrate anything statistically, and no machine
  learning model was introduced for that reason. The robust z-score only
  becomes meaningful with a few hundred active accounts. Rate-limit refusals
  are not in the log (rolled back with the refused insert).

### 5.2 Response — `security_detect()`, every 15 minutes (pg_cron)

| Level | Response | Reversible |
|---|---|---|
| low, moderate | none (visible in the overview's top scores) | — |
| elevated | incident opened (or raised) | founder closes it |
| high | + **contact paused** 60 min: no new request, contact or message | expires; founder can lift it at once |
| critical | + suspension **proposed** to the founder (`admin_actions`, not applied) | founder confirms or dismisses |
| config drift | critical platform incident | founder investigates |

Safeguards: only an account's own authenticated actions (or the payment
operator) generate its events, so nobody can push someone else over a
threshold; a pause never touches sign-in, the PIN or the account itself;
at most 3 pauses per account per day and 10 per run — beyond the run cap
nothing more is paused and a critical `system.restriction_cap` incident is
opened, so a mass false positive or an attack on the engine cannot lock
users out wholesale; `detection_enabled` switches it off. The pause is
enforced by the database (`account_active_guard`), not by the app.

Tests: thresholds and levels (5 accounts), no duplicate incidents or pauses
on re-run, severity raised in place, pause blocks requests and messages and
nothing else, other accounts unaffected, expiry, founder lift and its
journal entry, run cap, disable switch, no user access to any of it.

### 5.3 Configuration drift — `security_fingerprint()`, `security_drift()`

- **Objective:** know when a function, policy, trigger or grant in production
  stops matching the last reviewed migration — the class of problem behind
  F-02, and a real risk when SQL is pasted in the editor by hand.
- **Logic:** a normalized hash (line endings and comments ignored, ACLs
  included) of every function, policy, trigger and table/column grant in
  `public`; captured into `security_baseline` at the end of each migration;
  `security_drift()` returns what was added, removed or modified since.
- **Discipline:** every migration ends with
  `select public.security_baseline_capture();`. One that does not shows its
  own changes as drift — deliberately loud.
- **Limitation:** covers the `public` schema, not Auth settings, Edge
  Function code (compare `get_edge_function` with the repository, as done in
  round 2) or Netlify headers (checked by `verify-csp.js` before release).

### 5.4 Overview — `admin_security_overview()`

Read by the administrator agent on every run and reported to the founder:
events of the last 24 h by kind, last 7 days by severity, open incidents,
active pauses, top 10 risk scores, drift, detection's last run, and an
explicit list of what it **does not** measure (gateway requests and
rejections, quota refusals, reads). No figure in it is estimated. There is
deliberately no web dashboard: it would be a new authenticated surface to
protect, for one reader.

## 6. The fifteen algorithms of the brief, against this product

| # | Algorithm | Status | Where / why |
|---|---|---|---|
| 01 | Request validation | Implemented | CHECK constraints on every user-written column, parameterized queries throughout (PostgREST, `format('%I')` in dynamic SQL), body limits and strict parsing in the PIN and payment functions; React escapes all output; no HTML rendered from user data |
| 02 | Adaptive risk scoring | Implemented | §5.1 |
| 03 | Adaptive rate limiting | Implemented / Platform | Per-account sliding-window quotas in the database, serialized under concurrency (F-22); PIN lockout with escalation (F-17); Supabase Auth limits for sign-in, sign-up and recovery (configure: R-17). Token bucket / leaky bucket at the gateway: Platform, not ours to run |
| 04 | Authentication | Platform + Implemented | Supabase Auth (bcrypt, refresh tokens); e-mail verification; PIN as server-side second factor with step-up reset. Passkeys/WebAuthn, OAuth: **not implemented** — product decision; Supabase MFA (TOTP) is the cheapest next step. Argon2id: passwords are hashed by Supabase (bcrypt); the PIN uses PBKDF2-SHA256, server-side only, where the 10⁶ key space and the lockout matter more than the KDF |
| 05 | Zero-trust authorization | Implemented | RLS deny-by-default on every table, object- and function-level checks in every RPC, no permission read from the client, admin functions closed to API roles. No RBAC table: two user roles (particulier, prestataire) and one admin outside the platform do not need one |
| 06 | Behavioral anomaly detection | Partial | Robust z-score on message and request volume (§5.1). Moving averages, EWMA, Isolation Forest: **not introduced** — insufficient data; revisit past a few hundred active accounts |
| 07 | Database defense | Implemented | RLS, column grants, append-only logs, mass-assignment blocked by grants and triggers, tests on a replica before every migration, drift detection (§5.3). Query limits: PostgREST default; bulk export: none offered |
| 08 | Cryptographic protection | Platform / Partial | TLS (Supabase, Netlify), HSTS; PBKDF2 for the PIN, constant-time comparisons, CSPRNG salts. Field-level encryption (AES-GCM, envelope keys) of addresses and identity documents: **not done** — needs a key-management decision; the first step is moving documents to a private Storage bucket (R-12) |
| 09 | Session and replay | Implemented / Platform | Short-lived JWTs and refresh tokens (Supabase), revocation at sign-out, idempotency keys on requests and payment collections, step-up for PIN reset. Cookies/CSRF: not applicable (bearer tokens, no cookies) |
| 10 | File uploads | Partial | Only images as data URIs, format and size enforced by CHECK constraints, rendered as images only. Identity documents inline in profile JSON (R-12): no malware scan, no quarantine — **Blocked** on the Storage-bucket decision |
| 11 | API abuse and business logic | Implemented | State machine, row locks, unique indexes (one live collection, one open contact), quotas, contact details masked; SSRF closed (F-20) |
| 12 | Exfiltration detection | Partial | Data minimization by RLS (each user sees their rows; the directory is public to signed-in users by design); masking events scored. Read volumes are not observable in the database (Blocked: log drain, R-04) |
| 13 | Secrets protection | Implemented / Platform | Function secrets server-side; gitleaks on every push; publishable key only in the bundle; no secret in logs. Rotation: manual, documented in `incident-response.md` |
| 14 | Automated response | Implemented | §5.2: proportional, reversible, capped, logged; destructive actions only proposed |
| 15 | AI / agent security | Implemented / Partial | Admin agent: function allowlist, queue content treated as data, hard criteria and authority in the database, daily caps, append-only journal, never an account on the platform. Full-rights connector (R-14) and prompt injection from user text (R-15) remain |

## 7. Operations

- **Reading:** `/konnect-admin` — the report's "Sécurité" section.
- **Answering:** « classe l'incident 7 » → `admin_incident_update(7, 'resolved', note)`;
  « lève la pause 3 » → `admin_lift_restriction(3, note)`; proposals as before.
- **Tuning:** `admin_settings` keys `risk_thresholds`, `risk_weights`,
  `risk_volume_floor`, `restriction_minutes`, `max_restrictions_per_run`,
  `max_restrictions_per_user_day`. Change one at a time and watch the
  overview's top scores for a week.
- **Turning it off:**
  `update public.admin_settings set value = 'false' where key = 'detection_enabled';`
  and, if needed, `select cron.unschedule('konnect-security-detect');`
  Active pauses still expire on their own; lift them early with
  `admin_lift_restriction`.
- **Incident handling:** `incident-response.md`. Evidence is append-only;
  never delete from `security_events`, `admin_actions` or `security_incidents`.
- **Backups:** confirm the plan's backup retention in Supabase and rehearse
  one restore into a branch before payments open.

## 8. Remaining risks and blockers

| | What | Needs |
|---|---|---|
| R-17 | Auth dashboard settings (leaked-password check, CAPTCHA, rate limits), MFA on the founder's accounts | Founder, ~20 minutes |
| R-08 | Supabase project shared with Mwinda Digital | A separate project for 242Konnect |
| — | Public GitHub repository exposes code and security documents | Founder: make it private |
| R-12 | Identity documents inline, no scan | Private Storage bucket, then scanning |
| R-04 | No gateway-level telemetry in our monitoring | Log drain (paid plan) |
| — | No outbound alert channel: incidents wait for the next agent report | An e-mail or push provider for the founder only |
| R-14 / R-15 | Agent with full-rights connector; prompt injection from user text | A server-side runner with a dedicated role |
| — | No external penetration test | Before payments open |
