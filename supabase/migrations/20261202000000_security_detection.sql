-- Detection and response (2026-12-02). Specification and limits:
-- docs/security/architecture.md, section "Detection engine".
--
-- public.security_events has recorded every security-relevant action since
-- October — wrong PINs, locks, contact details masked, listings sent back to
-- review, payment anomalies — and nothing read it. This adds the part that
-- does, inside the database, where the evidence already is:
--
--   security_risk_assessment()  a 0–100 risk score per account over a window,
--                               from weighted security events and request /
--                               message volume (robust z-score against the
--                               previous seven days); levels by threshold
--   security_detect()           opens incidents, and responds in proportion:
--                                 elevated  incident, monitor
--                                 high      + contact paused for 1 hour
--                                 critical  + suspension *proposed* to the
--                                             founder, never applied
--                               plus configuration-drift detection; run every
--                               15 minutes by pg_cron
--   security_fingerprint(),     a normalized fingerprint of every function,
--   security_baseline_capture(), policy, trigger and grant in public, the
--   security_drift()            baseline it is compared with, and the diff
--   admin_security_overview()   what the founder (through the agent) reads
--   admin_incident_update(),    the founder's answers
--   admin_lift_restriction()
--
-- Safeguards against the engine itself:
--   - only an account's own authenticated actions (or the payment operator)
--     produce its events: nobody can push another account over a threshold;
--   - responses are temporary (60 minutes by default, 24 hours at most by
--     constraint), limited to contact and messages — never sign-in, the PIN
--     or the account — capped per account per day and per run;
--   - reaching the per-run cap stops automatic restriction and opens a
--     critical system incident (a mass false positive, or an attack on the
--     engine, must not lock out users wholesale);
--   - suspension is only proposed (admin_actions, applied = false);
--   - every response is logged; thresholds and weights are settings.
--
-- Every migration after this one must end with
--   select public.security_baseline_capture();
-- otherwise its own changes are reported as drift (by design: loud).
--
-- Additive. Tests: supabase/tests/security_detection_tests.sql.

-- 1. Settings ------------------------------------------------------------------
insert into public.admin_settings (key, value) values
  ('detection_enabled',          'true'),
  ('risk_thresholds',            '{"moderate": 25, "elevated": 50, "high": 70, "critical": 90}'),
  ('risk_weights',               '{"pin_failure": 4, "pin_lock": 15, "contact_evasion": 6, "listing_churn": 5, "payment_anomaly": 50, "volume_per_z": 8}'),
  ('risk_volume_floor',          '{"messages": 30, "requests": 10}'),
  ('restriction_minutes',        '60'),
  ('max_restrictions_per_run',   '10'),
  ('max_restrictions_per_user_day', '3')
on conflict (key) do nothing;

-- 2. Incidents and restrictions -------------------------------------------------
create table if not exists public.security_incidents (
  id              bigint generated always as identity primary key,
  opened_at       timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  -- No foreign key: the evidence outlives the account. Null: the platform.
  user_id         uuid,
  rule            text not null check (rule ~ '^[a-z][a-z0-9_.]{2,63}$'),
  severity        text not null check (severity in ('moderate', 'elevated', 'high', 'critical')),
  score           smallint check (score between 0 and 100),
  status          text not null default 'open' check (status in ('open', 'acknowledged', 'resolved', 'dismissed')),
  evidence        jsonb not null default '{}'::jsonb
                  check (jsonb_typeof(evidence) = 'object' and pg_column_size(evidence) <= 8000),
  response        text check (response is null or length(response) <= 300),
  resolved_at     timestamptz,
  resolution_note text check (resolution_note is null or length(resolution_note) <= 600)
);
comment on table public.security_incidents is
  '242Konnect security incidents, opened by security_detect(). Service role only.';
create unique index if not exists security_incidents_one_live
  on public.security_incidents ((coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid)), rule)
  where status in ('open', 'acknowledged');
create index if not exists security_incidents_recent on public.security_incidents (opened_at desc);
alter table public.security_incidents enable row level security;
revoke all on public.security_incidents from public, anon, authenticated;
grant select, insert, update on public.security_incidents to service_role;

create table if not exists public.account_restrictions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  -- contact: new contact requests, requests and messages. Never sign-in.
  scope       text not null default 'contact' check (scope in ('contact')),
  reason      text not null check (length(reason) between 5 and 300),
  incident_id bigint references public.security_incidents (id),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  lifted_at   timestamptz,
  lifted_by   text check (lifted_by in ('founder', 'system')),
  constraint account_restrictions_temporary check (expires_at > created_at and expires_at <= created_at + interval '24 hours')
);
comment on table public.account_restrictions is
  '242Konnect temporary restrictions applied by security_detect(). Always expire. Service role only.';
create index if not exists account_restrictions_active on public.account_restrictions (user_id, expires_at desc);
alter table public.account_restrictions enable row level security;
revoke all on public.account_restrictions from public, anon, authenticated;
grant select, insert, update on public.account_restrictions to service_role;

-- 3. The guard now also honours temporary restrictions --------------------------
create or replace function public.account_active_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and exists (
       select 1 from public.account_reviews r where r.id = auth.uid() and r.status = 'suspended') then
    raise exception 'this account is suspended' using errcode = '42501';
  end if;
  if auth.uid() is not null and tg_table_name in ('service_requests', 'request_messages') and exists (
       select 1 from public.account_restrictions x
        where x.user_id = auth.uid() and x.scope = 'contact'
          and x.lifted_at is null and x.expires_at > now()) then
    raise exception 'this account is temporarily restricted' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.account_active_guard() from public, anon, authenticated;

-- 4. Risk scoring ---------------------------------------------------------------
-- Points for a volume, from its robust z-score against a baseline: nothing
-- under an absolute floor (a busy honest user is not an anomaly), then
-- per_z points for each unit of z beyond 3, capped at 40.
create or replace function public.security_volume_points(
  p_value numeric, p_median numeric, p_mad numeric, p_floor numeric, p_per_z numeric
)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case
    when coalesce(p_value, 0) < coalesce(p_floor, 0) then 0
    else least(40, greatest(0, 0.6745 * (p_value - coalesce(p_median, 0)) / greatest(coalesce(p_mad, 0), 1) - 3) * coalesce(p_per_z, 0))
  end;
$$;
revoke execute on function public.security_volume_points(numeric, numeric, numeric, numeric, numeric) from public, anon, authenticated;

create or replace function public.security_risk_level(p_score numeric)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  with th as (select coalesce(public.admin_setting('risk_thresholds'), '{}'::jsonb) as t)
  select case
    when p_score >= coalesce((t ->> 'critical')::numeric, 90) then 'critical'
    when p_score >= coalesce((t ->> 'high')::numeric, 70) then 'high'
    when p_score >= coalesce((t ->> 'elevated')::numeric, 50) then 'elevated'
    when p_score >= coalesce((t ->> 'moderate')::numeric, 25) then 'moderate'
    else 'low'
  end
  from th;
$$;
revoke execute on function public.security_risk_level(numeric) from public, anon, authenticated;

create or replace function public.security_risk_assessment(p_window interval default interval '24 hours')
returns table (user_id uuid, score smallint, level text, signals jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  with
  cfg as (
    select coalesce(public.admin_setting('risk_weights'), '{}'::jsonb) as w,
           coalesce(public.admin_setting('risk_volume_floor'), '{}'::jsonb) as f,
           greatest(1, extract(epoch from interval '7 days') / extract(epoch from p_window)) as windows_in_week
  ),
  ev as (
    select e.user_id,
           count(*) filter (where e.kind in ('pin.wrong', 'pin.change_refused', 'pin.reset_refused')) as pin_failures,
           count(*) filter (where e.kind = 'pin.locked') as pin_locks,
           count(*) filter (where e.kind in ('message.contact_masked', 'listing.contact_masked')) as contact_evasion,
           count(*) filter (where e.kind = 'listing.back_to_review') as listing_churn,
           count(*) filter (where e.kind in ('payment.amount_mismatch', 'payment.orphaned')) as payment_anomalies
      from public.security_events e
     where e.at > now() - p_window and e.user_id is not null
     group by e.user_id
  ),
  msgs as (
    select m.sender_id as user_id, count(*)::numeric as n
      from public.request_messages m
     where m.created_at > now() - p_window and m.sender_id is not null
     group by 1
  ),
  reqs as (
    select r.client_id as user_id, count(*)::numeric as n
      from public.service_requests r
     where r.created_at > now() - p_window
     group by 1
  ),
  -- Baseline: each account's average per window over the seven days before.
  base_m as (
    select m.sender_id as u, count(*)::numeric / (select windows_in_week from cfg) as n
      from public.request_messages m
     where m.created_at <= now() - p_window and m.created_at > now() - p_window - interval '7 days'
     group by 1
  ),
  base_r as (
    select r.client_id as u, count(*)::numeric / (select windows_in_week from cfg) as n
      from public.service_requests r
     where r.created_at <= now() - p_window and r.created_at > now() - p_window - interval '7 days'
     group by 1
  ),
  med as (
    select coalesce((select percentile_cont(0.5) within group (order by n) from base_m), 0)::numeric as m_med,
           coalesce((select percentile_cont(0.5) within group (order by n) from base_r), 0)::numeric as r_med
  ),
  mad as (
    select coalesce((select percentile_cont(0.5) within group (order by abs(b.n - med.m_med)) from base_m b, med), 0)::numeric as m_mad,
           coalesce((select percentile_cont(0.5) within group (order by abs(b.n - med.r_med)) from base_r b, med), 0)::numeric as r_mad
  ),
  users as (
    select ev.user_id from ev union select msgs.user_id from msgs union select reqs.user_id from reqs
  ),
  scored as (
    select u.user_id,
           coalesce(ev.pin_failures, 0) as pin_failures,
           coalesce(ev.pin_locks, 0) as pin_locks,
           coalesce(ev.contact_evasion, 0) as contact_evasion,
           coalesce(ev.listing_churn, 0) as listing_churn,
           coalesce(ev.payment_anomalies, 0) as payment_anomalies,
           coalesce(msgs.n, 0) as messages,
           coalesce(reqs.n, 0) as requests,
           public.security_volume_points(coalesce(msgs.n, 0), med.m_med, mad.m_mad,
             coalesce((cfg.f ->> 'messages')::numeric, 30), coalesce((cfg.w ->> 'volume_per_z')::numeric, 8)) as message_points,
           public.security_volume_points(coalesce(reqs.n, 0), med.r_med, mad.r_mad,
             coalesce((cfg.f ->> 'requests')::numeric, 10), coalesce((cfg.w ->> 'volume_per_z')::numeric, 8)) as request_points,
           cfg.w
      from users u
      cross join cfg cross join med cross join mad
      left join ev on ev.user_id = u.user_id
      left join msgs on msgs.user_id = u.user_id
      left join reqs on reqs.user_id = u.user_id
  ),
  totals as (
    select s.*,
           least(100, round(
               s.pin_failures * coalesce((s.w ->> 'pin_failure')::numeric, 4)
             + s.pin_locks * coalesce((s.w ->> 'pin_lock')::numeric, 15)
             + s.contact_evasion * coalesce((s.w ->> 'contact_evasion')::numeric, 6)
             + s.listing_churn * coalesce((s.w ->> 'listing_churn')::numeric, 5)
             + s.payment_anomalies * coalesce((s.w ->> 'payment_anomaly')::numeric, 50)
             + s.message_points + s.request_points))::smallint as total
      from scored s
  )
  select t.user_id, t.total, public.security_risk_level(t.total),
         jsonb_build_object(
           'window', p_window::text,
           'pin_failures', t.pin_failures, 'pin_locks', t.pin_locks,
           'contact_evasion', t.contact_evasion, 'listing_churn', t.listing_churn,
           'payment_anomalies', t.payment_anomalies,
           'messages', t.messages, 'message_points', round(t.message_points, 1),
           'requests', t.requests, 'request_points', round(t.request_points, 1))
    from totals t
   where t.total > 0;
$$;
revoke execute on function public.security_risk_assessment(interval) from public, anon, authenticated;
grant execute on function public.security_risk_assessment(interval) to service_role;

-- 5. Configuration drift ---------------------------------------------------------
create table if not exists public.security_baseline (
  name        text primary key,
  hash        text not null,
  captured_at timestamptz not null default now()
);
comment on table public.security_baseline is
  'Expected fingerprint of the public schema, captured at the end of each migration. Service role only.';
alter table public.security_baseline enable row level security;
revoke all on public.security_baseline from public, anon, authenticated;
grant select on public.security_baseline to service_role;

-- What a change in security posture looks like, normalized so that line
-- endings and comments (a file pasted in the SQL editor) do not count.
create or replace function public.security_fingerprint()
returns table (name text, hash text)
language sql
stable
security definer
set search_path = ''
as $$
  select 'function:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         md5(regexp_replace(regexp_replace(replace(pg_get_functiondef(p.oid), chr(13), ''), '--[^\n]*', '', 'g'), '\s+', '', 'g')
             || '|' || coalesce(p.proacl::text, ''))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
  union all
  select 'policy:' || tablename || ':' || policyname,
         md5(coalesce(qual, '') || '|' || coalesce(with_check, '') || '|' || cmd || '|' || permissive || '|' || array_to_string(roles, ','))
    from pg_policies where schemaname = 'public'
  union all
  select 'trigger:' || c.relname || ':' || t.tgname, md5(pg_get_triggerdef(t.oid) || '|' || t.tgenabled::text)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and not t.tgisinternal
  union all
  select 'table:' || c.relname,
         md5(c.relrowsecurity::text || '|' || c.relforcerowsecurity::text || '|' || coalesce(c.relacl::text, '')
             || '|' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attnum)
                                   from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), ''))
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p');
$$;
revoke execute on function public.security_fingerprint() from public, anon, authenticated;
grant execute on function public.security_fingerprint() to service_role;

create or replace function public.security_baseline_capture()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  delete from public.security_baseline where true;
  insert into public.security_baseline (name, hash) select f.name, f.hash from public.security_fingerprint() f;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.security_baseline_capture() from public, anon, authenticated;

create or replace function public.security_drift()
returns table (name text, change text)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(l.name, b.name),
         case when b.name is null then 'added' when l.name is null then 'removed' else 'modified' end
    from public.security_fingerprint() l
    full join public.security_baseline b on b.name = l.name
   where l.hash is distinct from b.hash
     and exists (select 1 from public.security_baseline)
   order by 1;
$$;
revoke execute on function public.security_drift() from public, anon, authenticated;
grant execute on function public.security_drift() to service_role;

-- 6. Detection and response ------------------------------------------------------
create or replace function public.security_severity_rank(p text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_position(array['moderate', 'elevated', 'high', 'critical'], p), 0);
$$;
revoke execute on function public.security_severity_rank(text) from public, anon, authenticated;

-- One live incident per account and rule: raised in severity, never duplicated.
create or replace function public.security_open_incident(
  p_user uuid, p_rule text, p_severity text, p_score smallint, p_evidence jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  inc bigint;
begin
  insert into public.security_incidents as i (user_id, rule, severity, score, evidence)
    values (p_user, p_rule, p_severity, p_score, coalesce(p_evidence, '{}'::jsonb))
    on conflict ((coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid)), rule)
       where status in ('open', 'acknowledged')
    do update set
      severity = case when public.security_severity_rank(excluded.severity) > public.security_severity_rank(i.severity)
                      then excluded.severity else i.severity end,
      score = greatest(coalesce(i.score, 0), coalesce(excluded.score, 0)),
      evidence = excluded.evidence,
      updated_at = now()
    returning id into inc;
  return inc;
end;
$$;
revoke execute on function public.security_open_incident(uuid, text, text, smallint, jsonb) from public, anon, authenticated;

create or replace function public.security_detect()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r          record;
  inc        bigint;
  minutes    integer := least(1440, greatest(5, coalesce((public.admin_setting('restriction_minutes'))::int, 60)));
  run_cap    integer := greatest(0, coalesce((public.admin_setting('max_restrictions_per_run'))::int, 10));
  user_cap   integer := greatest(0, coalesce((public.admin_setting('max_restrictions_per_user_day'))::int, 3));
  restricted integer := 0;
  incidents  integer := 0;
  proposals  integer := 0;
  capped     boolean := false;
  drift      jsonb;
begin
  if not coalesce((public.admin_setting('detection_enabled'))::boolean, true) then
    return jsonb_build_object('enabled', false);
  end if;

  for r in
    select a.* from public.security_risk_assessment(interval '24 hours') a
     where a.level in ('elevated', 'high', 'critical')
     order by a.score desc
  loop
    inc := public.security_open_incident(r.user_id, 'risk.score', r.level, r.score, r.signals);
    incidents := incidents + 1;

    -- High and critical: pause contact for a while — never sign-in, never the account.
    if r.level in ('high', 'critical') and not exists (
         select 1 from public.account_restrictions x
          where x.user_id = r.user_id and x.lifted_at is null and x.expires_at > now()) then
      if restricted >= run_cap then
        capped := true;
      elsif (select count(*) from public.account_restrictions x
              where x.user_id = r.user_id and x.created_at > now() - interval '24 hours') < user_cap then
        insert into public.account_restrictions (user_id, scope, reason, incident_id, expires_at)
          values (r.user_id, 'contact',
                  'Activité inhabituelle détectée automatiquement (score ' || r.score || '/100).',
                  inc, now() + make_interval(mins => minutes));
        restricted := restricted + 1;
        update public.security_incidents
           set response = 'contact paused for ' || minutes || ' minutes', updated_at = now()
         where id = inc;
        perform public.log_security_event('security.restriction.applied', 'medium', r.user_id,
          jsonb_build_object('incident', inc, 'minutes', minutes, 'score', r.score));
      end if;
    end if;

    -- Critical: a suspension is proposed to the founder, never applied here.
    if r.level = 'critical'
       and not exists (select 1 from public.account_reviews v where v.id = r.user_id and v.status = 'suspended')
       and not exists (select 1 from public.admin_actions a
                        where a.subject_type = 'account' and a.subject_id = r.user_id
                          and a.decision = 'suspend' and not a.applied and a.resolved_at is null) then
      insert into public.admin_actions (actor, subject_type, subject_id, decision, reason, detail, applied)
        values ('system', 'account', r.user_id, 'suspend',
                'Score de risque critique (' || r.score || '/100) : activité à examiner avant toute suspension.',
                jsonb_build_object('incident', inc, 'signals', r.signals), false);
      proposals := proposals + 1;
    end if;
  end loop;

  if capped then
    perform public.security_open_incident(null, 'system.restriction_cap', 'critical', null,
      jsonb_build_object('cap', run_cap, 'note', 'More accounts reached a high score than the per-run cap: automatic restriction stopped for this run.'));
    incidents := incidents + 1;
  end if;

  select jsonb_agg(jsonb_build_object('name', d.name, 'change', d.change)) into drift from public.security_drift() d;
  if drift is not null then
    perform public.security_open_incident(null, 'config.drift', 'critical', null,
      jsonb_build_object('changes', drift, 'count', jsonb_array_length(drift)));
    incidents := incidents + 1;
  end if;

  insert into public.admin_settings (key, value) values ('detection_last_run', to_jsonb(now()))
    on conflict (key) do update set value = excluded.value, updated_at = now();

  return jsonb_build_object('enabled', true, 'incidents', incidents, 'restricted', restricted,
                            'suspension_proposals', proposals, 'capped', capped,
                            'drift', coalesce(jsonb_array_length(drift), 0));
end;
$$;
revoke execute on function public.security_detect() from public, anon, authenticated;
grant execute on function public.security_detect() to service_role;

-- 7. What the founder reads, and how they answer --------------------------------
create or replace function public.admin_security_overview()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'generated_at', now(),
    'detection', jsonb_build_object(
      'enabled', public.admin_setting('detection_enabled'),
      'last_run', public.admin_setting('detection_last_run'),
      'thresholds', public.admin_setting('risk_thresholds'),
      'weights', public.admin_setting('risk_weights')),
    'events_24h', coalesce((select jsonb_object_agg(kind, n) from (
        select kind, count(*) n from public.security_events where at > now() - interval '24 hours' group by kind) x), '{}'::jsonb),
    'events_7d_by_severity', coalesce((select jsonb_object_agg(severity, n) from (
        select severity, count(*) n from public.security_events where at > now() - interval '7 days' group by severity) x), '{}'::jsonb),
    'open_incidents', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'opened_at', i.opened_at, 'rule', i.rule, 'severity', i.severity, 'score', i.score,
        'status', i.status, 'account', p.full_name, 'response', i.response, 'evidence', i.evidence)
        order by public.security_severity_rank(i.severity) desc, i.opened_at)
        from public.security_incidents i left join public.profiles p on p.id = i.user_id
       where i.status in ('open', 'acknowledged')), '[]'::jsonb),
    'active_restrictions', coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'account', p.full_name, 'until', x.expires_at, 'reason', x.reason, 'incident', x.incident_id))
        from public.account_restrictions x left join public.profiles p on p.id = x.user_id
       where x.lifted_at is null and x.expires_at > now()), '[]'::jsonb),
    'top_risk', coalesce((select jsonb_agg(jsonb_build_object(
        'account', p.full_name, 'score', a.score, 'level', a.level, 'signals', a.signals) order by a.score desc)
        from (select * from public.security_risk_assessment(interval '24 hours') order by score desc limit 10) a
        left join public.profiles p on p.id = a.user_id), '[]'::jsonb),
    'drift', coalesce((select jsonb_agg(jsonb_build_object('name', d.name, 'change', d.change)) from public.security_drift() d), '[]'::jsonb),
    'not_measured', jsonb_build_array(
      'API requests and rejections at the gateway: Supabase logs, not this database (log drain, risk R-04)',
      'quota refusals: rolled back with the refused insert',
      'reads: SELECT statements are not logged'));
$$;
revoke execute on function public.admin_security_overview() from public, anon, authenticated;
grant execute on function public.admin_security_overview() to service_role;

create or replace function public.admin_incident_update(p_incident bigint, p_status text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  i public.security_incidents;
begin
  if coalesce(p_status, '') not in ('acknowledged', 'resolved', 'dismissed') then
    raise exception 'unknown status' using errcode = '22023';
  end if;
  if p_status in ('resolved', 'dismissed') and coalesce(length(btrim(p_note)), 0) not between 5 and 600 then
    raise exception 'closing an incident needs a note (5 to 600 characters)' using errcode = '22023';
  end if;
  update public.security_incidents
     set status = p_status, updated_at = now(),
         resolved_at = case when p_status in ('resolved', 'dismissed') then now() end,
         resolution_note = coalesce(nullif(btrim(p_note), ''), resolution_note)
   where id = p_incident and status in ('open', 'acknowledged')
  returning * into i;
  if not found then
    raise exception 'no open incident with this number' using errcode = 'P0002';
  end if;
  insert into public.admin_actions (actor, subject_type, subject_id, decision, reason, detail)
    values ('founder', 'system', i.user_id, 'incident_' || p_status, nullif(btrim(p_note), ''),
            jsonb_build_object('incident', i.id, 'rule', i.rule));
  return jsonb_build_object('incident', i.id, 'status', i.status);
end;
$$;
revoke execute on function public.admin_incident_update(bigint, text, text) from public, anon, authenticated;
grant execute on function public.admin_incident_update(bigint, text, text) to service_role;

create or replace function public.admin_lift_restriction(p_restriction bigint, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.account_restrictions;
begin
  update public.account_restrictions
     set lifted_at = now(), lifted_by = 'founder'
   where id = p_restriction and lifted_at is null and expires_at > now()
  returning * into x;
  if not found then
    raise exception 'no active restriction with this number' using errcode = 'P0002';
  end if;
  insert into public.admin_actions (actor, subject_type, subject_id, decision, reason, detail)
    values ('founder', 'account', x.user_id, 'restriction_lifted', nullif(btrim(p_note), ''),
            jsonb_build_object('restriction', x.id, 'incident', x.incident_id));
  perform public.log_security_event('security.restriction.lifted', 'info', x.user_id,
    jsonb_build_object('restriction', x.id));
  return jsonb_build_object('restriction', x.id, 'lifted', true);
end;
$$;
revoke execute on function public.admin_lift_restriction(bigint, text) from public, anon, authenticated;
grant execute on function public.admin_lift_restriction(bigint, text) to service_role;

-- 8. Schedule (production only: pg_cron is not in the local replica) ------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('konnect-security-detect', '*/15 * * * *', 'select public.security_detect()');
  end if;
end;
$$;

-- 9. Baseline: what this schema is supposed to look like from now on ------------
select public.security_baseline_capture();
