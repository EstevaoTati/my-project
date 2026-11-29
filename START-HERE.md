# LES ÉLITES — start here

This folder is the complete site: pages, videos, `netlify.toml`, the server
functions (manuscript upload, e-mails, the two AI agents), the Supabase SQL files
and the guides.

## Deploy (keeps your domain leselitespublishinghouse.com)

1. Install **Node.js 20 or newer** from nodejs.org (once).
2. Double-click:
   - Windows: **`deploy-windows.bat`**
   - Mac: **`deploy-mac.command`** (the first time: right-click → Open)
3. When it asks to link, choose **Search by full or partial site name** and pick the site that serves leselitespublishinghouse.com.
4. At the end, the list must show the functions `submit`, `ai-agents-background` and `ai-agents-poll`.

**Do not drag this folder onto Netlify Drop.** Drop publishes the pages only:
it ignores `netlify.toml` and the functions, so nothing would be received or e-mailed.

## Before the first deploy

The Netlify environment variables must be set (Site configuration → Environment variables):
`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `IP_SALT`, `RESEND_API_KEY`, `ANTHROPIC_API_KEY`,
`MANUS_API_KEY`, `AGENTS_SECRET`, and for the editorial dashboard `EDITORIAL_SECRET`,
`DASHBOARD_ADMIN_EMAIL`, `DASHBOARD_ADMIN_PASSWORD`. Run `supabase/migrations/0003_journey_and_dashboard.sql`
once in Supabase. The full list and how to get each value is in `SETUP-GUIDE.md`.
After you change a variable, deploy again.

## Test

Submit a short .docx at /manuscrit.html. E-mail 1 (the manuscript) reaches
leselitespublishinghouse@gmail.com within a minute. E-mail 2 (corrected text, report, cover)
arrives within 10–60 minutes. Troubleshooting: `SETUP-GUIDE.md`, step 7.

## What is in here

| Path | What it is |
|---|---|
| `index.html`, `*.html`, `livres/`, `auteurs/`, `media/`, `assets/` | the site |
| `netlify.toml` | Netlify settings: functions folder, security headers, redirects |
| `netlify/functions/` | upload + e-mails (`submit`), AI agents (`ai-agents-*`) |
| `supabase/migrations/` | the two SQL files to run once in Supabase |
| `SETUP-GUIDE.md`, `LISEZ-MOI-AGENTS.md` | setup guide (EN), agents guide (FR) |
