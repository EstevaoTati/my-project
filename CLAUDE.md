# CLAUDE.md — LES ÉLITES PUBLISHING HOUSE

Client site built by Mwinda Digital. "The House of Knowledge": an immersive,
cinematic, multi-page site for the publishing house, plus a manuscript portal
with two AI agents. Moved out of the MWINDA repository on 2026-11-28 so the
two never share a deploy, history or pull request.

## Stack

Static HTML/CSS/JS (no build on the host) + Netlify functions (`netlify/functions/*.mjs`,
esbuild) + Supabase (Postgres + private Storage). Netlify site = repo root.
`main` is the deployed branch. See `README.md` for files, commands and env vars.

## Standing rules (founder decisions)

- **Never mix LES ÉLITES with MWINDA** (founder, 2026-11-28). All LES ÉLITES
  work goes to the branch `les-elites-standalone` (repository root = the site)
  until it has its own repository: no MWINDA branch, pull request or preview.
  The live site deploys from GitHub automatically; check it with the
  `les-elites-live-check` workflow, which is read-only.

- **Art direction: contemporary (série A)** — dark stone, glass and bronze
  headquarters, reflecting pool, bronze open-book sculpture, glass observatory
  at sunrise. Founder decision 2026-11-28, replacing the warm classic library —
  `docs/decisions/2026-11-28-les-elites-contemporary-direction.md`.
  The founder's reference images beat the written brief when they conflict;
  flag the conflict first.
- **Look: blue & white, Public Sans (administrative), upright only, no gold,
  no scroll-progress rail** — `theme.css` loads last;
  `docs/decisions/2026-11-28-les-elites-blue-white-and-house-inbox.md`.
- **Every manuscript is e-mailed to leselitespublishinghouse@gmail.com** on
  receipt (file attached ≤ 15 MB, 7-day link, Reply → author).
- **Live site = v10** (founder decision, 2026-11-29): the "Journey of an Idea"
  redesign (7 chapters, 6-step wizard, `/editorial` dashboard, commit
  `8bd35a6`) was rolled back and is **not** live. Do not redeploy it unless the
  founder asks; it is recoverable from history. The submission fix from
  `d1d8693` (SUPABASE_URL pasted with `/rest/v1`) stays.
  `docs/decisions/2026-11-29-rollback-to-v10.md`.
- **Immersive by default, every visit.** Classic / reduce-motion opt-outs last
  for the tab only; the OS reduced-motion setting keeps the footage (only
  parallax/smoothing drop). Scene videos play continuously (boomerang loops)
  and scroll moves the camera between rooms.
- **Nothing invented.** Copy and catalogue come from the house's live site
  (crawled into `docs/source-site/` by the manual `les-elites-crawl` workflow):
  `content.js` (FR/EN) + `data/catalog.js`. Unknown facts stay `null` and are
  hidden. The live app's hidden testimonials and stats are placeholders: never
  publish them — `docs/decisions/2026-11-01-les-elites-content-from-live-site.md`.
- **Generated pages:** every HTML page comes from `scripts/build-pages.mjs`.
  Edit `content.js` / `data/catalog.js` / the generator, never the HTML.
- **Never ask a video model to draw lettering**; Higgsfield clips are fetched
  and encoded by the manual `les-elites-media` workflow (the CDN is not
  reachable from the Claude sandbox) — `docs/higgsfield-production.md`.
- **AI agents on manuscripts** (run on every manuscript; no AI box on the
  form by founder decision; the privacy notice discloses it, opt-out honoured): Claude edits
  (`ai-agents-background.mjs`, chunked, self-chaining), Manus designs the cover
  (`ai-agents-poll.mjs`, scheduled), one e-mail via Resend to
  leselitespublishinghouse@gmail.com. Genspark has no verifiable API docs; no
  Gmail password is used. **Never commit API keys** — Netlify env vars only.
  `docs/decisions/2026-11-28-les-elites-ai-agents.md`.

## Before committing

```bash
node scripts/build-pages.mjs --check
node scripts/agents-test.mjs     # after touching the functions
node scripts/smoke-test.mjs      # Playwright, whole site
```

Record significant decisions in `docs/decisions/` (one dated file each).
