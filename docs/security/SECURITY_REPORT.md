# Security report — MWINDA DIGITAL website and AI Business Intelligence

Date: 2026-12-31. Target: OWASP ASVS 5.0 Level 2. This is a self-assessment
backed by automated tests; **it is not a certification**. No independent
tester has reviewed it, and passing tests do not mean the system cannot be
attacked.

## A. Executive summary

The site is now open to everyone with no login, except AI Business
Intelligence. That product requires a verified account, and each account sees
only its own projects. Sessions are server-side cookies that page scripts
cannot read. No key or token reaches the browser.

One **HIGH** issue was found and fixed: the background generation worker
could be called directly by anyone who knew its URL, at the owner's expense.
Since the fix it accepts only signed, fresh, single-use hand-offs. A second
issue was also fixed: the IP addresses and e-mail addresses written to the
logs used a reversible hash. They now use a keyed pseudonym.

**Verdict: CONDITIONALLY READY.** The code is ready for the defined scope.
Production also needs the external settings listed in §D, above all a
dedicated Supabase project configured for e-mail confirmation.

## B. Existing architecture

Static HTML/CSS/JS on Netlify (no build step), Netlify Functions (Node 22),
Supabase (Postgres + Auth) reached only from functions, Netlify Blobs for
transient jobs, Anthropic API for generation. Details in
`SECURITY_ARCHITECTURE.md`; threats in `THREAT_MODEL.md`.

## C. Security controls implemented

| Control | Purpose | Status | Where | Evidence | Limitation / next action |
|---|---|---|---|---|---|
| Server-side sessions in `__Host-` HttpOnly Secure SameSite=Lax cookies | Tokens unreadable by scripts; no cross-site sending | [IMPLEMENTED AND VERIFIED] | `_auth.mjs` | security.mjs "cookie flags" | — |
| Refresh rotation, reuse revokes the family | Stolen refresh token is single-use | [IMPLEMENTED AND VERIFIED] | `_auth.mjs` | "refresh rotation", "reuse revokes" | — |
| Logout / logout everywhere / revoke on password change | Session revocation | [IMPLEMENTED AND VERIFIED] | `auth.mjs` | "logout revocation" | — |
| E-mail verification before use | No account works on an unverified address | [IMPLEMENTED AND VERIFIED] (code) / [EXTERNAL CONFIGURATION REQUIRED] (Supabase setting) | `auth.mjs` | "unverified account blocked" | Turn on *Confirm email* |
| Enumeration-safe answers | Attackers cannot list registered e-mails | [IMPLEMENTED AND VERIFIED] | `auth.mjs` | "signup enumeration parity", "generic 401" | — |
| Per-address and per-IP lockouts, rate limits | Brute force and credential stuffing | [IMPLEMENTED AND VERIFIED] | `_security.mjs`, `_auth.mjs` | lockout tests | Per warm instance; see §G |
| Password policy (12+ chars, ≤ 72 bytes, common list) | Weak passwords | [IMPLEMENTED AND VERIFIED] | `_auth.mjs` | "password policy" | Leaked-password check is a Supabase setting |
| Re-authentication for password change and deletion | Session theft cannot take over the account | [IMPLEMENTED AND VERIFIED] | `auth.mjs` | tests | — |
| Single-use recovery and verification links | Replay of e-mailed links | [IMPLEMENTED AND VERIFIED] | Supabase + `auth.mjs` | "reset works once" | — |
| Object-level authorisation (owner from session) | User A cannot read or change user B's projects | [IMPLEMENTED AND VERIFIED] | `project.mjs`, `_jobs.mjs` | IDOR tests (404); browser test with two accounts | — |
| No mass assignment | Clients cannot set owner, ids or timestamps | [IMPLEMENTED AND VERIFIED] | `project.mjs` | "mass assignment" | — |
| Signed, fresh, single-use worker hand-off | Close the HIGH finding | [IMPLEMENTED AND VERIFIED] | `_jobs.mjs`, `bi-run-background.mjs` | "unsigned or forged worker calls ignored"; unit test for malformed signatures | — |
| Daily per-account generation quota | Bounded spend (LLM10) | [IMPLEMENTED AND VERIFIED] | `bi_take_credit()`, `bi.mjs` | quota test | — |
| CSRF defence | Cross-site requests cannot act with the cookie | [IMPLEMENTED AND VERIFIED] | origin check + SameSite + JSON-only | 403/415 tests | — |
| Strict CSP, no third-party script origin | XSS impact | [IMPLEMENTED AND VERIFIED] | `update-csp.mjs` | `--check` in CI | `style-src 'unsafe-inline'` remains for inline styles |
| Clickjacking protection on account and BI pages | UI redress | [IMPLEMENTED BUT NOT VERIFIED] | `netlify.toml`, `_headers` | header config reviewed | Check headers on the live site |
| Safe rendering, no HTML sinks, no dynamic code | DOM XSS | [IMPLEMENTED AND VERIFIED] | `.semgrep.yml` | 0 findings | — |
| Open-redirect protection after login | Phishing through `?next=` | [IMPLEMENTED BUT NOT VERIFIED] | `safeNext()` in `account.js` | code review | Add a test |
| No secret in published files or history | Credential exposure | [IMPLEMENTED AND VERIFIED] | security.mjs scan (38 files), gitleaks in CI | scan passes; 124-commit history sweep clean | — |
| Internal paths not served | Source and docs exposure | [IMPLEMENTED BUT NOT VERIFIED] | forced 404 rules | config reviewed | Check on the live site |
| Keyed log pseudonyms | Logs cannot be reversed to IPs or e-mails | [IMPLEMENTED BUT NOT VERIFIED] | `pseudonym()` | code review | Set `LOG_PSEUDONYM_KEY` |
| Shared-device protection | Next user does not see the previous one's project | [IMPLEMENTED AND VERIFIED] | `bi.js` owner tag | e2e | — |
| Database deny-by-default | A leaked anon key reads nothing | [IMPLEMENTED BUT NOT VERIFIED] | migrations (RLS, revoked grants) | migration review | Run the Security advisor on the new project |
| CI security gate | Regressions blocked before deploy | [IMPLEMENTED BUT NOT VERIFIED] | `.github/workflows/security.yml`, `dependabot.yml` | YAML validated; not yet run on GitHub | Make `gate` a required check |
| Dependency audit | Known-vulnerable packages | [IMPLEMENTED AND VERIFIED] | `npm audit` | 0 vulnerabilities after fixing one moderate (`semver` ReDoS, dev-utils) | — |
| Model output handling, no tools | Prompt injection impact (LLM01/05/06) | [PARTIALLY IMPLEMENTED] | `_bi_stages.mjs` | normalisation tests | Prompt injection cannot be fully prevented |
| MFA | Phishing-resistant sign-in | [NOT IMPLEMENTED] | — | — | Add Supabase TOTP |
| Argon2id password hashing | ASVS preference | [NOT APPLICABLE] | Supabase Auth uses bcrypt | — | Accepted deviation, see decision record |

## D. Controls requiring external configuration

1. **Dedicated Supabase project for MWINDA.** Creation was refused: the free
   plan's two-project limit is reached. Pause one project or upgrade, then
   follow `docs/supabase-setup.md` §1–§5. Until then, accounts answer 501 and
   `/bi` shows "temporarily unavailable" instead of breaking.
2. Supabase Auth settings: confirm e-mail ON, site and redirect URLs, e-mail
   templates with `token_hash`, minimum length 12, leaked-password protection,
   OTP length ≥ 8, a custom SMTP sender.
3. Netlify variables: `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
   `SUPABASE_SERVICE_KEY`, `BI_DISPATCH_SECRET`, `ALLOWED_ORIGINS`,
   `LOG_PSEUDONYM_KEY` (see `.env.example`).
4. GitHub: make `security / gate` a required check on `main`; enable private
   vulnerability reporting; enable Dependabot alerts.
5. **Rotate the Anthropic API key** that was exposed earlier; removing it from
   the code did not revoke it.
6. Two-factor authentication on the Netlify, Supabase, GitHub and Anthropic
   accounts; a monthly spend cap in the Anthropic console.

## E. Files created and modified (this change)

Created: `account.html`, `account.js`, `netlify/functions/_auth.mjs`,
`auth.mjs`, `supabase/migrations/0006_accounts.sql`, `site.css`, `site.js`,
`scripts/site/*`, generated `services/*`, `privacy.html`, `terms.html`,
`security.html`, `i18n-*.js`, `.well-known/security.txt`, `sitemap.xml`,
`scripts/bi-harness/site-check.mjs`, `.semgrep.yml`, `.env.example`,
`.github/workflows/security.yml`, `.github/dependabot.yml`,
`.github/SECURITY.md`, `docs/security/*`, two decision records.
Modified: `index.html`, `bi.html`, `bi.css`, `bi.js`, `i18n.js`,
`netlify/functions/{_security,_jobs,_db,bi,bi-run-background,bi-status,project}.mjs`,
`netlify.toml`, `_headers`, `_redirects`, `scripts/update-csp.mjs`, harness
files, `CLAUDE.md`, `docs/security.md`, `docs/supabase-setup.md`.
Deleted: `script.js`, `styles.css`.

## F. Security test results (run in this session, against the real functions with a fake model, Blobs and Supabase)

| Suite | Result |
|---|---|
| `security.mjs` | 24 / 24 passed |
| `api.mjs` | all passed |
| `unit.mjs` | passed (incl. malformed dispatch signatures) |
| `e2e.mjs` | 18 / 18 passed: 11 flow and network scenarios + 7 devices (iPhone SE, iPhone 13, Pixel 7, iPad, iPad Pro, 1366 laptop, 1920 desktop), each producing a 16–17-page PDF |
| `site-check.mjs` | 39 / 39 passed: every page on phone and desktop, every link and anchor, menus, FR/EN, contact form, "accounts only for AI BI", header layout |
| Semgrep project rules | 0 findings |
| `npm audit --omit=dev` | 0 vulnerabilities |
| CSP and generated-page drift | up to date |

gitleaks over the history of this branch and `main`: no leaks (run locally and in CI).

Not run here: the community Semgrep rulesets (their host is blocked in
this sandbox; they run in CI, report-only), tests against the real
Supabase Auth, and anything against production.

## G. Remaining risks

| Risk | Level | Note |
|---|---|---|
| Supabase project not yet created / Auth not configured | HIGH (deployment blocker for accounts) | §D.1–3 |
| Previously exposed Anthropic key not confirmed rotated | HIGH | §D.5 |
| No MFA for end users | MEDIUM | Next step: Supabase TOTP |
| Rate limits per function instance, not shared | MEDIUM | Daily per-account quota is the shared ceiling |
| No log retention or alerting | MEDIUM | Logs are short-lived on Netlify |
| Prompt injection through the user's own idea text | LOW | Affects only that user's own dossier; no tools, no other data |
| `style-src 'unsafe-inline'` | LOW | No inline script allowed; styles only |
| Backups depend on the Supabase plan | MEDIUM | `BACKUP_RECOVERY.md` |
| Repository is public | INFORMATIONAL | No secrets in it; keep it that way (gitleaks in CI) |
| Other branches of this repository (not the MWINDA site) carry three gitleaks findings: a committed `242konnect-app/.env` holding a Supabase *publishable* key (public by design, but `.env` files should not be committed), a default test secret in `scripts/security-bench.mjs` on `les-elites-security`, and a false positive (`'242k.launched'`) | LOW | Values not reproduced here. Confirm the benchmark value is not a production secret; remove the `.env` from that branch. The weekly CI run scans all branches and reports them |

## H. Recommended remediation priorities

1. Create and configure the dedicated Supabase project; set the Netlify variables.
2. Rotate the Anthropic key; turn on 2FA on all four providers; set a spend cap.
3. Make the CI gate a required check.
4. Add TOTP MFA; add a shared rate-limit store when traffic justifies it.
5. Set up a log drain or scheduled summary with alerts; schedule encrypted backups.
6. Commission an independent penetration test before claiming any compliance.

## I. Production deployment requirements

Every item of §D.1–§D.3 is done. The checks in `docs/supabase-setup.md` §5
pass on the deploy preview. The response headers on `/account/login` and
`/bi` include the strict CSP and `X-Frame-Options: DENY`. `/docs/` and
`/.env.example` answer 404.

## J. Continuous maintenance plan

See `SECURITY_MAINTENANCE.md`: automated checks on every change and weekly,
Dependabot, a monthly access review, a quarterly restore drill and threat-model
review, and a yearly key rotation.
