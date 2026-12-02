# 242Konnect — Strix and the "Cybersecurity Skills" library: evaluated, not installed

**Date:** 2026-12-02 · **Asked by:** founder, two archives: « installe ces
security dans la plateforme pour renforcer le backend », then « si Strix
n'est pas utile pour la sécurité, alors ne l'installe pas ».

## What they are

| | Strix 1.8.0 (`usestrix/strix`) | "Anthropic Cybersecurity Skills" (`mukul975/…`) |
|---|---|---|
| Nature | Autonomous AI pentest agents that attack a target to find flaws | 818 agent skills (guides) and 1,105 scripts across 34 security domains, offensive included |
| Runs as | CLI with Docker and a paid LLM API key | Text loaded into an AI agent's context |
| Author | Strix (open source, Apache 2.0) | Community project, **not affiliated with Anthropic** despite the name |

Neither is a protection that runs inside a backend. Both are testing aids.

## Decision: install neither

- **Strix in the platform:** it would add attack tooling to the product and
  protect nothing at run time.
- **Strix in CI now:** the repository is **public**. A CI run prints its
  findings, with working exploits, to logs and artifacts anyone can read.
  It also needs Docker and an LLM key paid per run.
- **The skills library:** 818 entries would crowd every session's skill list,
  import unreviewed third-party instructions an agent would follow, and
  vendor 1,105 scripts into the product repository — for guidance an agent
  largely already has.

## What was used instead

Its checklists, applied directly: API authorization (IDOR, function- and
property-level), race conditions, CSP bypass, rate limiting. Authorization
and CSP were already covered by tests. The race-condition checklist found a
real flaw — **F-22**, quotas outrun by parallel requests — now fixed and
tested (`docs/security/assessment.md`, section 5).

## When Strix becomes worth it

1. Make the GitHub repository **private** (Settings → General → Danger
   zone). Recommended anyway: it currently publishes the full source and the
   security documents, open items included.
2. Run it **against a copy**, never production: a Supabase branch or the
   local stack with the app pointed at it. On production it would create
   accounts, send contact requests to real prestataires, trip PIN locks and
   quotas — real people affected.
3. White-box on the code first: `strix -n -t ./ --scan-mode standard
   --fail-on high --max-budget 10`, with an instruction file forbidding any
   traffic to `*.supabase.co`, Netlify and 242konnect.io.
4. Before payments open, an external human penetration test adds evidence
   neither tool can.
