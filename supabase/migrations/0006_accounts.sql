-- MWINDA DIGITAL — user accounts for AI Business Intelligence.
--
-- Run after 0001-0005, on a Supabase project used by MWINDA ALONE. Accounts
-- live in auth.users: a project shared with another product shares that user
-- list, its e-mail templates and its triggers (docs/supabase-setup.md).
--
-- Model:
--   * A BI project belongs to one user (projects.user_id). The functions read
--     and write only rows whose user_id is the signed-in user; that filter is
--     added on the server from the verified session, never taken from the
--     request.
--   * The browser still never talks to Supabase, so RLS stays deny-all for anon
--     and authenticated. The owner policy below is defence in depth: if the
--     anon key and a user's token ever reached PostgREST directly, a user would
--     still see only their own rows.
--   * Deleting an account deletes its projects (ON DELETE CASCADE).
--
-- Rollback: see the end of this file.

-- ---------------------------------------------------------------- projects --
alter table public.projects
  add column if not exists user_id uuid references auth.users (id) on delete cascade;

-- Projects now belong to accounts; the legacy capability token is optional.
alter table public.projects alter column token_hash drop not null;

create index if not exists projects_user_updated_idx on public.projects (user_id, updated_at desc);

drop policy if exists projects_owner_all on public.projects;
create policy projects_owner_all on public.projects
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
-- The policy changes nothing while these grants stay revoked (0001), which is
-- the intent: no client role reaches the table today.
revoke all on public.projects from anon, authenticated;

-- ------------------------------------------------------- generation quota --
-- Per-user daily ceiling on generations, shared by every function instance.
-- The in-memory limiters in the functions are per warm instance; this is the
-- one that holds when Netlify runs ten of them.
create table if not exists public.bi_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day     date not null default (now() at time zone 'utc')::date,
  stages  integer not null default 0 check (stages >= 0),
  primary key (user_id, day)
);
alter table public.bi_usage enable row level security;
revoke all on public.bi_usage from anon, authenticated;

-- Take one generation from today's allowance. Returns what is left after it,
-- or -1 when the allowance is spent (nothing is taken then). Atomic: two
-- parallel calls cannot both take the last one.
create or replace function public.bi_take_credit(p_user uuid, p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  used integer;
begin
  if p_user is null or p_limit is null or p_limit < 1 then
    return -1;
  end if;
  insert into public.bi_usage as u (user_id, day, stages)
  values (p_user, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update
    set stages = u.stages + 1
    where u.stages < p_limit
  returning u.stages into used;
  if used is null then
    return -1;
  end if;
  return p_limit - used;
end;
$$;

-- Callable by the server (service_role) only — never by a browser role.
revoke all on function public.bi_take_credit(uuid, integer) from public, anon, authenticated;
grant execute on function public.bi_take_credit(uuid, integer) to service_role;

-- Usage rows are only needed for today; keep a month for abuse review.
create or replace function public.bi_usage_purge()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.bi_usage where day < (now() at time zone 'utc')::date - 31;
$$;
revoke all on function public.bi_usage_purge() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('mwinda-bi-usage-purge', '17 3 * * *', 'select public.bi_usage_purge()');
  end if;
end;
$$;

-- --------------------------------------------------------------- rollback --
-- drop function if exists public.bi_usage_purge();
-- drop function if exists public.bi_take_credit(uuid, integer);
-- drop table if exists public.bi_usage;
-- drop policy if exists projects_owner_all on public.projects;
-- drop index if exists public.projects_user_updated_idx;
-- alter table public.projects drop column if exists user_id;
-- (token_hash stays nullable: rows created without one would violate NOT NULL.)
