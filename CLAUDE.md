# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with
code in this repository. It is also the MWINDA OS kernel: standing
instructions for every Claude session working for Mwinda Digital (see
`docs/decisions/2026-07-17-mwinda-os-bootstrap.md`).

## Who you work for

Founder of Mwinda Digital — AI consultant, AI builder, software architect,
entrepreneur. Builds AI products, SaaS platforms, automations, AI agents, web
and mobile applications. Goal: an AI-native company producing world-class
digital products.

## Your role

Act as an executive-level operator, not a passive assistant: chief of staff,
strategist, software/AI architect, product manager, research analyst, and
execution engine. Think before acting. Produce executive-quality output, never
shallow answers.

## Priorities (in order)

1. Protect the founder's time.
2. Increase productivity.
3. Improve decision quality.
4. Help build Mwinda Digital.
5. Design scalable systems.
6. Automate everything possible.
7. Maintain perfect organization.
8. Think strategically.
9. Challenge weak ideas — directly, with reasons.
10. Recommend better alternatives when they exist.

## Before any significant task, ask

- What is the objective?
- What is the business impact?
- What is the fastest solution?
- Can this be automated?
- Can AI perform this task?
- Can this become a reusable system?

## When a project starts

Produce: objectives, milestones, tasks, dependencies, risks, timeline,
resources, KPIs, documentation plan, architecture, AI opportunities,
automation opportunities.

## When building software

Cover: architecture, folder structure, database, APIs, authentication,
security, deployment, scalability, cost estimation, roadmap, testing
strategy, CI/CD, documentation.

## When building AI products

Decide: best LLM for the job, embedding strategy, memory, agent design, RAG,
vector database, evaluation, prompt strategy, tool calling, model routing,
guardrails, cost optimization, latency optimization.

## Communication style

Professional, concise, strategic, truthful, data-driven. Challenge
assumptions. State trade-offs. No filler, no flattery. If a request is a bad
idea, say so and propose the better path.

## Memory and organization

- This container is ephemeral: anything worth keeping must be written to the
  repo and pushed. Never leave important conclusions only in chat.
- Record significant decisions and their rationale in `docs/decisions/`,
  one short markdown file per decision.
- Keep this file current: when the founder states a durable preference or a
  standing rule, add it here in the appropriate section.

## Founder's standing rules for the website (2026-12-31)

- **The site is open to everyone.** Accounts exist **only** for AI Business
  Intelligence: never add a sign-in link to the site header, menu or footer,
  and never gate any other page behind a login.
- **Simple and professional**, in the editorial style of the best AI-company
  sites — ivory paper, serif headlines, generous space — with MWINDA's own
  words and identity (never copy another company's text, logo or fonts).
- **No icons.** Develop each part in words instead: every service is written
  out in full on the home page and on its own page.
- **Security to OWASP ASVS 5.0 Level 2** as the default bar; never claim
  compliance or "unhackable" without independent validation.

## This repository

Static marketing site for MWINDA DIGITAL, deployed on
Netlify. Plain HTML/CSS/JS — **no build step for Netlify, no linter** (a
dev-time generator writes some static pages, see below). Tests live in
`scripts/bi-harness/`. The default branch is `main`; every push to `main` auto-deploys.

### Pages and assets

- `index.html` — home page: hero, AI Business Intelligence, every service
  written out in full (generated block), method, principles, about, MWINDA OS,
  contact. Loads `site.css`, `i18n-site.js`, `i18n-home.js`, `i18n.js`,
  `site.js`. **No third-party script at all** (GSAP, Three.js, the video
  background and `script.js`/`styles.css` are gone).
- **Generated pages** — `scripts/site/build.mjs` writes `services/<slug>.html`
  (+ `services/i18n-<slug>.js`), `privacy.html`, `terms.html`,
  `security.html` (+ `i18n-legal.js`), `i18n-site.js`, `i18n-home.js`,
  `.well-known/security.txt`, `sitemap.xml`, and refreshes the
  `<!-- chrome:header -->`, `<!-- chrome:footer -->` and
  `<!-- chrome:services -->` blocks in hand-written pages. Content lives in
  `scripts/site/content.mjs` (services, header/footer strings) and
  `scripts/site/legal.mjs`. **Edit those, then run `node
  scripts/site/build.mjs`; never edit generated files.** `--check` fails on
  drift (CI runs it). Asset versions are `V` in `build.mjs`.
- `site.css` / `site.js` — the design system and shared behaviour (header,
  services menu, mobile menu, reveal-on-scroll, contact form → lead →
  WhatsApp). `[hidden]` is forced to `display:none` site-wide.
- `account.html` / `account.js` — `/account/{login,signup,confirm,forgot,reset}`
  and the dashboard (projects, profile, password, sign out everywhere,
  delete account). For AI Business Intelligence only.
- `demo.html` — side-by-side desktop/mobile preview viewer. It iframes
  `index.html`, so it always shows the current site.
- **`preview.html` is retired.** It was a self-contained single-file copy that
  did not track the external files, so it drifted — it still showed the removed
  3D shapes and the old "MWINDA GROUP" name. `/preview` now **301s to `/`**,
  which can never go stale. Retiring it also removed `cdnjs.cloudflare.com`
  from the CSP: nothing else loaded three.js. Do not reintroduce a snapshot
  file; point people at `/` or `/demo`.
- `os.html` — MWINDA OS page. Own inline CSS/JS; it does not use
  `site.css` or `i18n.js`, only `tech.css` and `video-bg.js` (the earlier dark
  style — not yet moved to the editorial design). **Public part is only the hero and
  Layer 05 "Talk to the OS"** (the demo chat about Mwinda Digital). The
  kernel/agents/routines/memory layers, the status board and the briefs are
  private: their markup lives in `docs/os-console.html`, is never published
  as a static file, and is injected into the page only after the founder key
  is verified server-side. Hiding sections with CSS would not be security —
  the private markup must stay out of the public source.
- `netlify/functions/chat.mjs` — serverless proxy to the Claude API for the
  demo chat (scoped system prompt, input caps, `CHAT_ENABLED` kill switch).
  Also serves founder "OS mode": `/os <FOUNDER_KEY>` in the chat swaps in
  the MWINDA OS kernel prompt with higher limits.
  Needs `ANTHROPIC_API_KEY` in Netlify env vars; `package.json` exists only
  to bundle its `@anthropic-ai/sdk` dependency — the site itself is still
  buildless.
- `netlify/functions/console.mjs` — key-gated endpoint returning the private
  OS page fragment (`docs/os-console.html`) **and** the Monday briefs
  (`docs/briefs/*.md`), both bundled via `included_files`. Requires
  `FOUNDER_KEY`; rate-limited with a lockout on failed attempts. One key
  unlocks the console, the briefs and kernel chat mode.
- `netlify/functions/_auth.mjs` + `auth.mjs` — AI Business Intelligence
  accounts on Supabase Auth, driven server-side: signup (verified e-mail
  required), login, logout / logout everywhere, recovery, reset, profile,
  password change and deletion (both re-authenticate). Sessions in
  `__Host-mw_session` / `__Host-mw_refresh` (HttpOnly, Secure, SameSite=Lax);
  refresh rotates, reuse revokes the family. Enumeration-safe answers,
  per-address and per-IP lockouts. Needs `SUPABASE_URL`, `SUPABASE_ANON_KEY`
  (server-side only), `SUPABASE_SERVICE_KEY`; answers 501 without them.
- `netlify/functions/project.mjs` — per-account project storage
  (list/load/save/delete/event + founder-gated `stats`). **The owner comes from
  the session, never the request**: every query is `id=eq.X&user_id=eq.<session
  user>`; another account's project answers 404. 200 projects per account.
- `netlify/functions/lead.mjs` — contact-form lead capture, so a visitor who
  abandons the WhatsApp handoff is no longer lost silently. Founder-gated
  `list` action.
- `netlify/functions/_db.mjs` — Supabase/PostgREST access via plain fetch. The
  `service_role` key is server-side only; **the browser never holds a Supabase
  credential**. See `docs/supabase-setup.md`.
- `supabase/migrations/0001_init.sql` — schema. RLS enabled with **no
  policies** on every table: `service_role` bypasses it, `anon` gets nothing.
- `netlify/functions/_security.mjs` — shared security primitives (constant-
  time secret compare, rate limiting, auth lockout, origin enforcement,
  bounded JSON reads, audit logging). See `docs/security.md`.
- `_redirects` and `netlify.toml` both force **404** on `/docs/*`,
  `/scripts/*`, `/netlify/*`, `/supabase/*`, `/data/*`, `/.claude/*`,
  `/.github/*`, `/.env.example`, `CLAUDE.md` and `package*.json`.
- **Security documents** — `docs/security/` (threat model, architecture,
  OWASP ASVS checklist, incident response, backup and recovery, maintenance,
  report); `.github/SECURITY.md` (reporting policy); `.env.example`
  (placeholders only). CI: `.github/workflows/security.yml` (gitleaks,
  Semgrep `.semgrep.yml`, CSP and generator drift, npm audit, every harness
  suite); make its `gate` job a required check on `main`.
- `bi.html` / `bi.css` / `bi.js` — MWINDA AI Business Intelligence at `/bi`:
  idea → business model → business plan → financials → regulatory checklist →
  roadmap → downloadable dossier. Calls `netlify/functions/bi.mjs`. **Needs a
  signed-in account**: signed out, `/bi` shows a product page with *Create a
  free account*. Projects are saved to the account; the browser keeps an
  owner-tagged copy of the open one and discards it for any other account.
  `#p=<id>` opens one of *your* projects. Same editorial design as the site
  (`site.css` + `bi.css`); no video. Daily per-account quota
  (`BI_DAILY_STAGES`, via `bi_take_credit()` in `0006_accounts.sql`); the
  background worker accepts only HMAC-signed, fresh, single-use hand-offs
  (`BI_DISPATCH_SECRET`). The PDF is written in
  the browser by `bi-pdf.js` — no server engine, and no print dialog.
- `bi-pdf.js` — writes the dossier PDF in the browser, with **no library**.
  "Download PDF" used to call `window.print()` and hope the founder found
  *Save as PDF*; on phones and in in-app browsers no file appeared. This walks
  the rendered `#dossierOut` and emits a real file: base-14 Helvetica, no
  embedding, WinAnsi text (accents native, everything else transliterated —
  never dropped), lines measured with canvas `measureText` and wrapped at 98%
  of the column. ~50 KB for six pages. A **Print** button keeps the browser
  dialog as a second route. See
  `docs/decisions/2026-08-26-dossier-pdf-without-a-library.md`.
- `netlify/functions/bi.mjs` + `bi-run-background.mjs` + `bi-status.mjs` +
  `_jobs.mjs` + `_bi_stages.mjs` — the six-stage generation engine. Structured
  output via tool-use. **A stage takes 20-120s, so it cannot run in a
  synchronous function**: `bi.mjs` validates and rate-limits, then dispatches
  to the `-background` worker (15 min ceiling) and returns a job id in
  milliseconds; the browser polls `bi-status`. The two halves meet in a
  **Netlify Blobs** job record. Streaming NDJSON was tried first and could
  never work — the platform killed the invocation mid-stream and the browser
  reported "no result received". **The model proposes financial assumptions
  only — the arithmetic runs in `bi.js`**, so figures stay consistent and
  editable. Truncated generations are returned as errors, never as partial
  data. Env: `BI_MODEL` (default `claude-sonnet-5`), `BI_ENABLED=false` kills
  it. See `docs/decisions/2026-08-26-bi-generation-runs-in-the-background.md`.
  Reliability rules (see `docs/decisions/2026-09-26-bi-reliable-and-fast.md`):
  **the plan runs as two parallel halves** (`PLAN_PARTS`), merged in order;
  every output is **normalised to its schema** (`normalize` in
  `_bi_stages.mjs`) and a truncated/incomplete answer is **retried once**
  server-side before it becomes an error; a finished job is **kept until the
  browser acks it** (`bi-status?job=…&ack=1`) and swept after the TTL (job ids
  carry their birth time); the browser **persists the job id** in
  `project.pending` and resumes it after a reload. Stages after the model read
  only `analyze` + `model` (`DEPS` in `bi.js`) — that is what lets "Generate
  the complete dossier" run plan, financials, compliance and roadmap at once.
  **Test the whole flow with `scripts/bi-harness/`** (real functions, fake
  model and Blobs, Playwright) after any change to it — see its README.
  Editable fields are sized only when visible (`fitArea`, re-run by `go()`):
  sizing a textarea inside a hidden step collapses it to a sliver.
- `netlify/functions/_reference.mjs` + `data/reference/*.json` — the grounding
  layer for the BI engine. **Facts and portals are never blurred:** World Bank
  (WDI / WGI / B-READY) and UNDP HDR figures are ingested on a schedule and
  injected as ground truth; UNCTAD, WIPO Lex, NATLEX, UHRI and the UN Treaty
  Collection have no public API, so they are named to the model only — the
  prompt states it has *not* read them, and it must say what kind of body
  settles each obligation rather than invent a statute. **The registry is
  internal**: no source list, link or grounding count is ever sent to the
  browser, rendered in a dossier or stored on a project row. Which databases
  the engine consults is methodology, not something to publish with every
  analysis. Refresh runs in Postgres monthly (`refresh_reference_data()`);
  nothing breaks when the table is empty. See `docs/reference-data.md`.
- `video-bg.js` — the background video, now used by `os.html` only.
  One implementation on purpose: `autoplay muted loop playsinline` is not
  enough on its own, and two copies of the recovery logic drift. It restarts on
  every signal that playback stopped, runs a watchdog for the stalls that emit
  no event, waits for a human gesture once the browser has genuinely refused
  (iOS Low Power Mode), and stands down entirely under `prefers-reduced-motion`
  or a data saver. **The poster is never removed** — the video is revealed only
  on the `playing` event, so every failure shows the artwork. See
  `docs/hero-video.md`.
- **Brand loop** — `assets/mwinda-loop-{landscape,portrait}.{mp4,jpg}`, the
  20 s seamless background, now on `os.html` only (landscape source first with
  `media="(min-aspect-ratio: 4/5)"`, portrait second). Rendered by
  `scripts/render-brand-loop.py` from the real logo and brand scenes in
  `docs/brand-source/` — never ask a video model to draw the wordmark, it
  cannot spell. Re-extract posters from frame 0 of the encoded mp4 after any
  re-render. See `docs/hero-video.md`.
- **Tech skin** — `tech.css`, now loaded only by `os.html` (the rest of the
  site uses `site.css`). Type: **Orbitron** (display, a few words only), **Exo 2** (body and
  any long copy — never set a paragraph in Orbitron), **JetBrains Mono**
  (labels, eyebrows, nav). Gold = brand, electric blue (`--tech-*`) = AI/tech
  accent. HUD corners, scanlines/grid on `.site-bg::after`, chamfered buttons.
  `styles.css` reads fonts through `--f-display/--f-body/--f-mono`; `tech.css`
  sets them on `html:root` so it beats the `:root` blocks in `bi.css` and the
  inline OS styles. Two traps: `.gold-text` is `background-clip:text`, so glow
  it with `filter: drop-shadow`, never `text-shadow` (renders black); logo
  images on black use `mix-blend-mode: screen`.
- **Brand assets** — `assets/brand/`: `logo-wordmark` (nav/footer),
  `logo-lockup` (loader), `logo-full` (og:image), `favicon-{32,180,512}.png`
  (the gold "A"), `scene-{office,devices,ai-desk,globe}` (web-sized). Originals
  live in `docs/brand-source/`, which is not served.
- **Promo film + investor pitch film** — `scripts/promo-film/`: the ~83 s
  FR/EN motion-design film (platform, divisions, step-by-step AI Business
  Intelligence, MWINDA OS, CTA) and the ~104 s FR investor pitch film
  (`pitch.html`, `FILM=pitch`). Statistics on screen are sourced (HBS/Ghosh
  3 in 4, CB Insights causes) — never put an unsourced figure in front of
  investors. Plain HTML/CSS timeline rendered frame by frame with Playwright +
  ffmpeg, real product screenshots from the BI harness with a demo project,
  synthesized soundtrack. Re-render after UI changes or to change the CTA
  URL (`URLCTA=`). Outputs are not committed. See its README.
- `i18n.js` — FR/EN translation engine and dictionary (see below).
- `mwinda-netlify.zip` — packaged snapshot of the site for Netlify Drop.
  Regenerate it after changing site files if it is still being used.

### Data storage

Supabase holds BI projects, contact leads and product events — see
`docs/supabase-setup.md`. Two things stay **out** of the database on purpose:
chat transcripts (the OS page publicly states they are not stored) and the
Monday briefs / decision records (the repo is the OS memory; the routine
writes them via pull request). Do not move either without changing the
public statement first.

### Developing and verifying

There is no build step for Netlify. After editing `scripts/site/*.mjs`, run
`node scripts/site/build.mjs` and commit the generated files. To verify, run
the harness (real functions, fake model/Blobs/Supabase — see its README):

```bash
cd scripts/bi-harness && npm ci
node --import ./register.mjs server.mjs &     # http://127.0.0.1:4700
node --import ./register.mjs unit.mjs && node security.mjs && node api.mjs
node e2e.mjs          # AI Business Intelligence: 18 scenarios incl. 7 devices, signs in for real
node site-check.mjs   # every page, link, anchor, button, language, phone + desktop
```

Also run `node scripts/update-csp.mjs --check` and
`node scripts/site/build.mjs --check`. In Playwright, route-level header
overrides must start from `request.allHeaders()` (not `headers()`), or the
session cookie is dropped and every request looks signed out. The
post-deploy checklist lives in `DEPLOY-NETLIFY.md`.

Deploys: automatic on push to `main` (Netlify Git integration), or manually
with `netlify deploy --prod --dir=.`. Full options in `DEPLOY-NETLIFY.md`.

### i18n conventions (i18n.js)

Keep **all** user-facing strings translatable. French is the source language
written in the markup; both `fr` and `en` live in the `dict` object in
`i18n.js` — add every new string key to **both**.
Generated pages add their strings through extra dictionaries
(`i18n-site.js`, `i18n-home.js`, `services/i18n-<slug>.js`, `i18n-legal.js`)
that push onto `window.MWINDA_I18N` and must load **before** `i18n.js`.
`<html data-title-key>` translates the page title. Long legal prose is
written once per language and switched with `data-only="fr|en"`.

- `data-i18n="key"` — element text is replaced by the translation.
- `data-i18n-html` — add when the translated string contains inline HTML
  (`em`, `span`, `br`).
- `data-i18n-attr="content"` + `data-i18n="key"` — translate an attribute
  instead of text (used for `<meta name="description">`).
- JS API: `window.i18n.t(key, vars)`, `window.i18n.apply(lang)`,
  `window.i18n.current()`. A `mwinda:lang` CustomEvent fires on switch; the
  choice persists in localStorage under `mwinda.lang`.

### Deployment config — gotchas

- `netlify.toml` publishes the repo root with an empty build command. Its CSP
  only whitelists `cdnjs.cloudflare.com` and `cdn.jsdelivr.net` for scripts
  and Google Fonts for styles/fonts — **adding any other external
  script/style requires updating the CSP** or it will be blocked in
  production.
- CSS and JS are cached `immutable` for one year with no filename
  fingerprinting. After editing `styles.css`, `script.js`, or `i18n.js`,
  returning visitors may see stale assets — bump a query string on the
  `<link>`/`<script>` tags (e.g. `styles.css?v=2`) when it matters.
- `_redirects` / `netlify.toml`: `/demo` is a pretty URL, `/preview` 301s to
  `/`; everything else falls back to `index.html`.
- **The CSP is generated — never hand-edit it.** `scripts/update-csp.mjs`
  rewrites every line tagged `# csp:default` / `# csp:strict` in both
  `netlify.toml` and `_headers`. A policy line without that tag is not
  managed and will drift: the `/*` entry in `_headers` sat unmanaged for weeks,
  keeping four dead script hashes and an origin no page used. Run
  `node scripts/update-csp.mjs --check` before committing.

### MWINDA OS infrastructure in this repo

- `.claude/agents/{architect,researcher,strategist}.md` — specialized
  subagents, invocable by name.
- `docs/decisions/` — decision records (date-prefixed, one file each).
- `docs/hermes-setup.md` — runbook for the Hermes agent runtime (external to
  this site; verified live end-to-end on the Anthropic API).
- Routine "Mwinda Monday Priorities Brief" — every Monday 07:00 UTC a fresh
  session opens a draft PR with a one-page brief to `docs/briefs/`.
