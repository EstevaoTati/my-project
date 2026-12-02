-- Tests for supabase/migrations/20261202000000_security_detection.sql.
-- Run by supabase/tests/run-local.sh. Everything rolls back.
--   A moderate (forgotten PIN), B elevated (contact details), C high,
--   D elevated (payment anomaly), E critical. B is also an approved
--   prestataire, the target of the requests below.
begin;
create temp table t (n serial, step text, ok boolean, detail text) on commit drop;
grant insert, select on t to authenticated, anon;
grant usage on sequence t_n_seq to authenticated, anon;

do $$
declare
  ids uuid[] := (select array_agg(id order by created_at) from (select id, created_at from auth.users order by created_at limit 3) u);
  a uuid := ids[1]; b uuid := ids[2]; c uuid := ids[3];
  d uuid := '00000000-0000-4000-8000-0000000000dd';
  e uuid := '00000000-0000-4000-8000-0000000000ee';
  claims constant text := 'request.jwt.claims';
  r jsonb; v text; n int; m int; ok boolean;
  procedure_sig text;
begin
  insert into auth.users (id, email) values (d, 'd@example.test'), (e, 'e@example.test');
  insert into public.provider_listings (id, full_name, trade_id, zone, city, country, pricing, durations, bio, status)
    values (b, 'Prestataire B', 'plombier', 'Mpaka', 'Pointe-Noire', 'CG', '{"model":"quote"}', '{hours}', 'Plombier depuis dix ans.', 'approved')
    on conflict (id) do update set status = 'approved';

  -- The schema is as the migration left it.
  select count(*) into n from public.security_drift();
  insert into t(step, ok, detail) values ('no drift right after the migration', n = 0, n::text);

  -- Signals, as the platform records them.
  insert into public.security_events (kind, severity, user_id)
    select 'pin.wrong', 'low', a from generate_series(1, 5)
    union all select 'pin.locked', 'high', a
    union all select 'message.contact_masked', 'low', b from generate_series(1, 9)
    union all select 'message.contact_masked', 'low', c from generate_series(1, 12)
    union all select 'payment.amount_mismatch', 'high', d
    union all select 'pin.locked', 'high', e from generate_series(1, 2)
    union all select 'message.contact_masked', 'low', e from generate_series(1, 10);

  select string_agg(coalesce(x.level, '-') || ':' || coalesce(x.score::text, '-'), ' ' order by o.ord) into v
    from unnest(array[a, b, c, d, e]) with ordinality o(u, ord)
    left join public.security_risk_assessment() x on x.user_id = o.u;
  insert into t(step, ok, detail) values ('scores: forgotten PIN moderate, contact details elevated then high, payment anomaly elevated, combined critical',
    v = 'moderate:35 elevated:54 high:72 elevated:50 critical:90', v);
  insert into t(step, ok, detail) values ('volume counts only above its floor and three robust deviations',
    public.security_volume_points(29, 0, 0, 30, 8) = 0
      and public.security_volume_points(35, 30, 5, 30, 8) = 0
      and public.security_volume_points(40, 0, 0, 30, 8) = 40,
    public.security_volume_points(40, 0, 0, 30, 8)::text);

  -- Detection and proportional response.
  r := public.security_detect();
  insert into t(step, ok, detail) values ('elevated and above open incidents; high and critical pause contact; critical proposes a suspension',
    (r ->> 'incidents')::int = 4 and (r ->> 'restricted')::int = 2 and (r ->> 'suspension_proposals')::int = 1, r::text);
  select count(*) into n from public.security_incidents where user_id = a;
  insert into t(step, ok, detail) values ('a moderate score is monitored, not an incident', n = 0, n::text);

  perform set_config(claims, json_build_object('sub', c, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    insert into public.service_requests (provider_id, slot, amount, idempotency_key) values (b, 'Demain', 5000, 'detect-c-0000001');
    insert into t(step, ok) values ('a paused account cannot send a request', false);
  exception when others then
    insert into t(step, ok, detail) values ('a paused account cannot send a request', sqlerrm = 'this account is temporarily restricted', sqlerrm);
  end;
  perform set_config(claims, json_build_object('sub', a, 'role', 'authenticated')::text, true);
  insert into public.service_requests (provider_id, slot, amount, idempotency_key) values (b, 'Demain', 5000, 'detect-a-0000001');
  insert into t(step, ok) values ('an account that is not paused is not affected', true);
  execute 'reset role';
  perform set_config(claims, '', true);
  insert into t(step, ok) values ('the pause covers messages too',
    exists (select 1 from pg_trigger where tgname = 'account_active_guard' and tgrelid = 'public.request_messages'::regclass));

  select count(*) into n from public.admin_actions where subject_id = e and decision = 'suspend' and not applied and actor = 'system';
  select count(*) into m from public.account_reviews where id = e and status = 'suspended';
  insert into t(step, ok, detail) values ('a critical score only proposes the suspension: the founder decides', n = 1 and m = 0, n || '/' || m);

  r := public.security_detect();
  select count(*) into n from public.security_incidents where status = 'open';
  select count(*) into m from public.account_restrictions;
  insert into t(step, ok, detail) values ('running again duplicates nothing', n = 4 and m = 2 and (r ->> 'suspension_proposals')::int = 0, n || ' incidents, ' || m || ' restrictions');

  insert into public.security_events (kind, severity, user_id) select 'message.contact_masked', 'low', b from generate_series(1, 5);
  perform public.security_detect();
  select severity into v from public.security_incidents where user_id = b and status = 'open';
  select count(*) into n from public.account_restrictions where user_id = b;
  insert into t(step, ok, detail) values ('an incident is raised, not duplicated, when the score rises', v = 'high' and n = 1, v || '/' || n);

  -- Responses end: they expire, and the founder can lift them.
  update public.account_restrictions set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where user_id = c;
  perform set_config(claims, json_build_object('sub', c, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.service_requests (provider_id, slot, amount, idempotency_key) values (b, 'Demain', 5000, 'detect-c-0000002');
  insert into t(step, ok) values ('a pause expires on its own', true);
  execute 'reset role';
  select id into n from public.account_restrictions where user_id = e;
  r := public.admin_lift_restriction(n, 'Vérifié avec la personne.');
  perform set_config(claims, json_build_object('sub', e, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.service_requests (provider_id, slot, amount, idempotency_key) values (b, 'Demain', 5000, 'detect-e-0000001');
  insert into t(step, ok) values ('the founder can lift a pause at once', true);
  execute 'reset role';
  perform set_config(claims, '', true);
  select count(*) into n from public.admin_actions where subject_id = e and decision = 'restriction_lifted' and actor = 'founder';
  insert into t(step, ok, detail) values ('and the lifting is in the journal', n = 1, n::text);

  -- The engine cannot be turned into a mass lock-out.
  update public.admin_settings set value = '0' where key = 'max_restrictions_per_run';
  insert into public.security_events (kind, severity, user_id) select 'message.contact_masked', 'low', a from generate_series(1, 10);
  r := public.security_detect();
  select count(*) into n from public.account_restrictions where user_id = a;
  insert into t(step, ok, detail) values ('beyond the per-run cap nobody else is paused, and a critical system incident says why',
    n = 0 and (r ->> 'capped')::boolean
      and exists (select 1 from public.security_incidents where rule = 'system.restriction_cap' and severity = 'critical' and status = 'open'),
    r::text);
  update public.admin_settings set value = '10' where key = 'max_restrictions_per_run';

  -- Configuration drift.
  execute $f$create or replace function public.mark_read(p_request uuid) returns void language sql security definer set search_path = '' as $b$ select null::void; $b$ $f$;
  select string_agg(name || ':' || change, ',') into v from public.security_drift();
  insert into t(step, ok, detail) values ('a function changed by hand shows as drift', v = 'function:mark_read(p_request uuid):modified', v);
  perform public.security_detect();
  perform public.security_detect();
  select count(*) into n from public.security_incidents where rule = 'config.drift' and status = 'open' and user_id is null;
  insert into t(step, ok, detail) values ('and opens one critical incident, not one per run', n = 1, n::text);

  -- What the founder reads, and how they answer.
  r := public.admin_security_overview();
  insert into t(step, ok, detail) values ('the overview lists incidents, restrictions, scores and drift, and says what it does not measure',
    jsonb_array_length(r -> 'open_incidents') >= 6 and jsonb_array_length(r -> 'top_risk') >= 5
      and jsonb_array_length(r -> 'drift') = 1 and jsonb_array_length(r -> 'not_measured') = 3
      and (r -> 'events_24h' ->> 'message.contact_masked')::int >= 36,
    (r -> 'events_24h')::text);
  select id into n from public.security_incidents where user_id = d;
  begin
    perform public.admin_incident_update(n, 'dismissed');
    insert into t(step, ok) values ('closing an incident needs a note', false);
  exception when others then
    insert into t(step, ok, detail) values ('closing an incident needs a note', sqlerrm like 'closing an incident needs a note%', sqlerrm);
  end;
  r := public.admin_incident_update(n, 'resolved', 'Écart de montant expliqué par l''opérateur.');
  select status into v from public.security_incidents where id = n;
  insert into t(step, ok, detail) values ('the founder resolves it, and that is in the journal',
    v = 'resolved' and exists (select 1 from public.admin_actions where decision = 'incident_resolved' and detail ->> 'incident' = n::text), v);

  update public.admin_settings set value = 'false' where key = 'detection_enabled';
  r := public.security_detect();
  insert into t(step, ok, detail) values ('detection can be switched off', r = '{"enabled": false}'::jsonb, r::text);

  -- Nobody but the service role.
  perform set_config(claims, json_build_object('sub', c, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  ok := true;
  foreach procedure_sig in array array['public.security_detect()', 'public.admin_security_overview()',
      'public.security_risk_assessment(interval)', 'public.security_fingerprint()', 'public.security_drift()',
      'public.admin_lift_restriction(bigint, text)', 'public.admin_incident_update(bigint, text, text)',
      'public.security_baseline_capture()'] loop
    ok := ok and not has_function_privilege('authenticated', procedure_sig, 'execute')
              and not has_function_privilege('anon', procedure_sig, 'execute');
  end loop;
  insert into t(step, ok) values ('no detection or response function is callable by users', ok);
  begin
    select count(*) into n from public.security_incidents;
    insert into t(step, ok) values ('nor are incidents readable', false);
  exception when insufficient_privilege then
    insert into t(step, ok) values ('nor are incidents readable', true);
  end;
  begin
    select count(*) into n from public.account_restrictions;
    insert into t(step, ok) values ('nor restrictions', false);
  exception when insufficient_privilege then
    insert into t(step, ok) values ('nor restrictions', true);
  end;
  execute 'reset role';
end $$;

select n, ok, step, coalesce(detail, '') from t order by n;
rollback;
