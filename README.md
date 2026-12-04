# LES ÉLITES PUBLISHING HOUSE — The House of Knowledge

Cinematic, scroll-driven site for the publishing house. Static HTML/CSS/JS,
Netlify functions, Supabase for submissions, two AI agents on manuscripts. **No build step on the host.**

## What is here

| Path | Role |
|---|---|
| `index.html` | The experience: 5 scenes (Parvis → Hall → Bibliothèque → Atelier → Observatoire) + contact |
| `experience.js` | Scroll camera: reads native scroll, drives video time, cross-fades, reveals, `--p` |
| `ui.js` | Menu, classic/motion toggles, CSS-3D shelf, book/author/collection panels (`<dialog>`) |
| `forms.js` | Contact + manuscript forms (3-step signed upload) |
| `i18n.js` | FR (source, default) / EN |
| `data/catalog.js` | **Single source of truth** for books, authors, collections, services |
| `catalogue.html`, `livres/*`, `auteurs/*`, `sitemap.xml` | **Generated** by `scripts/build-pages.mjs` — do not hand-edit |
| `manuscrit.html`, `confidentialite.html` | Manuscript portal, privacy notice |
| `netlify/functions/submit.mjs` | `/api/submit` — validation, rate limit, signed upload, notification |
| `supabase/migrations/0001_init.sql` | Tables (RLS on, no policies), private bucket, status audit trigger |
| `netlify/functions/_agents.mjs` | AI agents core: text extraction, Claude editing, Manus cover brief, Resend delivery |
| `netlify/functions/ai-agents-background.mjs` | Worker (15 min): starts the Manus task, edits the manuscript chunk by chunk, hands over to a fresh run near the limit |
| `netlify/functions/ai-agents-poll.mjs` | Scheduled every 10 min: collects Manus files, resumes stalled runs, sends the e-mail once both agents are final |
| `supabase/migrations/0002_ai_agents.sql` | `ai_jobs` table, `ai_consent` column, private `ai-deliverables` bucket |
| `scripts/agents-test.mjs` | End-to-end test of the agents: real functions, fake Supabase/Claude/Manus/Resend |
| `scripts/prepare-media.sh` | Downloads the Higgsfield clips and encodes them as seamless boomerang loops |
| `scripts/smoke-test.mjs` | Playwright test of the whole experience (run before every deploy) |
| `docs/higgsfield-production.md` | Shot list, prompts, job ids, continuity rules |

## Commands

```bash
node scripts/build-pages.mjs          # after editing data/catalog.js
node scripts/build-pages.mjs --check  # fails if generated pages are stale
bash scripts/prepare-media.sh         # fetch + encode the 5 scene clips → media/
bash scripts/package-netlify.sh       # → dist/les-elites-netlify.zip for Netlify Drop
node scripts/agents-test.mjs          # AI agents pipeline (no key, no network)
node scripts/smoke-test.mjs           # browser test (SHOTS=dir for screenshots,
                                      #   MEDIA_DIR=dir to test with real clips)
python3 -m http.server 8080           # local preview (forms answer 501 locally)
```

## Rules this codebase keeps

1. **Nothing invented.** Every fact in `data/catalog.js` is read off an official
   cover or poster. Unknown = `null`, and the UI hides it. No price, no buy
   link, no bio, no service is shown until the house confirms it.
2. **No fake features.** No cart without a payment provider; "Demander ce
   livre" goes to the real contact form. A form whose backend is not configured
   says so (HTTP 501) instead of faking success.
3. **The experience is never required.** "Passer l'expérience" shows the same
   content as a normal page. Reduced motion, Save-Data and no-JS all get the
   full content. Each scene degrades video → poster → CSS-painted architecture,
   so a missing file is never a black screen.
4. **No scroll hijacking.** The page scrolls natively; JS only reads it.
5. **The browser never holds a Supabase credential.** Manuscripts go to a
   private bucket via a single-use signed URL issued by the function.

## Deploy (own Netlify site)

1. New Netlify site from this repo (no base directory: the repo root is the site).
2. Supabase: run `supabase/migrations/0001_init.sql`, then `0002_ai_agents.sql`. Enable MFA on every team
   account (Studio is the admin for v1 — see below).
3. Run `supabase/migrations/0004_security.sql` too (security engine).
4. Netlify env vars: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SECURITY_SECRET` (random, ≥ 32 chars).
   Optional e-mail alerts: `RESEND_API_KEY`, `NOTIFY_TO`, `NOTIFY_FROM`.
4. In `netlify.toml`, replace `https://*.supabase.co` in `connect-src` with the
   exact project host.
5. `bash scripts/prepare-media.sh`, commit `media/`, deploy, run the smoke test
   against the preview.

## AI agents on submitted manuscripts

When a manuscript upload completes, the house receives it by e-mail at once
(file attached ≤ 15 MB), and two agents start on their own; **one more
e-mail** reaches `leselitespublishinghouse@gmail.com` when both are finished.
The form shows no AI box (founder decision); the privacy notice discloses the
processing and an explicit opt-out is honoured:

| Agent | Engine | Delivers |
|---|---|---|
| Editing | Claude (`EDIT_MODEL`, default `claude-opus-5-5`), chunk by chunk, structured output | `manuscrit-corrige.docx` (full corrected text) + `rapport-editorial.docx` (assessment, recommendations, list of significant changes) |
| Cover design | Manus API v2 (`task.create` with the manuscript + house logo attached) | front cover PNG, full wrap PDF with spine, back-cover text, variants — whatever Manus returns, copied to private storage |

Files ≤ 25 MB total are attached; every file is also linked (signed URL, 7
days). Editing reads DOCX and PDF; other formats are skipped and the e-mail
says why. A refused or shortened chunk keeps the original text and is flagged.
Everything AI-produced is a **draft for the editorial team**, said in the e-mail.

**Netlify env vars** (Git-connected site only: Netlify Drop has no functions):

| Variable | Required | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes (editing) | console.anthropic.com |
| `MANUS_API_KEY` | yes (cover) | Manus → API integration. **Regenerate the key pasted in chat** |
| `RESEND_API_KEY` | yes (e-mail) | resend.com — create the account **with leselitespublishinghouse@gmail.com**, so the test sender `onboarding@resend.dev` may write to it; verify a domain later and set `NOTIFY_FROM` |
| `AGENTS_SECRET` | yes | random, ≥ 24 chars (`openssl rand -hex 32`); authenticates function → worker calls |
| `AGENTS_NOTIFY_TO` | no | default `leselitespublishinghouse@gmail.com` |
| `AGENTS_ENABLED` | no | `false` = kill switch |
| `AGENTS_DAILY_MAX` | no | default 10 manuscripts/day sent to AI (cost cap); beyond, the house is told |
| `AGENTS_MAX_WORDS` | no | default 250 000 |
| `EDIT_MODEL`, `MANUS_PROFILE` | no | model / Manus agent profile overrides |
| `SECURITY_SECRET` | **yes** | ≥ 32 random chars (`openssl rand -base64 48`): master key for IP pseudonyms and challenges — `docs/security.md` |
| `SECURITY_NOTIFY_TO` | no | security alerts and weekly digest (default: the house mailbox) |
| `MANUS_FILE_HOSTS` | recommended | comma list of hosts Manus files may be downloaded from (closes DNS rebinding); see `egress` events for the hosts in use |
| `MANUS_LINK_HOSTS` | no | hosts allowed for the Manus task link in e-mails (default `manus.im,manus.ai`) |
| `SECURITY_POW_BITS` | no | proof-of-work difficulty for elevated-risk visitors (default 14 ≈ 1-2 s) |
| `ALLOWED_ORIGINS` | no | extra https origins allowed to POST (the site's own host is always allowed) |

Step-by-step setup (Supabase, Resend, Anthropic, Manus, Netlify) and the
Make alternative: `docs/setup-email-and-agents.md`. Optional Make hand-off:
`MAKE_WEBHOOK_URL` (+ `MAKE_WEBHOOK_SECRET`) receives every manuscript as JSON.

No Gmail password is used anywhere: sending goes through Resend's API.
Genspark is not wired: it publishes no official API documentation we could
verify (see `docs/decisions/2026-11-28-les-elites-ai-agents.md`).

## Administration (v1)

Supabase Studio, behind MFA: `manuscript_submissions` (change `status`:
received → in_review → more_info → decision_sent; every change is logged to
`submission_events` by trigger), `contact_messages`, the private `manuscripts`
bucket. Catalogue edits: `data/catalog.js` + `build-pages.mjs` (a pull request
is the approval step and the history). A custom admin UI is deliberately
deferred — see `docs/decisions/2026-10-31-les-elites-architecture.md`.

## Open items the house must supply

- Contact e-mail / WhatsApp / address, legal entity for the privacy notice
- Sales channel per book (URL + price), formats, descriptions
- Author bios and photos (only Lessa Annette Kuedituka has a photo, from the launch poster)
- A flat front cover for *Biblical Business and Entrepreneurship Model* (current image is a lifestyle photo)
- Which editorial services are actually sold (only "Publication" is confirmed)
- Science-in-our-languages programme: titles and availability per language
- Access to https://leselitespublishinghouse.com for the content audit (blocked from the build sandbox)
