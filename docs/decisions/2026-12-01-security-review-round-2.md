# 242Konnect — security review, round 2

**Date:** 2026-12-01 · **Asked by:** founder (« fait l'audit de la plateforme,
puis renforce la sécurité… à tel point que ça ne soit jamais hacké »).

## What was decided

Six findings fixed in the repository (details and evidence:
`docs/security/assessment.md`, section 5):

| | Finding | Fix | Reaches production by |
|---|---|---|---|
| F-17 | High — parallel requests outran the PIN lockout | attempt reserved atomically before comparing (`pin_begin_attempt`, `pin` v8) | migration + function deploy, founder approval |
| F-18 | Medium — CSP allowed inline scripts | `script-src 'self'` and the missing directives | Netlify package |
| F-19 | Medium — approved listings editable without review | contact details masked; trade/country/name change → back to review | migration |
| F-20 | Medium — `http` extension callable by anon | execute revoked | migration |
| F-21 | Medium — fast password hash kept on the device | nothing of the password kept when Supabase holds it | Netlify package |
| F-22 | Medium — per-user quotas outrun by parallel requests (added 2026-12-02) | count serialized per account | migration |

## Why these and not more

- **Fix what was reproduced.** Each finding was shown on a replica before it
  was fixed, and each fix has a test that fails without it. Unverified
  "hardening" adds code to maintain and a false sense of progress.
- **The biggest remaining gains are not code.** The Supabase Auth settings
  (leaked-password check, CAPTCHA, rate limits, MFA on admin accounts) have
  been open since October and are now risk R-17, rated High. Moving 242Konnect
  to its own Supabase project (R-08) removes Mwinda Digital's surface from it.

## What was challenged

« Jamais hacké » is not a property any software has, and the review does not
claim it. The honest target: no known vulnerability left open, a small attack
surface, controls enforced on the server rather than in the app, every
sensitive action logged, and tests that fail if a control regresses. An
external penetration test before payments go live is the next step that
would add evidence this review cannot.

## Trade-offs accepted

- F-19: a biography or price edit stays live until the next review (R-18);
  hiding a prestataire on every edit would cost more than it protects,
  especially while the agent's scheduled runs are paused.
- F-21: the migration path for accounts whose password existed only on a
  phone is retired. Checked first: all 29 production users have a server
  password.
- R-07: 4 npm advisories remain in Expo's build tooling; fixing them needs a
  major Expo upgrade, out of scope for a security patch.
