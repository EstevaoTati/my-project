-- LES ÉLITES — two AI agents run on every manuscript whose author consents:
--   * editing agent  (Claude, Anthropic API): copy-edits the manuscript
--   * design agent   (Manus API): designs the book cover
-- Their work is emailed to the house when both have finished.
-- Same access model as 0001: RLS on, no policies, service_role only.

alter table public.manuscript_submissions
  add column if not exists ai_consent boolean not null default false;

create table if not exists public.ai_jobs (
  id              uuid primary key default gen_random_uuid(),
  submission_id   uuid not null unique references public.manuscript_submissions(id) on delete cascade,
  ref             text not null,
  -- editing agent
  edit_status     text not null default 'pending' check (edit_status in ('pending','running','done','failed','skipped')),
  edit_total      integer,            -- chunks to edit
  edit_done       integer not null default 0,
  edit_error      text,
  edit_outputs    jsonb,              -- { docx, report, stats }
  -- design agent
  design_status   text not null default 'pending' check (design_status in ('pending','running','done','failed','skipped')),
  manus_task_id   text,
  manus_task_url  text,
  design_message  text,
  design_outputs  jsonb,              -- [{ file, name, bytes }]
  design_error    text,
  design_nudges   integer not null default 0,  -- times we told a waiting Manus task to proceed
  -- delivery
  email_sent_at   timestamptz,
  email_error     text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists ai_jobs_open on public.ai_jobs (created_at) where email_sent_at is null;

create or replace function public.touch_ai_jobs() returns trigger
language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
drop trigger if exists ai_jobs_touch on public.ai_jobs;
create trigger ai_jobs_touch before update on public.ai_jobs for each row execute function public.touch_ai_jobs();

alter table public.ai_jobs enable row level security;
-- (deliberately no policies)

-- Agent outputs: private, never public. Links in the email are signed and expire.
insert into storage.buckets (id, name, public, file_size_limit)
values ('ai-deliverables', 'ai-deliverables', false, 104857600)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;
