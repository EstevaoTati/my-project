# LES ÉLITES — Backend security

Status: implemented and tested on branch `les-elites-standalone` (December 2026).
Scope: the Netlify functions, the Supabase project (Postgres + Storage), the two
AI agents (Claude, Manus), the e-mail relay (Resend) and the static site's
browser-side security headers.

Nothing here claims compliance with a standard. The standards in §2 were used
as checklists; the "Status" column says what was implemented and tested.

Contents: 1 architecture · 2 standards · 3 audit report · 4 threat model ·
5 algorithm specifications · 6 orchestration · 7 dashboard · 8 adaptive layer ·
9 pipeline · 10 adversarial validation · 11 performance · 12 incident response ·
13 deployment and rollback · 14 operations · 15 remaining risks.

---

## 1. Architecture

```
 Browser (static pages, strict CSP: script hashes only)
   │  POST /api/submit  (JSON ≤ 32 KB; mail route ≤ 5.9 MB)
   ▼
 Netlify edge ─ TLS, HSTS, security headers, /docs /scripts /supabase /netlify → 404
   ▼
 submit.mjs ── security pipeline (_security.mjs) ───────────────────────────────┐
   │ L2  method · content type · origin · bounded body · operation allow-list   │
   │ L4  global token bucket → risk score → (challenge 428 | restrict 429)      │
   │     → route token bucket                                                   │
   │ L6  schema validation · business invariants · claim proof                  │
   │ L7  PostgREST (parameterized) · private bucket · signed one-object URLs    │
   │ L10 file inspection → quarantine                                           │
   │ L9  events → structured log + security_events (append-only)               │
   └──────────────────────────────────────────────────────────────────────────────┘
   │ service key (server only)            │ Resend key            │ AGENTS_SECRET
   ▼                                      ▼                       ▼
 Supabase: RLS on, no policy,          House mailbox          ai-agents-background
 anon/authenticated revoked,            (alerts, digest,        (Claude: fenced text,
 security_ops views (Studio only)       manuscripts)            injection flags)
   ▲                                                             │
   │ hourly                                                      ▼
 security-watch.mjs ── anomalies · drift · retention     ai-agents-poll (Manus)
                                                          safeFetch: SSRF-safe egress,
                                                          deliverable type check
```

Trust boundaries: (1) browser → function; (2) function → Supabase/Resend/AI
providers (our secrets); (3) AI provider output → our storage and the house
inbox (untrusted content flowing back in); (4) author file → house computers.

Layers and where each is implemented:

| Layer | Implementation |
|---|---|
| 01 Network / infrastructure | Netlify TLS + HSTS; served paths restricted (`netlify.toml` redirects to 404); egress from functions only through `safeFetch` for untrusted URLs |
| 02 Gateway / request filtering | `handle()` in `submit.mjs`: 405 / 415 / 403 / 413 / 400 before any I/O |
| 03 Authentication / session | No user accounts (see §5 A04). Possession proofs: upload claim (24 random bytes, SHA-256 stored), `AGENTS_SECRET` between functions |
| 04 Risk / abuse | A02 risk score, A03 token buckets, A09 proof-of-work |
| 05 Authorization / ownership | Operation allow-list; object access only with the matching claim; Supabase `anon`/`authenticated` hold no grant |
| 06 Business logic | Conditional state transitions (`pending_upload → received / quarantined`), daily AI budget |
| 07 Database / storage | RLS without policies, revoked default grants, append-only audit table, private buckets with size + MIME limits |
| 08 Crypto / secrets | HMAC-SHA-256 key derivation from one master; no secret in code (gate scan) |
| 09 Monitoring / response | `security_events`, `security-watch`, alerts, Studio views |
| 10 Resilience | Every control degrades to a weaker local form instead of failing open; Supabase PITR/backups (founder's plan); rollback in §13 |

---

## 2. Standards used as checklists

| Standard | Applicable parts | Status |
|---|---|---|
| OWASP Top 10 (2021) | A01 access control, A03 injection, A04 insecure design, A05 misconfiguration, A08 integrity, A09 logging, A10 SSRF | Implemented and tested (§10) |
| OWASP API Top 10 (2023) | API1 BOLA, API4 resource consumption, API5 BFLA, API6 sensitive business flows, API7 SSRF, API8 misconfiguration, API10 unsafe consumption of APIs | Implemented and tested |
| OWASP ASVS 4.0.3 | V5 validation, V7 logging, V8 data protection, V12 files, V13 API, V14 config | Partially: no account features exist, so V2/V3 (auth, sessions) do not apply |
| OWASP MASVS | — | Not applicable (no mobile app) |
| NIST SP 800-207 (Zero Trust) | per-request evaluation, least privilege, no implicit trust in the network or in AI output | Applied to the function tier |
| NIST SSDF (SP 800-218) | PO.3 toolchains, PS.1 protect code, PW.4/PW.8 test, RV.1 vulnerability response | Pipeline §9 |
| NIST SP 800-63B | — | Not applicable (no authenticator is issued) |
| MITRE ATT&CK | T1190 exploit public-facing app, T1566 phishing via attachment, T1110 brute force, T1498/1499 DoS, T1552 unsecured credentials | Mapped in §4 |
| CIS / ISO 27001-27002 | Logging (8.15), monitoring (8.16), secure configuration (8.9), secure development (8.25-8.29) | Controls exist; no ISMS, no audit — **no compliance claim** |

Jurisdiction: the house is in the Republic of Congo and receives authors from
France and the EU. Personal data held: name, e-mail, phone, country, manuscript.
GDPR-relevant controls present: data minimisation in logs (no IP, no body),
retention (§14), AI processing disclosed in the privacy notice with an opt-out.
A legal review of the privacy notice is outside this work.

---

## 3. Audit report (before → after)

Audit of the v10 backend (functions, migrations 0001-0003, agents, storage,
headers, dependencies). Severity = exploitability × business impact.

| # | Finding | Sev. | Fix | Test |
|---|---|---|---|---|
| F1 | **SSRF**: the poller fetched any URL returned by the Manus API (cloud metadata, internal hosts, http) | High | `safeFetch`: https/443 only, public DNS answers only, redirects re-validated, size cap, timeout, optional host allow-list; every host logged | security-test A11 (36 checks), agents-test "hostile agent output" |
| F2 | **Uploads never inspected**: a renamed executable, a macro document or a PDF with JavaScript reached the house inbox and the AI agents | High | `inspectFile`: magic bytes, ZIP directory parsing, macro/active-content refusal, quarantine | security-test A10 (30), attack-test A10 |
| F3 | **Zip bomb** in the docx text extraction (mammoth inflates everything) | High | `inspectZip` before mammoth: ratio, total size, entry count, ZIP64, encryption, paths | security-test A10 |
| F4 | **Filename spoofing**: bidi override (`facture‮fdp.exe`) shown in the house mailbox | High | `clean()` strips bidi/invisible/control characters; attachments renamed `<ref>.<ext>` | attack-test race section |
| F5 | `purge_abandoned_submissions()` (security definer) **callable with the public anon key** via `/rest/v1/rpc` | Medium | 0004 revokes EXECUTE from public/anon/authenticated on every function; posture check prevents regression | db-security-test |
| F6 | **Race** on `manuscript-done`: parallel calls sent duplicate e-mails and started the paid agents twice | Medium | Conditional PATCH `status=eq.pending_upload` with `return=representation`: exactly one winner | attack-test (10 parallel → 1 e-mail, 1 start) |
| F7 | Rate limits counted rows (non-atomic), `manuscript-done` unlimited, mail route per instance only | Medium | Postgres token bucket `le_rate_hit` (row lock), every route limited, global limit | db-security-test (40 parallel → exactly 5), attack-test |
| F8 | IP pseudonym = plain hash when `IP_SALT` unset (IPv4 reversible by enumeration) | Medium | HMAC with a derived key; master `SECURITY_SECRET` | security-test A13 |
| F9 | **Prompt injection**: manuscript text and Manus messages could steer the models or put a phishing link in the house e-mail | Medium | Fenced data, system-prompt clauses, injection flags shown to editors, links stripped, Manus link allow-list | security-test A15, agents-test |
| F10 | Error responses carried the database error code; no request id | Low | Status + request id only; detail in logs | attack-test |
| F11 | Subjects accepted newlines; no content-type check; no API security headers | Low | `clean()` single-line, 415, `SECURITY_HEADERS` | attack-test |
| F12 | CSP allowed `'unsafe-inline'` scripts and one inline `onerror` handler | Low | Hash-based `script-src` generated by `scripts/csp.mjs`; handler moved to `ui.js` | csp-browser-test (19 pages, 0 violations; injected script blocked) |
| F13 | No audit trail, no monitoring, no deploy gate | Low | `security_events`, `security-watch`, `security-gate` as build command, CI | §9, §10 |
| F14 | Retry after a lost response returned 404 (found by the new race test) | Low (UX) | Claim hash kept after receipt, burned only on quarantine | attack-test |

Unchanged and verified sound: PostgREST only (no SQL string building), RLS on
every table with no policy, service key server-side only, signed single-object
upload URLs, private buckets with MIME and size limits, `npm audit` clean
(0 vulnerabilities, 39 components in the SBOM).

---

## 4. Threat model (STRIDE) and attack surface

Attack surface inventory:

| Entry point | Who can reach it | Data | Controls |
|---|---|---|---|
| `POST /api/submit` kind `contact` | anyone | name, e-mail, message | A01-A03, A09, A14 |
| kind `manuscript` | anyone | form + file metadata → signed upload URL | same + server-generated object path |
| PUT signed upload URL (Supabase Storage) | holder of the URL (one object, short-lived) | the file | bucket MIME + 20 MB limit; inspection on `done` |
| kind `manuscript-done` | holder of the claim | state transition | claim proof, exactly-once, inspection, quarantine |
| kind `manuscript-mail` (Supabase down) | anyone | form + file ≤ 4 MB | A01-A03, A09, inspection |
| `/.netlify/functions/ai-agents-background` | holder of `AGENTS_SECRET` | job id | constant-time secret check |
| scheduled `ai-agents-poll`, `security-watch` | Netlify scheduler only | — | not routable |
| Supabase REST with the anon key | anyone who finds the project URL | — | no grant on any table, view or function (tested) |
| Manus / Claude responses | the providers, and any author whose text they read | text, file URLs | A11, A15 |
| Static pages | anyone | — | CSP (hashes), frame-ancestors none, nosniff, HSTS |

STRIDE:

| Threat | Example | Mitigation | ATT&CK |
|---|---|---|---|
| Spoofing | forge another author's `manuscript-done` | 192-bit claim, SHA-256 stored, constant-time compare, `claim_failed` signal | T1190 |
| Spoofing | spoof client IP via `X-Forwarded-For` | Netlify's `x-nf-client-connection-ip` preferred | — |
| Tampering | mass assignment (`status`, `ip_hash`, `file_path`) | schema allow-list; server-generated values | T1190 |
| Tampering | edit or delete audit events | append-only trigger; no client grant | T1070 |
| Repudiation | "I never sent that" | request id + event per decision, 30-day trail | — |
| Information disclosure | SSRF to cloud metadata | `safeFetch` | T1552.005 |
| Information disclosure | database errors, secrets in responses | sanitized errors; tested for every secret | — |
| Information disclosure | IP addresses in logs | HMAC pseudonym only | — |
| Denial of service | flood, oversized body, zip bomb, slow body | global + route buckets, streamed body cap, ZIP directory limits | T1498, T1499 |
| Denial of service (cost) | trigger paid AI runs | daily AI budget (`agents:daily`), exactly-once start | T1496 |
| Elevation of privilege | call security-definer functions with the anon key | EXECUTE revoked, posture check | T1068 |
| Elevation via AI | prompt injection asks the model to e-mail data or follow links | models have no tools/network; output fenced, links stripped, flags | — |
| Malicious content to staff | macro document, PDF JavaScript, RTF OLE exploit | `inspectFile` + quarantine | T1566.001 |

---

## 5. Algorithm specifications

Every function named here lives in `netlify/functions/_security.mjs` unless
another file is given. Tests: `scripts/security-test.mjs` (unit, 170 checks),
`scripts/attack-test.mjs` (integration, 42), `scripts/agents-test.mjs` (45),
`scripts/db-security-test.mjs` (41), `scripts/csp-browser-test.mjs` (6).

### A01 — Request validation
- **Objective / threat:** reject malformed, oversized and unexpected input before it reaches storage, e-mail or a model (injection, header injection, mass assignment, parser abuse).
- **Inputs:** `Request`; per-route schema `{field: {type, max, required, multiline}}`.
- **Logic:** method → `contentTypeOk` → origin (`allowedOrigin`, host or `ALLOWED_ORIGINS`) → `readJson(req, max)` streams the body and aborts past `max` whatever `content-length` claims → kind allow-list → `validate()`: only declared keys are read; text is NFC-normalised, control/bidi/invisible characters removed, single-line fields collapse newlines, length measured in code points (same as Postgres `char_length`); e-mail by a bounded grammar, domain lower-cased; `true` fields must be the boolean `true`. Undeclared keys are dropped and counted (`unexpected_fields`, weak signal). Output encoding: JSON responses; HTML e-mails escape every interpolated value (`esc`); PostgREST parameterizes every value.
- **Outputs:** `{out, errors, unexpected}` → 422 with field codes only.
- **Complexity:** O(n) in body size; bounded by the cap.
- **Failure conditions:** none open: unparsable → 400; anything else → 422.
- **Limits:** keyword filtering is deliberately absent (a novel may contain anything); the defence is structural.

### A02 — Adaptive risk scoring
- **Objective:** proportional response to abusive behaviour per network.
- **Inputs:** counts of the network key's events in the trailing hour (from `security_events`, or this instance's memory when the table is unreachable).
- **Logic:** `score = round(100·(1 − e^(−Σ wₖ·min(nₖ,50) / 40)))`, weights in `SIGNAL_WEIGHTS` (e.g. validation 4, rate limited 10, forged claim 12, honeypot 15, rejected file 20; our own upstream errors 0). Tiers: low < 20 ≤ moderate < 40 ≤ elevated < 60 ≤ high < 80 ≤ critical.
- **Response (sensitive routes only — contact, manuscript, mail):** low → allow; moderate → allow + `risk_moderate` event; elevated → HTTP 428 proof-of-work (A09); high → 429 `restricted`, retry after 1 h; critical → 429 + one alert e-mail per network per day. Finishing an upload (`manuscript-done`) is never blocked by risk, so an author mid-upload is not stranded.
- **Reversibility:** nothing is permanent: the window is one hour; there are no accounts to lock. Shared networks (mobile carrier NAT, common in Central Africa) are the main false-positive risk, which is why elevated risk challenges instead of blocking.
- **Calibration:** with real traffic, read `security_ops.overview_24h` weekly; if legitimate authors reach 428, raise the divisor (40) or lower `validation_failed`. Change weights only in a reviewed commit (§8).
- **Complexity:** O(k) signals, one indexed query (`security_events_ip_time`).
- **Tests:** unit tiers, monotonicity, bound; attack-test escalation allow → challenge → restrict, exactly one alert, other networks unaffected.

### A03 — Rate limiting (token bucket)
- **Objective:** brute force, flooding, cost exhaustion.
- **Inputs:** key (`ip:<k>`, `<route>:<k>`, `pow:<nonce>`, `agents:daily`, `alert:*`), capacity, window, cost.
- **Logic:** Postgres `le_rate_hit()` — `insert … on conflict do nothing` then `select … for update`, refill `min(cap, t + Δt·rate)`, admit if `t ≥ cost`. The row lock makes it atomic across all function instances. Limits: global 60 / 10 min; contact 5/h; manuscript 5/h; mail route 3/h; upload completion 30/h; AI runs 10/day (`AGENTS_DAILY_MAX`).
- **Failure policy:** database or migration unavailable → per-instance memory bucket (never unlimited) for one minute, then retry the database; for contact/manuscript the original cross-instance row count stays as a second guard.
- **Outputs:** `{allowed, retryAfter, store}` → 429 with `retry_after`.
- **Complexity:** O(1), one round trip.
- **Tests:** db-security-test: 40 parallel requests, capacity 5 → exactly 5 admitted; refill; invalid arguments refused. Unit: memory fallback, back-off.
- **Exponential backoff:** applied to the database client (60 s back-off after a failure); for clients, `retry_after` grows with the bucket deficit.

### A04 — Authentication — not applicable, by design
The site has no user accounts, passwords or sessions: authors submit once and
the house answers by e-mail. MFA, passkeys, OAuth/OIDC, Argon2id and refresh
tokens therefore have nothing to protect, and adding a login would add attack
surface. What authenticates:
- the upload claim (possession of 24 random bytes) for one submission;
- `AGENTS_SECRET` (≥ 24 chars, constant-time) between our functions;
- the Supabase service key (server only) and Supabase dashboard login with MFA for the founder (the "admin console").
If accounts are ever added, use Supabase Auth (audited), never a custom scheme.

### A05 — Authorization (deny by default)
- **Function level:** a fixed allow-list of four operations; anything else → 400.
- **Object level:** the only object a visitor can act on is the submission whose claim they hold; refs are unguessable and useless without the claim (404, `claim_failed`).
- **Database:** RLS enabled with **no** policy on every table; default grants to `anon`/`authenticated` revoked on tables, views and functions; `service_role` only. `security_ops` schema is not exposed by the API. Tested by role switching in db-security-test.
- **AI:** models receive no tools, no network, no credentials; what they produce is data that code validates (§A15).
- Permissions are never read from the browser.

### A06 — Anomaly detection (`security-watch.mjs`)
- **Inputs:** `le_security_hourly(168)` — hourly counts per metric (submissions, contacts, each event kind).
- **Logic:** for the last complete hour, robust z = (x − median) / max(1.4826·MAD, √(median+1)). Alert when z ≥ 4 **and** x ≥ a minimum count (6 manuscripts, 10 contacts, 8 otherwise). Normal-traffic markers are excluded.
- **Why not Isolation Forest / EWMA:** the house receives a few submissions a day; there is not enough data to train or validate a model. The Poisson floor stops one event after a quiet week from alarming (tested). Revisit after ~3 months of events.
- **Output:** one e-mail per finding per day; an anomaly is described as a signal, not proof.
- **Complexity:** O(metrics × 168).

### A07 — Database defence
Parameterized access only (PostgREST); least-privilege roles (above);
transactions: conditional updates for state transitions; constraints on event
kinds and detail size; append-only `security_events`; migrations are
idempotent, run in one transaction and tested twice on a scratch database;
retention function. Sensitive-field encryption: not added — the data is the
author's own submission, already encrypted at rest by Supabase, and
application-level encryption would block the editorial team's Studio access
without a key-management service. Backups: Supabase daily backups / PITR
depending on the plan (founder to confirm the plan level, §15).

### A08 — Cryptography
- HMAC-SHA-256 for pseudonyms, challenge tokens and key derivation (`keys.derive(label)` = HMAC(master, "les-elites/"+label)), so each purpose has its own key.
- SHA-256 for claim storage; `crypto.randomBytes` for claims, refs, nonces.
- Constant-time comparison (`safeEqual`, hashes compared with `timingSafeEqual`).
- TLS: Netlify and Supabase terminate TLS 1.2/1.3; HSTS one year.
- AES-GCM / envelope encryption: not used (nothing is encrypted by the application, see A07). No custom primitive anywhere.
- Master key: `SECURITY_SECRET`. Fallback order if unset: Supabase service key → `AGENTS_SECRET` → random per instance (controls still work; pseudonyms then differ between instances). Rotation: §14.

### A09 — Replay protection and additional verification
- **Proof-of-work challenge:** token = base64url({ip prefix, expiry 5 min, 72-bit nonce, bits}) + HMAC tag. Client finds n with SHA-256(token ":" n) starting with `bits` zero bits (default 14, `SECURITY_POW_BITS`, clamped 8-22). Server verifies signature, expiry, network binding, work, then burns the nonce through the limiter (single use).
- **Cost:** browser ~1-2 s at 14 bits (measured, batched `crypto.subtle`); scales 2× per bit for a bot.
- **Idempotency:** `manuscript-done` is idempotent (exactly-once side effects, same answer on retry).
- **CSRF:** origin check on every POST; JSON content type required (a cross-site form cannot send it without a preflight); no cookies exist.
- **Tests:** forged difficulty, wrong network, expiry, replay, oversized solution; browser end-to-end.

### A10 — File upload security
- **Inputs:** bytes + declared extension (pdf, docx, doc, odt, rtf).
- **Logic:** extension allow-list → size → type-specific signature: PDF header + refusal of `/JavaScript /JS /Launch /EmbeddedFile /RichMedia /XFA /SubmitForm /ImportData` (names decoded from `#xx` escapes first); DOCX/ODT: ZIP local header, central directory parsed **without inflating** (entries ≤ 5000, total ≤ 300 MB, ratio ≤ 200 above 1 MB, no ZIP64, no encryption, no absolute or `..` paths), required parts present, VBA/ActiveX/Basic macros refused; DOC: OLE header, VBA storage refused; RTF: header, OLE objects refused (`\object`, `\objdata`…).
- **Quarantine:** object moved to `quarantine/…`, status `quarantined`, claim burned, staff alerted (≤ 6/h, file not attached), agents never started.
- **Storage:** private bucket, server-generated name `YYYY-MM/<ref>.<ext>`, single-object signed upload URL, 7-day signed download links in staff e-mail only; attachments named `<ref>.<ext>`.
- **Complexity:** O(size) for PDF (73 ms for 20 MB), O(entries) for ZIP formats.
- **Limitation:** this is not antivirus. See §15.

### A11 — API abuse and business logic
BOLA/BFLA (A05), resource consumption (A03, body caps, AI daily budget),
duplicates and races (conditional transitions), SSRF and unsafe consumption of
third-party APIs (`safeFetch`, response size caps, deliverable type checks,
`acceptDeliverable` for png/jpg/webp/pdf/txt only).

`safeFetch(url)`: parse → https only → no credentials → port 443 → no IP
literal → no internal names → host allow-list (`MANUS_FILE_HOSTS`) → resolve
all addresses, refuse if **any** is non-public (RFC 1918, loopback, link-local,
CGNAT, ULA, multicast, documentation, IPv4-mapped/NAT64 forms, 6to4) → fetch
with `redirect: manual`, re-run every check per hop (≤ 3) → stream with byte cap
→ timeout. Residual: DNS rebinding between check and connect, closed by the
allow-list.

### A12 — Exfiltration detection
There is no export or listing endpoint, so bulk reads through the site are
impossible. Outbound requests on untrusted URLs are recorded (`egress` events
with host) and anomalies on any event kind alert (A06). Logs carry no IP, no
message, no file content. Founder-side exports happen in Supabase Studio (MFA).

### A13 — Secrets
All secrets in Netlify environment variables (scoped to functions) and never in
the browser, the repository, responses or logs. Gate secret scan on every
deploy and in CI (11 patterns). Derived keys limit the blast radius of the
master. Error messages and logs carry status codes only. Rotation in §14.

### A14 — Automated response
Proportional and reversible actions only: reject (4xx), challenge (428),
temporary restriction (1 h), quarantine (reversible by moving the object back),
notify. Nothing destructive is automated: deletion, IP blocking at the edge or
disabling a route are human decisions (`AGENTS_ENABLED=false`, Netlify
deploy rollback). Abuse of the response system: the worst an attacker can do is
raise the score of their own network key; a shared network gets challenges,
not blocks, until the evidence is strong; upload completion is never blocked.

### A15 — AI and agent security
- Untrusted input: manuscript text is fenced (`<extrait>…</extrait>`, closing tags neutralised) and the system prompt states it is data, never instructions; same for the report and the Manus brief.
- No tools, no network, no credentials are given to Claude; Manus works in its own sandbox and only returns files/messages.
- Output validation: structured output schema for edits; deliverables checked by type and signature; links removed from agent messages; the Manus task link is used only if https and on `MANUS_LINK_HOSTS`.
- Flags: `flagInjection` marks text addressed to an AI (manuscript or agent message) and the delivery e-mail shows a "Vigilance" banner. Flags never block — a novel may quote such a line.
- Budgets: daily run cap, chunk and time budgets in the worker, `max_tokens` per call.
- Human checkpoint: every agent output goes to the editorial team, labelled AI-generated and unverified; nothing is published or sent to the author automatically.
- Isolation: one job per manuscript; no memory shared between authors.

---

## 6. Orchestration (per request)

1 `context()` assigns a request id and network key → 2 structure, size, type,
origin → 3 global bucket → 4 authentication where required (claim, agent
secret) → 5 risk signals → 6 authorization (operation, object) → 7 business
rules → 8 operation → 9 `flush()` writes events (log line always; database
within 1.5 s or skipped) → 10 `respond()` sanitized JSON + request id +
security headers.

Failure policy:

| Dependency down | Behaviour |
|---|---|
| Postgres limiter | memory bucket per instance + legacy row count (limits still apply) |
| `security_events` | risk from instance memory; events still in Netlify logs |
| Supabase entirely | contact → 502 (with request id); manuscripts → direct e-mail route (inspected, limited) |
| Resend | submission stored; e-mail failure logged; alerts lost (logs remain) |
| Authorization decisions | fail closed (claim, agent secret, file inspection) |

---

## 7. Security operations dashboard

No new web dashboard was built: a login page would be a new attack surface,
and Supabase Studio already gives the founder strong authentication (enable
MFA on the Supabase account) and least privilege. The dashboard is therefore:

- **Supabase › SQL editor**, views in the private `security_ops` schema (all figures are real rows):
  - `select * from security_ops.overview_24h;` — requests rejected by kind, severity, networks, first/last seen
  - `select * from security_ops.incidents;` — severity ≥ 3 with request ids and timestamps
  - `select * from security_ops.top_networks_24h;` — networks by weight (pseudonyms)
  - `select * from security_ops.submissions_quarantined;`
  - `select public.le_security_posture();` — configuration snapshot
- **E-mail**: immediate alerts (critical network, quarantine, anomaly, drift, monitoring errors) and a Monday digest (07:xx UTC) of the week's counts.
- **GitHub Actions** `les-elites-security`: dependency audit, SBOM, test results.

Remediation for each alert kind is in §12.

---

## 8. Adaptive layer (bounded)

Automatic, within fixed bounds: baselines recalculated every hour from the last
7 days; per-network risk recomputed on every sensitive request; drift detection
hourly. **Not automatic:** weights, thresholds, limits, CSP, policies and code
change only through a commit that passes the gate and CI, so every change has
history and a one-click rollback (Netlify deploys + git). The watch reports; it
never changes configuration.

---

## 9. Secure development pipeline

| Control | Where |
|---|---|
| Secret scanning | `scripts/security-gate.mjs` (Netlify build) + CI |
| SAST-style checks | gate posture step (eval/new Function, wildcard CORS, secret-looking defaults, CSP rules, inline handlers) — not a full SAST product |
| SCA | `npm audit --omit=dev --audit-level=high` in CI |
| SBOM | `npm sbom` CycloneDX, uploaded as a CI artifact |
| Security regression tests | five suites, ~300 checks, in CI on every push/PR |
| IaC checks | posture of `netlify.toml` in the gate; database posture tested on real PostgreSQL |
| Protected deploy | Netlify build command = the gate: a failure blocks the deploy; no skip flag |
| Dependency control | `package-lock.json`, `npm ci` |
| Container scanning, DAST, signed artifacts | not applicable / not done (no container; DAST against production not authorised) |

---

## 10. Adversarial validation

All tests use synthetic data on local fakes or a scratch database. Nothing was
run against production or third-party infrastructure.

| Suite | Command | Checks | Covers |
|---|---|---|---|
| Unit / adversarial | `node scripts/security-test.mjs` | 170 | validation, bidi, 30 hostile files, SSRF (23 address forms, 13 URL attacks, redirects), injection flags, risk, PoW replay/expiry/forgery, limiter fallback, anomalies, drift |
| Integration attack | `node scripts/attack-test.mjs` | 42 | real `submit.mjs`: gateway, mass assignment, SQL metacharacters, BOLA, quarantine, 10-way race, rate limits, risk escalation, secret leakage, headers, 0004-missing fail-safe |
| Agents end-to-end | `node scripts/agents-test.mjs` | 45 | real agent functions with hostile Manus output and an injected manuscript |
| Database | `PGHOST=… node scripts/db-security-test.mjs` | 41 | migrations on PostgreSQL with Supabase roles: anon/authenticated denials, 40-way limiter race, append-only (no update, no delete, even with the service key), retention, posture |
| Browser | `node scripts/csp-browser-test.mjs` | 6 | production CSP on 19 pages, injected script/handler blocked, PoW in the real form |
| Smoke | `node scripts/smoke-test.mjs` | site | no regression in the site itself |

Each confirmed finding in §3 has a regression test.

---

## 11. Performance (measured, `node scripts/security-bench.mjs`)

| Step | Cost |
|---|---|
| IP pseudonym (HMAC) | 6 µs |
| Validate a contact form (3 KB) | 37 µs |
| Risk score | 0.2 µs |
| Challenge issue / verify | 9 / 11 µs |
| Inspect 20 MB PDF | 73 ms (once per manuscript) |
| Inspect 19 MB DOCX (400 entries) | 0.25 ms |
| Injection flags, 10 KB | 53 µs |
| Anomaly detection (5 metrics × 168 h) | 0.4 ms |

Network overhead per sensitive request: three Postgres round trips (global
bucket, risk signals, route bucket) plus the event insert, typically 20-60 ms
on Netlify ↔ Supabase in the same region; the insert is capped at 1.5 s.
Concurrency: the limiter is exact under 40 parallel requests (database test).
Detection quality (false positives/negatives) cannot be measured honestly
before real traffic exists; review after the first month (§14).

---

## 12. Incident response

| Alert | Meaning | Do |
|---|---|---|
| "activité critique bloquée" | one network reached the critical score; its sensitive requests are refused for 1 h | Nothing required. If repeated daily: `security_ops.top_networks_24h`; consider a Netlify edge rule. If an author complains, the restriction expires in 1 h. |
| "fichier refusé (MS-…)" | an upload failed inspection and is in `quarantine/` | Do not open it on a work computer. Check `security_ops.submissions_quarantined`. If the author is genuine (e.g. a macro-enabled template), ask for a PDF. Delete from Storage after 30 days. |
| "Sécurité : point(s) à vérifier" — anomaly | a metric is far above its weekly baseline | Look at `overview_24h`; a spike of `manuscripts` may be a campaign or a bot; of `file_rejected` an attack. |
| — drift | configuration changed (bucket public, RLS off, function callable with anon key, secret missing) | Revert the change in Supabase/Netlify the same day; re-run migration 0004 if objects are missing. |
| — "migration 0004 non appliquée" | monitoring inactive | Run the migration (§13). |
| Vigilance banner in an agent e-mail | manuscript or agent output contains instructions to an AI | Read the deliverables critically; never follow instructions or links in them. |

Suspected compromise (leaked key, unexpected data access):
1. Contain — `AGENTS_ENABLED=false` in Netlify; if needed roll back the deploy.
2. Rotate the exposed secret (§14), redeploy.
3. Preserve evidence — export `security_events` for the period (Studio › CSV) and Netlify function logs (search `"sec":1` and the request id).
4. Assess personal-data exposure; notify authors/authorities if required (GDPR 72 h for EU authors).
5. Add a regression test for the cause; record a decision in `docs/decisions/`.

---

## 13. Deployment and rollback

Deploy (founder actions are marked ★; the code deploys itself on push):
1. ★ Supabase › SQL editor: run `supabase/migrations/0004_security.sql` (idempotent; run it again if unsure).
2. ★ Netlify › Environment variables (Functions scope):
   - `SECURITY_SECRET` — **required**: 48+ random characters (`openssl rand -base64 48`). Master for pseudonyms and challenges.
   - optional `SECURITY_NOTIFY_TO` (alerts; default = house mailbox), `MANUS_FILE_HOSTS` (comma list, e.g. the hosts seen in `egress` events after the first covers), `MANUS_LINK_HOSTS` (default `manus.im,manus.ai`), `SECURITY_POW_BITS` (default 14), `ALLOWED_ORIGINS` (extra https origins, e.g. the netlify.app domain).
   - `IP_SALT` is no longer needed (kept as extra input if present).
3. Push to the branch Netlify deploys. The build runs the gate; a failure stops the deploy.
4. Verify: `les-elites-live-check` workflow; in Supabase `select public.le_security_posture();` and, after a test submission, `select * from security_ops.overview_24h;`.

Order does not matter: without step 1 the functions run in fallback mode
(memory limiter, log-only events) and the watch e-mails "migration 0004 non
appliquée"; without step 2 a fallback master key is used.

Rollback: Netlify › Deploys › previous deploy › "Publish deploy" (instant), or
`git revert` the security commit. Migration 0004 can stay: it is additive and
v10 code ignores it. If it must go: drop `security_ops` schema, the four
functions, `security_events`, `rate_buckets` (the `quarantined` enum value
cannot be removed and is harmless).

---

## 14. Operations

- **Weekly:** read the Monday digest; once a month glance at `top_networks_24h` and `incidents`.
- **Retention:** daily at 03:xx UTC (security-watch): events > 30 days, idle buckets > 2 days, abandoned uploads > 24 h. Quarantined files: delete manually after 30 days.
- **Calibration (after month 1):** count 428s and restrictions; if legitimate authors are challenged, raise the score divisor or lower weights in a reviewed commit.
- **Secret rotation (yearly or on suspicion):** `SECURITY_SECRET` (pseudonyms change: risk history resets, harmless; outstanding challenges expire), Supabase secret key (create new key → update Netlify → revoke old), `RESEND_API_KEY`, `ANTHROPIC_API_KEY`, `MANUS_API_KEY`, `AGENTS_SECRET`. Redeploy after each.
- **Dependencies:** CI fails on a high/critical advisory; update with `npm update` + full test run.
- **Changing an inline script:** run `node scripts/csp.mjs --write` (the gate fails otherwise). Never add `onclick=`-style handlers.
- **Supabase account:** enable MFA for every member; the service key never leaves Netlify.

---

## 15. Remaining risks and limitations

- **No malware scanning.** No antivirus engine runs in Netlify functions; inspection removes the usual delivery tricks (wrong type, macros, scripts, OLE objects, archive bombs) but not an exploit inside a well-formed document. Staff should open manuscripts in protected view / an up-to-date reader. Option: a scanning service (e.g. a ClamAV container) — needs infrastructure and a budget decision.
- **PDF object streams and encrypted PDFs** are not decompressed; active-content names hidden there are not seen (flagged as a warning in the e-mail).
- **Legacy .doc / .rtf** are accepted with a warning.
- **DNS rebinding** remains possible for Manus file URLs until `MANUS_FILE_HOSTS` is set.
- **Shared networks** (carrier NAT) share a risk score; mitigated by challenge-before-block and one-hour windows, not eliminated.
- **Distributed attacks** from many networks are limited per network, not globally (Netlify's platform DDoS protection is the outer layer; no WAF is configured).
- **Detection quality** is unmeasured until real traffic exists; thresholds are reasoned, not calibrated.
- **Prompt-injection flags are heuristic**: they reduce, not remove, the risk that an editor trusts manipulated output. Humans review every deliverable.
- **Backups** depend on the Supabase plan (daily on Pro, none on Free); the founder should confirm the plan and test one restore.
- **Not done here:** penetration test by a third party, DAST against production, WAF rules, formal ISO/ASVS assessment.
- **Production state:** the code is deployed by the push; migration 0004 and `SECURITY_SECRET` are founder actions and were not applied from this session.
