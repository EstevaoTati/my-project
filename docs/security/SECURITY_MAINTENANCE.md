# Security maintenance

What keeps the controls working after today. Automated items run without
anyone remembering them; the rest is a short calendar for the founder.

## Automated (already in the repository)

| When | What | Where |
|---|---|---|
| Every pull request and push to `main` | Secret scan, Semgrep project rules, CSP and generated-page drift, dependency audit, unit/security/API/browser/site tests | `.github/workflows/security.yml` |
| Weekly (Monday) | Same workflow against unchanged code (new CVEs), Dependabot update PRs | `security.yml` schedule, `.github/dependabot.yml` |
| Monthly | Reference data refresh | `refresh_reference_data()` in Postgres |

The workflow only blocks merges once **"gate" is a required status check on
`main`** (GitHub → Settings → Branches). Until then it reports but does not
prevent.

## On every change (developer checklist)

1. New endpoint? Follow the six-point checklist at the top of
   `netlify/functions/_security.mjs` and reuse `_auth.mjs` — never
   re-implement rate limits, origin checks or session handling.
2. New table or function? RLS on, no anon policy, `revoke execute … from
   public, anon, authenticated`; run the Supabase security advisor.
3. New inline script? `node scripts/update-csp.mjs`.
4. Changed `scripts/site/*.mjs`? `node scripts/site/build.mjs`.
5. Run `scripts/bi-harness/` (see its README) before merging.

## Calendar

| Cadence | Task |
|---|---|
| Daily (2 min) | Glance at Anthropic usage; read any Dependabot/GitHub security alert |
| Weekly | Merge or close Dependabot PRs; scan function logs for `*.locked*`, `worker_unsigned`, `rate_limited` bursts |
| Monthly | Review who has access to Netlify, Supabase, GitHub and Anthropic; remove anyone who no longer needs it; confirm 2FA is on for all four; check backups exist |
| Quarterly | Restore drill (`BACKUP_RECOVERY.md`); re-read `THREAT_MODEL.md` against what changed; rotate `FOUNDER_KEY` and `BI_DISPATCH_SECRET`; review inactive accounts and the retention purge |
| Yearly | Rotate provider API keys; consider an independent penetration test before any claim of compliance |

## Monitoring that is NOT active yet

Nothing below exists until configured — do not assume it does:
- Log drain with retention and alerts (Netlify log drains are a paid
  feature; alternative: a scheduled function that summarises `audit()` lines).
- Uptime and certificate-expiry monitoring (any external uptime service).
- Spend alerts: set the monthly cap and e-mail alerts in the Anthropic console.
