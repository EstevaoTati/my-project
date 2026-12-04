-- LES ÉLITES — 0004 · security engine (docs/security.md).
--
-- Idempotent and safe to re-run. Requires 0001 and 0002 (0003 optional).
-- Adds, with the same access model as before (RLS on, NO policies,
-- service_role only — the browser never holds a Supabase key):
--   * rate_buckets + le_rate_hit()      atomic token bucket shared by all function instances
--   * security_events                   append-only audit trail (no IPs, no message bodies)
--   * le_security_hourly()              hourly counts for anomaly detection
--   * le_security_posture()             configuration-drift snapshot
--   * le_purge_security_data()          retention (events 30 d, buckets 2 d, abandoned uploads 24 h)
--   * 'quarantined' submission status   files that fail inspection
--   * security_ops schema (NOT exposed by the API) with views for Supabase Studio
-- and closes a gap: functions in `public` are callable through the REST API
-- (/rest/v1/rpc/…) by anyone holding the public anon key unless EXECUTE is
-- revoked. 0001 never revoked it on purge_abandoned_submissions().

-- ---------------------------------------------------------------- status
alter type public.submission_status add value if not exists 'quarantined';

-- ---------------------------------------------------------------- rate limiting
create table if not exists public.rate_buckets (
  key        text primary key check (char_length(key) <= 200),
  tokens     double precision not null,
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.rate_buckets enable row level security;

-- Token bucket. The row lock (FOR UPDATE) serialises concurrent callers on the
-- same key, so N parallel requests against capacity C admit exactly C.
create or replace function public.le_rate_hit(p_key text, p_capacity integer, p_refill_per_sec double precision, p_cost integer default 1)
returns table (allowed boolean, remaining double precision, retry_after_s integer)
language plpgsql security definer set search_path = public as $$
declare
  b public.rate_buckets%rowtype;
  now_ts timestamptz := clock_timestamp();
  t double precision;
begin
  if p_key is null or char_length(p_key) > 200 or p_capacity < 1 or p_capacity > 100000
     or p_refill_per_sec <= 0 or p_cost < 1 or p_cost > p_capacity then
    raise exception 'le_rate_hit: invalid arguments' using errcode = '22023';
  end if;
  insert into public.rate_buckets (key, tokens, updated_at) values (p_key, p_capacity, now_ts)
    on conflict (key) do nothing;
  select * into b from public.rate_buckets where key = p_key for update;
  t := least(p_capacity::double precision, b.tokens + extract(epoch from (now_ts - b.updated_at)) * p_refill_per_sec);
  if t >= p_cost then
    update public.rate_buckets set tokens = t - p_cost, updated_at = now_ts where key = p_key;
    return query select true, t - p_cost, 0;
  else
    update public.rate_buckets set tokens = t, updated_at = now_ts where key = p_key;
    return query select false, t, greatest(1, ceil((p_cost - t) / p_refill_per_sec))::integer;
  end if;
end $$;

-- ---------------------------------------------------------------- audit trail
create table if not exists public.security_events (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  request_id  uuid,
  route       text check (char_length(route) <= 40),
  kind        text not null check (kind ~ '^[a-z0-9_]{1,40}$'),
  severity    smallint not null default 1 check (severity between 0 and 5),
  ip_key      text check (char_length(ip_key) <= 64),   -- HMAC pseudonym, never the IP
  detail      jsonb check (detail is null or pg_column_size(detail) <= 2048)
);
create index if not exists security_events_ip_time on public.security_events (ip_key, at desc);
create index if not exists security_events_kind_time on public.security_events (kind, at desc);
alter table public.security_events enable row level security;

-- Append-only, even for a leaked service key used through the API: rows can be
-- inserted, never edited; deletion only through the retention function.
create or replace function public.le_security_events_immutable() returns trigger
language plpgsql set search_path = public as $$ begin raise exception 'security_events is append-only'; end $$;
drop trigger if exists security_events_no_update on public.security_events;
create trigger security_events_no_update before update or delete on public.security_events
  for each row execute function public.le_security_events_immutable();

-- ---------------------------------------------------------------- anomaly detection input
create or replace function public.le_security_hourly(p_hours integer default 168)
returns table (hour timestamptz, metric text, n bigint)
language sql stable security definer set search_path = public as $$
  select date_trunc('hour', at), 'event:' || kind, count(*)
    from public.security_events where at >= now() - make_interval(hours => least(greatest(p_hours, 1), 720))
    group by 1, 2
  union all
  select date_trunc('hour', created_at), 'manuscripts', count(*)
    from public.manuscript_submissions where created_at >= now() - make_interval(hours => least(greatest(p_hours, 1), 720))
    group by 1
  union all
  select date_trunc('hour', created_at), 'contacts', count(*)
    from public.contact_messages where created_at >= now() - make_interval(hours => least(greatest(p_hours, 1), 720))
    group by 1;
$$;

-- ---------------------------------------------------------------- configuration drift
create or replace function public.le_security_posture() returns jsonb
language sql stable security definer set search_path = public, pg_catalog as $$
  select jsonb_build_object(
    'tables', (select coalesce(jsonb_agg(jsonb_build_object(
                 'name', c.relname, 'rls', c.relrowsecurity,
                 'policies', (select count(*) from pg_policy p where p.polrelid = c.oid),
                 'anon_select', has_table_privilege('anon', c.oid, 'SELECT'),
                 'anon_insert', has_table_privilege('anon', c.oid, 'INSERT')) order by c.relname), '[]'::jsonb)
               from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relkind in ('r', 'p')),
    'views_public', (select coalesce(jsonb_agg(c.relname order by c.relname), '[]'::jsonb)
               from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relkind in ('v', 'm')),
    'anon_callable_functions', (select coalesce(jsonb_agg(p.proname order by p.proname), '[]'::jsonb)
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'EXECUTE')
                 and p.prorettype <> 'trigger'::regtype
                 and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')),
    'buckets', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'public', public,
                 'file_size_limit', file_size_limit, 'allowed_mime_types', allowed_mime_types) order by id), '[]'::jsonb)
               from storage.buckets where id in ('manuscripts', 'ai-deliverables')),
    'storage_policies', (select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid
               join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'storage' and c.relname = 'objects'),
    'events_last_24h', (select count(*) from public.security_events where at >= now() - interval '24 hours')
  );
$$;

-- ---------------------------------------------------------------- retention (privacy)
create or replace function public.le_purge_security_data(p_event_days integer default 30)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e int; b int; s int;
begin
  alter table public.security_events disable trigger security_events_no_update;
  delete from public.security_events where at < now() - make_interval(days => greatest(p_event_days, 7));
  get diagnostics e = row_count;
  alter table public.security_events enable trigger security_events_no_update;
  delete from public.rate_buckets where updated_at < now() - interval '2 days';
  get diagnostics b = row_count;
  select public.purge_abandoned_submissions() into s;
  return jsonb_build_object('events', e, 'buckets', b, 'abandoned_submissions', s);
end $$;

-- ---------------------------------------------------------------- least privilege
-- Nothing in `public` is reachable with the anon or authenticated key.
revoke all on table public.rate_buckets, public.security_events from public, anon, authenticated;
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'le_rate_hit', 'le_security_hourly', 'le_security_posture', 'le_purge_security_data',
      'purge_abandoned_submissions', 'log_submission_status', 'touch_ai_jobs', 'le_security_events_immutable')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
grant select, insert on table public.security_events to service_role;
grant select, insert, update, delete on table public.rate_buckets to service_role;

-- ---------------------------------------------------------------- Studio views
-- In their own schema, which the REST API does not expose. Read them in
-- Supabase Studio (MFA on every team account) — the security dashboard.
create schema if not exists security_ops;
revoke all on schema security_ops from public, anon, authenticated;

create or replace view security_ops.overview_24h as
  select kind, count(*) as events, max(severity) as max_severity,
         count(distinct ip_key) as networks, min(at) as first_seen, max(at) as last_seen
    from public.security_events where at >= now() - interval '24 hours'
    group by kind order by max(severity) desc, count(*) desc;

create or replace view security_ops.incidents as
  select at, kind, severity, route, ip_key, request_id, detail
    from public.security_events where severity >= 3
    order by at desc limit 500;

create or replace view security_ops.top_networks_24h as
  select ip_key, count(*) as events, sum(severity) as weight,
         array_agg(distinct kind) as kinds, max(at) as last_seen
    from public.security_events where at >= now() - interval '24 hours' and ip_key is not null
    group by ip_key order by sum(severity) desc limit 50;

create or replace view security_ops.submissions_quarantined as
  select ref, created_at, file_name, file_type, file_size, team_notes
    from public.manuscript_submissions where status::text = 'quarantined' order by created_at desc;

revoke all on all tables in schema security_ops from public, anon, authenticated;
