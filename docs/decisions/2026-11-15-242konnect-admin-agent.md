# 242Konnect — an administrator agent, outside the platform

**Date:** 2026-11-15 · **Asked by:** founder, with two screens of an
administration back office as the model (accounts to validate, new accounts,
changes of details, reports, a dashboard by account type and status): « un
super agent qui va administrer tous les comptes… approuvera les comptes par
rapport aux exigences… mettra en contact prestataire et particulier…
connecté sur Supabase… pas visible sur la plateforme ».

## Decision

A Claude agent (`.claude/agents/konnect-admin.md`, run with `/konnect-admin`
or on a schedule) administers accounts through a narrow set of database
functions (`supabase/migrations/20261115000000_admin_agent.sql`). It has no
account on the platform.

| Layer | Where | What it guarantees |
|---|---|---|
| Objective criteria | database (`admin_listing_criteria`, `admin_account_criteria`) | an approval is impossible while one is unmet |
| Judgement | the agent | name, biography, trade and zone are coherent; no contact details; nothing illegal |
| Authority | database (`admin_settings.agent_mode`) | `supervised`: approvals and holds applied, refusals and suspensions proposed to the founder |
| Record | database (`admin_actions`, append-only) | every decision, applied or proposed, with its reason |

Operations guide for the founder: `docs/242konnect-agent-administrateur.md`.

## Why this shape

- **Rules in the database, judgement in the agent.** A language model can be
  talked round by a well-written biography; a `CHECK` cannot. The agent's
  judgement can only add caution to the objective criteria, never waive one.
- **Supervised by default.** A wrong approval is undone in a minute. A wrong
  refusal or suspension costs a real prestataire, at a time when there are
  four. The founder moves to `auto` when the proposals have earned it.
- **Particuliers are not made to wait.** Sign-up already enforces what the
  spec asks of a client; gating them on the agent's next run would add a
  delay with nothing behind it. The agent checks them afterwards and can
  only propose a suspension.
- **Data minimisation.** The queue returns what a reviewer needs to judge a
  public listing — name, trade, place, the text written — and only the
  presence of e-mail, phone, address, birth date, photo and documents.
- **The agent lives in Claude, not in the app.** That is what was asked, it
  needs no new infrastructure or secret, and the database layer does not
  depend on it: a server-side runner can call the same functions later.

## What was challenged

- **"Approve all accounts automatically."** The agent cannot check that an
  identity document is genuine — it does not even read them. It approves a
  *listing* (visible, contactable); the document-verified badge stays a human
  decision.
- **"Put prestataires and clients in contact."** The platform has no channel
  to reach a user outside the app (no e-mail, SMS or push), so the agent
  cannot nudge anyone. It makes the contact possible (approval puts the
  prestataire in the right category and country) and tells the founder which
  contacts went unanswered and who else could help. An outbound notification
  channel is the next step and a founder decision (provider, cost, consent).

## Calibration against production (2026-11-15)

Of the four listings approved by hand on 2026-11-11, three have a biography
under 16 characters and no supporting document, one has no duration. They
are kept as approved (the agent does not reopen the founder's decisions),
but they would be held if they were new. Minimum biography length (20) and
mandatory documents (off) are settings.

## Trade-offs accepted

- The Supabase connector is all-powerful; the agent is confined to its
  functions by instruction, with database guardrails and a journal behind
  it — not by a database role (risk R-14). The harder boundary is a
  server-side runner with a dedicated role.
- Text written by users reaches the agent's context (R-15). Mitigated by the
  database guardrails, the supervised mode and the daily caps.
- An approved listing edited afterwards stays public until the next run.

## Verification

Local replica 153/153, of which 47 for this layer
(`supabase/tests/admin_agent_tests.sql`). The paste-ready file was run twice
on a database built without the migration. Production: applied only on the
founder's approval.

## Activation (2026-11-15)

The founder pasted both `supabase/apply/` files in the SQL editor; the
installation was verified read-only (tables, closed functions, three
suspension guards, RLS, `supervised`). First run: no listing waiting, 16
accounts checked, no proposal. Seven accounts created before
`consent_records` existed have no recorded consent to the terms; three
prestataire accounts have no published listing.

The run is scheduled every 6 hours **inside the project's Claude Code
session**: a scheduled task that starts a fresh session cannot be given the
Supabase connector from here (the first attempt was created without it and
removed). A routine created by the founder from claude.ai, with the connector
attached, would not depend on this session.
