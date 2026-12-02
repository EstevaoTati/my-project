# 2026-12-02 — A detection engine inside the database

## Decision

Add risk scoring, a bounded automatic response and configuration-drift
detection to the 242Konnect database (`security_detect()` every 15 minutes,
migration `20261202000000_security_detection.sql`), read by the founder
through `admin_security_overview()` in the administrator agent's report.

## Why

The founder asked for adaptive, algorithmic backend defence. The platform
already logged security events but nobody read them, nothing reacted, and
SQL pasted by hand in the editor could silently undo a reviewed migration.

## Choices

- **In the database, not a new service.** The API is PostgREST; every write
  already passes triggers. A gateway in front would be a second copy of the
  rules and a new component to secure.
- **Weighted signals plus a robust z-score, no machine learning.** 16 profiles
  cannot train or calibrate a model. Weights are settings; revisit with a few
  hundred active accounts.
- **Proportional and reversible.** Elevated → incident. High → 60-minute
  contact pause (sign-in untouched). Critical → suspension proposed, never
  applied. Caps per account and per run, so a false positive or an attack on
  the engine cannot lock users out wholesale.
- **No web dashboard.** One reader; a dashboard would be a new authenticated
  surface. The agent's report is the dashboard.
- **Drift by fingerprint.** Every migration ends with
  `security_baseline_capture()`.

## Not done, and why

Gateway-level telemetry (Supabase logs, log drain, paid plan), outbound
alerts (no provider), field-level encryption (key-management decision),
file scanning (documents still inline, R-12), passkeys/MFA (product decision;
Supabase TOTP first).

## Evidence

24 checks in `supabase/tests/security_detection_tests.sql`; full replica
suite green. Replica benchmark, 50,000 events over 2,000 accounts:
`security_detect()` 0.21 s first run, 0.18 s second; overview 0.10 s.
