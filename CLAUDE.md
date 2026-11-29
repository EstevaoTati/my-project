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
- **Home = "The Journey of an Idea", 7 chapters** (Awakening, Enter the House,
  Four Pillars, Generation of Influence, Library, Editorial Transformation, Your
  Story Begins Here). Motion is code-built ("vibe motion", founder): no new
  video generation; chapters map to scenes with `data-scene`, step sequences
  use `data-steps` + `journey.css`. Never invent portraits, ISBNs, places.
- **Submission is a 6-step wizard** (`forms.js`); the author must confirm the
  right to submit; success only after the backend confirms.
- **Editorial dashboard** at `/editorial` (`netlify/functions/editorial.mjs`):
  admin/editor/reviewer, signed cookie sessions, 60-second download links,
  audit log; catalogue edits → `data/overrides.json` → regenerated on deploy.
  Needs migration `0003`. Test: `node scripts/editorial-test.mjs`.
  `docs/decisions/2026-11-29-journey-of-an-idea.md`.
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
node scripts/editorial-test.mjs  # after touching the dashboard
node scripts/smoke-test.mjs      # Playwright, whole site
```

Record significant decisions in `docs/decisions/` (one dated file each).
