-- LES ÉLITES — 0003: the 6-step submission + the editorial dashboard.
-- Run once in Supabase → SQL Editor, after 0001 and 0002. Safe to re-run.
--
-- Security model (unchanged): RLS on, NO policies. Only the server functions,
-- holding the secret key, read or write these tables. Team members never get a
-- Supabase credential: they sign in to /editorial, and the function checks
-- their role on every request.

-- 1. Statuses the editorial team needs ------------------------------------
alter type public.submission_status add value if not exists 'assessment';
alter type public.submission_status add value if not exists 'accepted';
alter type public.submission_status add value if not exists 'declined';
alter type public.submission_status add value if not exists 'in_production';
alter type public.submission_status add value if not exists 'published';

-- 2. The answers of the 6-step form -----------------------------------------
alter table public.manuscript_submissions
  add column if not exists comm_lang   text check (char_length(comm_lang) <= 20),
  add column if not exists ms_status   text check (ms_status in ('idea','draft','first-draft','revised','ready')),
  add column if not exists readership  text check (char_length(readership) <= 600),
  add column if not exists services    text[] not null default '{}',
  add column if not exists authorized  boolean not null default false,
  add column if not exists assigned_to uuid,
  add column if not exists updated_at  timestamptz not null default now();

-- 3. The editorial team -------------------------------------------------------
create table if not exists public.editorial_users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique check (char_length(email) <= 200),
  name          text not null check (char_length(name) <= 120),
  role          text not null check (role in ('admin', 'editor', 'reviewer')),
  pass_hash     text not null,                 -- scrypt, salted (never the password)
  active        boolean not null default true,
  failed        integer not null default 0,
  locked_until  timestamptz,
  last_login_at timestamptz,
  created_at    timestamptz not null default now()
);
alter table public.editorial_users enable row level security;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'manuscript_assigned_fk') then
    alter table public.manuscript_submissions
      add constraint manuscript_assigned_fk foreign key (assigned_to) references public.editorial_users(id) on delete set null;
  end if;
end $$;

-- 4. Internal notes (never shown to authors) ----------------------------------
create table if not exists public.submission_notes (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.manuscript_submissions(id) on delete cascade,
  author_id     uuid references public.editorial_users(id) on delete set null,
  body          text not null check (char_length(body) between 1 and 4000),
  created_at    timestamptz not null default now()
);
create index if not exists submission_notes_by_sub on public.submission_notes (submission_id, created_at);
alter table public.submission_notes enable row level security;

-- 5. Messages sent to authors from the dashboard ------------------------------
create table if not exists public.author_messages (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.manuscript_submissions(id) on delete cascade,
  sender_id     uuid references public.editorial_users(id) on delete set null,
  subject       text not null check (char_length(subject) <= 200),
  body          text not null check (char_length(body) <= 6000),
  delivered     boolean not null default false,
  error         text,
  sent_at       timestamptz not null default now()
);
alter table public.author_messages enable row level security;

-- 6. Audit log: every sign-in, download, status change, assignment, message ---
create table if not exists public.editorial_audit (
  id        bigint generated always as identity primary key,
  actor_id  uuid references public.editorial_users(id) on delete set null,
  action    text not null,
  target    text,
  meta      jsonb not null default '{}',
  ip_hash   text,
  at        timestamptz not null default now()
);
create index if not exists editorial_audit_at on public.editorial_audit (at desc);
alter table public.editorial_audit enable row level security;

-- 7. Retention helper: a manuscript left "pending_upload" for 7 days was
--    abandoned (the file never arrived). Call it from a scheduled job or by hand.
create or replace function public.purge_abandoned_submissions() returns integer
language sql security definer set search_path = public as $$
  with gone as (
    delete from public.manuscript_submissions
    where status = 'pending_upload' and created_at < now() - interval '7 days'
    returning 1
  ) select count(*)::int from gone;
$$;
revoke all on function public.purge_abandoned_submissions() from public, anon, authenticated;
