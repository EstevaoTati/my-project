# Security checklist — OWASP ASVS 5.0, Level 2 target

Scope: the public site, the account system and AI Business Intelligence.
This is a self-assessment against ASVS chapters, **not a certification**: no
independent tester has validated it. "Verified" means an automated test in
`scripts/bi-harness/` exercises the control (see `SECURITY_REPORT.md` §F).

Legend: **V** implemented and verified by test · **I** implemented, not
test-verified · **P** partial · **E** needs external configuration · **N/A**

## V1 Encoding and sanitisation
| Requirement | Status | Where |
|---|---|---|
| Output encoded for its context; no HTML built from data | V | `h()`/`textContent` in `bi.js`, `account.js`; Semgrep rule `no-raw-html-sinks` blocks `innerHTML`-style sinks in CI |
| No dynamic code execution | V | Semgrep `no-dynamic-code` |
| Model output treated as untrusted data | I | `normalize()` in `_bi_stages.mjs`; never executed or used for decisions |
| Parameterised data access | I | PostgREST filters built from validated uuids + `encodeURIComponent`; no SQL is assembled |

## V2 Validation and business logic
| Requirement | Status | Where |
|---|---|---|
| Server-side schema/size validation on every input | V | `readJson` byte caps (413), field clamps in `bi.mjs` / `project.mjs`, uuid checks |
| Business limits enforced server-side | V | Daily quota `bi_take_credit`, 200 projects per account, create 6/min |
| Anti-automation on costly or abusable flows | V | Signup/login/recover rate limits; contact honeypot + time-to-submit |

## V3 Web frontend security
| Requirement | Status | Where |
|---|---|---|
| CSP without `unsafe-inline` scripts; no third-party script origin | V | `scripts/update-csp.mjs --check` in CI |
| Clickjacking protection | I | `frame-ancestors 'none'` + `X-Frame-Options: DENY` on `/account*`, `/bi*`, `/os` |
| HSTS, nosniff, Referrer-Policy, Permissions-Policy, COOP/CORP | I | `netlify.toml`, `_headers` |
| Cookies `__Host-`, Secure, HttpOnly, SameSite | V | `security.mjs` "cookie flags" check |
| Open-redirect protection | I | `safeNext()` in `account.js` |
| Sensitive tokens not left in URLs | I | `replaceState` removes `token_hash`; `no-referrer` on account pages |

## V4 API and web service
| Requirement | Status | Where |
|---|---|---|
| Content-type enforced | V | 415 for non-JSON bodies |
| CSRF defence for cookie-authenticated calls | V | Origin + Sec-Fetch-Site (403 tested) + SameSite + JSON-only |
| No permissive CORS | V | No CORS headers; Semgrep `no-wildcard-cors` |

## V6 Authentication
| Requirement | Status | Where |
|---|---|---|
| Password ≥ 12 chars, ≤ 72 bytes, common-password list, no truncation surprise | V | `passwordProblem()`; "password policy" test |
| Passwords hashed with an approved adaptive function | I | Supabase Auth (bcrypt). Argon2id not available there — see report |
| Generic failure messages, no account enumeration | V | "signup enumeration parity", "generic 401" tests |
| Brute-force protection | V | Account lockout and IP lockout tests |
| E-mail verification before first use | V | "unverified account blocked" test; **E**: confirmation must be ON in Supabase |
| Single-use, expiring recovery and verification tokens | V | "single-use link" and "reset works once" tests |
| Re-authentication for sensitive actions | V | Password change and deletion require the current password |
| MFA | **P** | Not offered to end users yet. Founder/operator access is a key, not an account. Supabase TOTP MFA is the next step |
| Leaked-password check | **E** | Supabase "leaked password protection" (HaveIBeenPwned) — paid-plan setting |

## V7 Session management
| Requirement | Status | Where |
|---|---|---|
| Server-side validation of every session | V | `currentUser()` against Supabase `/user` |
| Rotation on refresh; replay revokes the family | V | "refresh rotation", "reuse revokes" tests |
| Logout invalidates the session server-side | V | "logout revocation" test |
| Sign out of all devices | V | `logout_all`; password change revokes others (tested) |
| Absolute/idle timeouts | I | Access 1 h, refresh cookie 7 days; **E**: set Supabase session time-box |

## V8 Authorisation
| Requirement | Status | Where |
|---|---|---|
| Object-level authorisation on every resource | V | IDOR tests on projects and jobs (404 for others); browser test: second account cannot open the first's link |
| Property-level: no mass assignment | V | "mass assignment" test |
| No client-controlled roles | I | No role field exists |
| Deny by default in the database | I | RLS on, no anon policies, grants revoked |

## V9 Self-contained tokens
| Requirement | Status | Where |
|---|---|---|
| JWTs never trusted on decode alone | I | The app never decodes a JWT; Supabase validates it on every `/user` call |
| Internal hand-off signed, fresh, single-use | V | "unsigned or forged worker calls ignored" test |

## V11 Cryptography
| Requirement | Status | Where |
|---|---|---|
| CSPRNG for ids and tokens | I | `crypto.randomBytes` / `randomUUID` |
| Constant-time secret comparison | I | `safeEqual` (hash-then-`timingSafeEqual`) |
| HMAC for message integrity; keyed pseudonyms in logs | I | `signDispatch`, `pseudonym()` |
| No home-made crypto | I | Node `crypto` only |

## V12 Secure communication
| TLS everywhere, HSTS preload | I | Netlify-managed certificates; `upgrade-insecure-requests` |

## V13 Configuration
| Requirement | Status | Where |
|---|---|---|
| No secret in source or published files | V | Published-files scan (38 files) + gitleaks in CI; history sweep clean |
| Internal files never published | I | Forced 404 for `/docs`, `/scripts`, `/netlify`, `/supabase`, `/.github`, `/.claude`, `/.env.example` |
| Dependency audit | V | `npm audit` in CI: 0 known vulnerabilities in deployed dependencies |

## V14 Data protection
| Requirement | Status | Where |
|---|---|---|
| Data minimisation; no secrets in browser storage | I | Only the open project (owner-tagged) is cached |
| Shared-device protection | V | Browser copy discarded for another account (e2e) |
| Retention and erasure | P | Leads/events purge function exists; account deletion cascades projects; **E**: schedule `purge_expired()` |

## V16 Logging
| Requirement | Status | Where |
|---|---|---|
| Security events logged without secrets or raw identifiers | I | `audit()`; keyed pseudonyms |
| Central retention and alerting | **E** | No log drain configured |

## LLM-specific (OWASP Top 10 for LLM applications)
| Risk | Status | Where |
|---|---|---|
| LLM01 Prompt injection | P | Fencing, delimiter stripping, schema-only output, no tools — reduces, cannot eliminate |
| LLM02 Sensitive information disclosure | I | Model receives only the user's own project; reference registry never sent to the browser |
| LLM05 Improper output handling | I | Normalised, rendered as text only |
| LLM06 Excessive agency | N/A | The BI engine has no tools and no side effects |
| LLM10 Unbounded consumption | V | Daily quota, rates, token budget, kill switches |
