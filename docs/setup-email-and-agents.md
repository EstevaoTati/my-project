# Setup guide — manuscripts by e-mail + the two AI agents

Two ways to run it. **Option 1 is built, tested and recommended.** Option 2
(Make) is documented for completeness, with its limits stated plainly.

| | Option 1 — built into the site | Option 2 — Make (make.com) |
|---|---|---|
| Manuscript e-mailed to the house | Resend (file attached ≤ 15 MB + 7-day link) | Gmail module in Make |
| Editing agent | Claude, whole book, chunked, report | No verified Genspark API; Claude module only for short texts |
| Cover agent | Manus API, collected automatically | Manus API via HTTP modules + a polling scenario |
| Tested | yes (`scripts/agents-test.mjs`) | built by hand in Make, not testable here |
| Monthly cost besides AI usage | Resend free tier | Make subscription (operations + file-size limits) |

---

## 0. Before anything: rotate the leaked credentials

The Gmail password and the Genspark and Manus keys were pasted in a chat.

1. **Gmail** (leselitespublishinghouse@gmail.com): change the password, turn on 2-Step Verification.
2. **Manus**: in the API settings, revoke the old key and create a new one.
3. **Genspark**: revoke the old key.

No password is needed anywhere below.

---

## Option 1 — built in (recommended)

### 1. Supabase (database + private file storage) — 10 min

1. https://supabase.com → New project (region close to your authors, e.g. US East). Keep the database password somewhere safe.
2. **SQL Editor** → paste and run `supabase/migrations/0001_init.sql`, then `0002_ai_agents.sql`, then `0003_journey_and_dashboard.sql` (the 6-step form's answers and the editorial dashboard).
   These create the tables and the two **private** buckets (`manuscripts`, `ai-deliverables`).
3. **Project Settings → API**: copy
   - **Project URL** → `SUPABASE_URL`
   - **service_role** key (secret, never in the browser) → `SUPABASE_SERVICE_KEY`
4. Enable MFA on the Supabase account (Studio is the back office for submissions).

### 2. Resend (sending the e-mails) — 5 min

1. https://resend.com → sign up **with leselitespublishinghouse@gmail.com**.
   Until a domain is verified, Resend's test sender `onboarding@resend.dev` can
   only deliver to the account owner's address, and that is exactly the
   house inbox, so it works on day one.
2. **API Keys → Create API key**, permission *Sending access* → `RESEND_API_KEY`.
3. Later (recommended, to send from your own name and reach any address):
   **Domains → Add domain** `leselitespublishinghouse.com`, add the DNS
   records it shows (SPF, DKIM) at your domain registrar, wait for *Verified*,
   then set `NOTIFY_FROM` = `LES ÉLITES <manuscrits@leselitespublishinghouse.com>`.

### 3. Anthropic (editing agent) — 5 min

1. https://console.anthropic.com → Billing: add credit.
   Set a **monthly spend limit** in Settings → Limits.
2. **API Keys → Create key** → `ANTHROPIC_API_KEY`.

### 4. Manus (cover agent) — 2 min

Use the **new** key from step 0 → `MANUS_API_KEY`. Keep credits on the account.

### 5. Netlify — deploy *with functions*

Netlify Drop (drag-and-drop) publishes static files only. With Drop, the forms
cannot upload, nothing is e-mailed automatically, and no agent runs. Use either:

- **Git (best):** Netlify → Add new site → Import from GitHub → the
  `les-elites-publishing-house` repository (or `EstevaoTati/my-project`, base
  directory `clients/les-elites`). Every push then redeploys by itself.
- **CLI, keeping your current site and domain:**
  1. Unzip `les-elites-netlify-complet.zip` and open a terminal in `les-elites/`.
  2. Run:
     ```bash
     npm install
     npx netlify-cli login
     npx netlify-cli link          # choose the site that serves leselitespublishinghouse.com
     npx netlify-cli deploy --build --prod
     ```

### 6. Netlify environment variables

Site configuration → **Environment variables** → Add:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | from step 1 |
| `SUPABASE_SERVICE_KEY` | from step 1 (secret) |
| `IP_SALT` | any long random text |
| `RESEND_API_KEY` | from step 2 |
| `ANTHROPIC_API_KEY` | from step 3 |
| `MANUS_API_KEY` | from step 4 |
| `AGENTS_SECRET` | random, ≥ 24 characters (e.g. `openssl rand -hex 32`) |
| optional `NOTIFY_FROM` | once the domain is verified in Resend |
| optional `AGENTS_DAILY_MAX` | manuscripts per day sent to the AI (default 10) |

The inbox defaults to leselitespublishinghouse@gmail.com. `NOTIFY_TO` and
`AGENTS_NOTIFY_TO` only override it.

Then **redeploy**: variables apply on the next deploy.

Optional hardening: in `netlify.toml`, replace `https://*.supabase.co` in
`connect-src` with your exact project host.

### 7. Test (5 min)

1. Open `/manuscrit.html`, submit a short **.docx** (2–3 pages).
2. **E-mail 1**, within a minute: "Manuscrit MS-… — <title>". It has the file
   attached and a 7-day link, and Reply goes to the author.
3. **E-mail 2**, after 10–60 min: "Agents IA — MS-…". It contains:
   - `manuscrit-corrige.docx` and `rapport-editorial.docx`;
   - the cover files;
   - a link to the Manus task.
4. If something is missing:
   - Netlify → **Logs → Functions**: `submit`, `ai-agents-background`, `ai-agents-poll`.
   - Supabase → Table editor: `manuscript_submissions`, `ai_jobs` (the status of each agent and the error text).

| Symptom | Cause |
|---|---|
| Form says the service is not switched on | Site deployed with Drop, or Supabase variables missing |
| No e-mail 1 | `RESEND_API_KEY` missing, or the Resend account is not owned by the house Gmail |
| E-mail 1 but never e-mail 2 | `AGENTS_SECRET` missing, `AGENTS_ENABLED=false`, or the daily cap was reached; see the `ai_jobs` row |
| Editing "skipped" | File is not DOCX/PDF, or is a scanned PDF; ask the author for a DOCX |
| Cover "failed" after 6 h | Open the Manus task from the e-mail and finish it there |

### 8. Day-to-day controls

- `AGENTS_ENABLED=false` → both agents stop immediately (manuscripts are still received and e-mailed).
- `AGENTS_DAILY_MAX` → cost cap per 24 h.
- Track spend in the Anthropic console and the Manus credit page.
- Authors who refuse AI processing: write `ai_consent = false` on their row
  before upload completes, or simply ignore e-mail 2.

### 9. Editorial dashboard (`/editorial`)

The team reads and manages submissions here. It is not linked from the
public site and not indexed.

1. Run `supabase/migrations/0003_journey_and_dashboard.sql` in Supabase → SQL Editor (once).
2. Add three Netlify variables, then redeploy:

   | Variable | Value |
   |---|---|
   | `EDITORIAL_SECRET` | 48+ random characters (signs the session cookies) |
   | `DASHBOARD_ADMIN_EMAIL` | the first admin's e-mail |
   | `DASHBOARD_ADMIN_PASSWORD` | 12+ characters, used **only** for the first sign-in |

3. Open `https://leselitespublishinghouse.com/editorial` and sign in with those two values. That creates the admin account.
4. **Équipe** → add each team member:
   - *Relecteur*: sees only the manuscripts assigned to them.
   - *Éditeur*: all manuscripts, statuses, messages to authors, catalogue.
   - *Administrateur*: also manages the team.

   Give temporary passwords in person. Each member changes theirs under **Mon compte**.
5. Optional, for catalogue editing from the dashboard:
   - Create a GitHub **fine-grained token** limited to the `EstevaoTati/my-project` repository, with *Contents: Read and write*.
   - Add it as `GITHUB_TOKEN`.
   - Edits are committed to `data/overrides.json` on `les-elites-standalone`. Netlify regenerates the pages within a couple of minutes.

What it protects:
- passwords are stored as scrypt hashes;
- sessions use signed HttpOnly cookies and last 8 hours;
- 5 wrong passwords lock an account for 15 minutes;
- reviewers only see what is assigned to them;
- manuscripts download through 60-second private links;
- every sign-in, download, status change, assignment and message is in **Journal**.

Not included: malware scanning of uploads. Supabase has no scanner; it can
be added later (ClamAV or VirusTotal) if the team wants it.

Author confirmation e-mails reach authors only once a domain is verified in
Resend (step 2.3). Before that, only the house inbox receives e-mails.

---

## Option 2 — Make (make.com)

### What the site already does for Make

If `MAKE_WEBHOOK_URL` is set, each received manuscript is POSTed to it as
JSON:

```json
{ "ref": "MS-261128-80D1AE", "title": "…", "author": "…", "email": "…",
  "country": "…", "genre": "…", "language": "…", "length": "…", "summary": "…",
  "file_name": "livre.docx", "file_size": 123456,
  "file_url": "https://…supabase.co/storage/v1/object/sign/… (private, 7 days)",
  "ai_consent": true, "received_at": "2026-11-28T17:00:00Z" }
```

It also sends the header `x-les-elites-secret: <MAKE_WEBHOOK_SECRET>`.
This is covered by `scripts/agents-test.mjs`.

**If Make runs the agents, set `AGENTS_ENABLED=false` in Netlify.** Otherwise
both systems process every book and you pay twice.

### Scenario 1 — "Manuscript received" (e-mail + start the cover)

1. **Webhooks → Custom webhook** → Add.
   - Advanced: enable *Get request headers*.
   - Copy the URL (`https://hook.<zone>.make.com/…`).
2. Netlify variables:
   - `MAKE_WEBHOOK_URL` = that URL;
   - `MAKE_WEBHOOK_SECRET` = random text.
   Redeploy, then submit one test manuscript so Make learns the data structure.
3. **Filter** after the webhook: header `x-les-elites-secret` *equals* your
   secret. This stops anyone else from triggering the scenario.
4. **HTTP → Get a file**: URL = `file_url`.
5. **Gmail → Send an email**:
   - Connect leselitespublishinghouse@gmail.com through Google's sign-in screen (OAuth; no password stored in Make).
   - To: leselitespublishinghouse@gmail.com
   - Reply-To: `email`
   - Subject: `Manuscrit {{ref}} — {{title}}`
   - Attachment: the file from step 4.
   If you use this, leave `RESEND_API_KEY` empty so the house does not get
   two copies.
6. **HTTP → Make a request** (Manus):
   - Method: POST. URL: `https://api.manus.ai/v2/task.create`
   - Headers: `x-manus-api-key: <your Manus key>`, `Content-Type: application/json`
   - Body type: raw JSON:
     ```json
     { "message": { "content": [
         { "type": "text", "text": "Design a professional book cover for \"{{title}}\" by {{author}} (genre {{genre}}, language {{language}}). Deliverables: couverture-face.png 1800x2700, couverture-complete.pdf (6x9 in, spine), 4e-de-couverture.txt, two variants. Spell title and author exactly. No photos of real people." },
         { "type": "file", "file_url": "{{file_url}}", "filename": "{{file_name}}" },
         { "type": "file", "file_url": "https://leselitespublishinghouse.com/assets/brand/logo-full.png", "filename": "logo.png" }
       ] },
       "interactive_mode": false, "title": "Couverture {{ref}}" }
     ```
   - Parse response: yes. You get `task_id` and `task_url`.
7. **Data store → Add a record**: key `ref`, fields `task_id`, `task_url`,
   `title`, `status = running`.

### Scenario 2 — "Collect the cover" (scheduled every 15 min)

1. **Data store → Search records** where `status = running`.
2. **HTTP → Make a request**:
   - GET `https://api.manus.ai/v2/task.detail?task_id={{task_id}}`
   - header `x-manus-api-key`.
3. **Router**:
   - `task.status` = `stopped`: continue to step 4.
   - `waiting`: POST `https://api.manus.ai/v2/task.sendMessage` with
     `{"task_id":"…","message":{"content":"Proceed with your best judgement and deliver the files."}}`.
   - `error`: e-mail the house with the `task_url`.
4. **HTTP**: GET `https://api.manus.ai/v2/task.listMessages?task_id={{task_id}}&order=desc&limit=20`.
5. **Iterator** over `assistant_message.attachments`, then **HTTP → Get a file** (`url`).
   Then use an **Array aggregator** to gather the files.
6. **Gmail → Send an email** with all files attached and the `task_url`.
7. **Data store → Update record**: `status = done`.

Manus also offers webhooks (`task_stopped`, signed RSA-SHA256). A second
custom webhook can replace the 15-minute polling. See open.manus.ai/docs →
Webhooks.

### The editing agent in Make — read before building

- **Genspark:** no public, verifiable API documentation could be found. Its
  docs hosts refuse automated access, so there is no endpoint to put in an
  HTTP module. If Genspark gives you official API documentation (endpoint,
  authentication, file input), it becomes one HTTP module in Scenario 1, and
  I can wire it. Do not use the old key in the meantime.
- **Claude in Make** (Anthropic Claude app → *Create a prompt*) works for
  short texts only. Make cannot extract text from a DOCX on its own (you
  would add CloudConvert or PDF.co). A whole book also exceeds what a single
  call returns. The built-in editor exists precisely for that: it handles
  long books chunk by chunk, checkpoints, and never loses the author's text.
- Make plans cap file size and operations. A 20 MB manuscript and dozens of
  HTTP calls per book need a paid plan; check make.com/pricing.

### Recommended setup

Run **Option 1** for the e-mail and both agents. If you want Make for other
things (a Google Sheet of submissions, a CRM, WhatsApp alerts), add **only
Scenario 1, steps 1–3 plus your own modules**, and keep `AGENTS_ENABLED=true`.
The webhook gives Make everything it needs without duplicating the AI work.
