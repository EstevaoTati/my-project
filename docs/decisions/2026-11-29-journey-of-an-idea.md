# LES ÉLITES — "The Journey of an Idea": the 7-chapter journey, the 6-step submission, the editorial dashboard

**Date:** 2026-11-29 · founder brief + choices

## Founder choices (asked before building)

- **Identity:** blue & white, Public Sans, no gold. The brief's ivory/champagne
  palette was "subject to the official identity", so yesterday's decision holds.
- **Video:** "just vibe motion". The motion is built in code: kinetic type, a
  CSS-3D book that opens, a manuscript that goes through 9 transformations, a
  sheet that unfolds. The 5 existing series-A clips are reused, and **no new
  Higgsfield generation** was made.
- **Stack:** kept. That means plain HTML/CSS/JS, the existing scroll engine
  (no GSAP, no Three.js) and Netlify functions. The brief recommended a
  Next.js rewrite. It would have re-tested everything that already works (the
  upload, the e-mails, the agents) for no visible gain.
- **Delivery:** everything at once, the dashboard included.

## What was built

1. **Home = 7 chapters.** Each chapter sets its scene (`data-scene`), and two
   chapters share the dark "void".
   - 01 · The Awakening: the book emerges, opens with the scroll, and the
     three verbs land.
   - 02 · Enter the House, in two stages.
   - 03 · The Four Pillars, pinned, one at a time.
   - 04 · A Generation of Influence: kinetic typography, **no portraits**
     (no authorised photos exist).
   - 05 · The Library: the 3D shelf with the real covers, then the featured
     book with its real Amazon link.
   - 06 · The Editorial Transformation: one manuscript and the 9 services.
     ISBN appears as a blank form (no fake number), and distribution as a
     globe (no invented places).
   - 07 · Your Story Begins Here: the sheet unfolds.

   All the copy is the house's own, from `content.js`. No portrait, statistic
   or testimonial was invented.
2. **6-step submission:**
   - Steps: author, project, editorial needs, upload (drag & drop, real
     XHR progress, one retry), review, consent.
   - The author must confirm they are authorised to submit.
   - The confirmation appears only after the backend confirms receipt, with
     the reference.
   - The author gets a confirmation e-mail once Resend has a verified domain.
   - The 5-business-day reply time is kept.
3. **Editorial dashboard** at `/editorial`:
   - Roles: admin / editor / reviewer.
   - Accounts: scrypt passwords and HMAC-signed HttpOnly cookies, plus a
     lockout and a CSRF header.
   - Manuscripts are downloaded only through 60-second signed links.
   - Editors can set statuses (submitted → … → published), assign reviewers,
     write internal notes and message authors.
   - Catalogue edits are committed to `data/overrides.json`, and the site is
     regenerated on deploy.
   - There is a team page and an audit log.

## Honest limits

- Migration `0003` must be run once in the house's Supabase. Until then, the
  dashboard answers "not configured" and the new answers are kept inside the
  message, so nothing is lost.
- Catalogue editing needs a GitHub token (`GITHUB_TOKEN`).
- Uploaded manuscripts are **not malware-scanned**. Supabase Storage has no
  scanner, and adding one (ClamAV, VirusTotal) is a separate service decision.
  Files are only ever downloaded by the team through short-lived links, are
  type- and size-checked, and are never public.
- Performance was measured in the lab, not on real visitors:
  - desktop: LCP 0.5 s, CLS 0.084;
  - throttled phone (simulated slow network, CPU ÷4): LCP 1.3 s, CLS 0.088.

## Verification

- `scripts/agents-test.mjs`: the wizard's answers, the authorisation, the
  database without 0003, and the author confirmation, on top of the agents.
- `scripts/editorial-test.mjs`: 38 checks covering roles, sessions, CSRF,
  lockout, signed downloads, the audit log and catalogue commits.
- `scripts/smoke-test.mjs`: 92 checks, all 7 chapters, every wizard step,
  phone overflow, classic mode, reduced motion and no JS.
