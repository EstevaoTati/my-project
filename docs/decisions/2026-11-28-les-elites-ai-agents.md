# LES ÉLITES — two AI agents on submitted manuscripts

**Date:** 2026-11-28 · **Status:** built, awaiting keys

## Decision

When an author submits a manuscript and consents, two agents run
automatically and deliver one e-mail to leselitespublishinghouse@gmail.com:

1. **Editing agent — Claude** (`claude-opus-5-5`, structured output, chunked,
   checkpointed, self-chaining Netlify background function). Returns a full
   corrected `.docx` and an editorial report.
2. **Cover agent — Manus API v2** (`task.create` with the manuscript and the
   house logo attached, polled every 10 min by a scheduled function).

## Why not Genspark for editing (founder asked for it)

Genspark publishes no API documentation we could verify: every docs/API host
answered 403 behind Cloudflare, and its robots.txt blocks AI agents. Guessing
endpoints for a production pipeline that handles authors' unpublished
manuscripts is not acceptable. Claude is a first-class editor in French and
English, its API is documented and testable. If Genspark supplies official API
docs, an adapter can replace `editChunk` without touching the rest.

## Why not Gmail with the account password

Google refuses plain-password SMTP for app access, and a mailbox password in a
function is a full account takeover risk. Sending goes through Resend's API.
The password and both API keys that were pasted in chat must be rotated; they
were never written to the repository.

## Guardrails

- **Explicit consent** checkbox naming Anthropic and Manus; without it, no
  byte leaves for an AI service (tested).
- **Cost caps:** `AGENTS_DAILY_MAX` (10/day), `AGENTS_MAX_WORDS` (250k),
  `MAX_PASSES` 10, Manus 6 h timeout, 3 nudges max; `AGENTS_ENABLED=false`
  kill switch.
- **Never lose the author's text:** a refused, failed or shortened chunk keeps
  the original and is flagged in the report.
- **Exactly one e-mail**, claimed with a conditional update lock.
- Manuscript reaches Manus only through a 6-hour signed URL; deliverables live
  in a private bucket, linked by 7-day signed URLs.
- AI output is a draft for the editorial team, said in the e-mail.

## Verification

`clients/les-elites/scripts/agents-test.mjs` runs the real functions against
fake Supabase, Anthropic, Manus and Resend: submit → upload → agents →
multi-pass editing → cover collection → single e-mail with four attachments,
plus the no-consent path. It caught an infinite self-kick when a run made no
progress (fixed: pass counted up front, at least one chunk per run).
