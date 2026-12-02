-- Tests for supabase/migrations/20261201000000_security_round2.sql.
-- Run by supabase/tests/run-local.sh. Everything rolls back.
--   A: a client. B: an approved prestataire.
begin;
create temp table t (n serial, step text, ok boolean, detail text) on commit drop;
grant insert, select on t to authenticated, anon;
grant usage on sequence t_n_seq to authenticated, anon;

do $$
declare
  a uuid := (select id from auth.users order by created_at limit 1);
  b uuid := (select u.id from auth.users u
              where u.id <> (select id from auth.users order by created_at limit 1)
                and not exists (select 1 from public.provider_listings l where l.id = u.id)
              order by u.created_at limit 1);
  claims constant text := 'request.jwt.claims';
  st record; n int; v text; ok boolean;
begin
  -- F-17: the attempt is reserved before the PIN is compared --------------------
  delete from public.user_pin_security where user_id = a;
  for i in 1..4 loop
    select * into st from public.pin_begin_attempt(a);
  end loop;
  insert into t(step, ok, detail) values ('four reservations: allowed, counted, not locked',
    st.allowed and st.failed_attempts = 4 and st.locked_until is null, st::text);
  select * into st from public.pin_begin_attempt(a);
  insert into t(step, ok, detail) values ('the fifth is allowed and sets the lock at once',
    st.allowed and st.failed_attempts = 5 and st.locked_until > now() + interval '14 minutes', st::text);
  select * into st from public.pin_begin_attempt(a);
  insert into t(step, ok, detail) values ('a sixth, arriving meanwhile, is refused without being evaluated',
    not st.allowed and st.locked_until > now(), st::text);
  select count(*) into n from public.security_events where kind = 'pin.locked' and user_id = a and at > now() - interval '1 minute';
  insert into t(step, ok, detail) values ('the lock is logged', n >= 1, n::text);
  select * into st from public.pin_register_attempt(a, true);
  insert into t(step, ok, detail) values ('a correct PIN still clears the lock', st.locked_until is null and st.failed_attempts = 0, st::text);
  select * into st from public.pin_begin_attempt(a);
  insert into t(step, ok, detail) values ('and the count starts again', st.allowed and st.failed_attempts = 1, st::text);

  perform set_config(claims, json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    perform public.pin_begin_attempt(a);
    insert into t(step, ok) values ('a signed-in user cannot reserve attempts', false);
  exception when insufficient_privilege then
    insert into t(step, ok) values ('a signed-in user cannot reserve attempts', true);
  end;
  execute 'reset role';
  execute 'set local role anon';
  begin
    perform public.pin_begin_attempt(a);
    insert into t(step, ok) values ('nor can anon', false);
  exception when insufficient_privilege then
    insert into t(step, ok) values ('nor can anon', true);
  end;
  execute 'reset role';
  perform set_config(claims, '', true);

  -- F-19: an approved listing cannot be changed without review -----------------
  update public.profiles set country = 'CG', city = 'Pointe-Noire', profiles = array['prestataire'] where id = b;
  perform set_config(claims, json_build_object('sub', b, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.provider_listings (id, full_name, trade_id, zone, city, country, pricing, durations, bio)
    values (b, 'Bernard Mabiala', 'plombier', 'Mpaka, appelez le 06 123 45 67', 'Pointe-Noire', 'CG',
            '{"model":"hourly","amount":15000}', '{hours}', 'Plombier. WhatsApp +242 06 987 65 43 ou bernard@mail.cg, www.bernard.cg');
  execute 'reset role';
  select zone || ' | ' || bio into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('phone numbers, e-mails and links are masked when a listing is written',
    v like '%•••%' and v not like '%123 45 67%' and v not like '%987 65 43%' and v not like '%@mail%' and v not like '%www.%', v);
  select count(*) into n from public.security_events where kind = 'listing.contact_masked' and user_id = b;
  insert into t(step, ok, detail) values ('and the masking is logged', n >= 1, n::text);

  update public.provider_listings set status = 'approved' where id = b; -- 242Konnect approves
  select status into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('an approval by 242Konnect is not undone by the guard', v = 'approved', v);

  execute 'set local role authenticated';
  update public.provider_listings set bio = 'Plombier depuis dix ans. Dépannage rapide.' where id = b;
  execute 'reset role';
  select status into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('a biography edit stays listed', v = 'approved', v);

  execute 'set local role authenticated';
  update public.provider_listings set bio = 'Appelez-moi au 801-555-0100.' where id = b;
  execute 'reset role';
  select bio into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('but a number added to it is masked', v not like '%555%', v);

  execute 'set local role authenticated';
  update public.provider_listings set trade_id = 'electricien' where id = b;
  execute 'reset role';
  select status into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('changing the trade sends it back to review', v = 'pending', v);

  update public.provider_listings set status = 'approved' where id = b;
  execute 'set local role authenticated';
  update public.provider_listings set full_name = '242Konnect Assistance' where id = b;
  execute 'reset role';
  select status into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('changing the name does too', v = 'pending', v);

  update public.provider_listings set status = 'approved' where id = b;
  execute 'set local role authenticated';
  update public.provider_listings set full_name = '242konnect assistance ' where id = b;
  execute 'reset role';
  select status into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('a change of case or spacing does not', v = 'approved', v);

  execute 'set local role authenticated';
  update public.provider_listings set country = 'US' where id = b;
  execute 'reset role';
  select status into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('changing the country does too', v = 'pending', v);
  select count(*) into n from public.security_events where kind = 'listing.back_to_review' and user_id = b;
  insert into t(step, ok, detail) values ('each return to review is logged', n = 3, n::text);

  execute 'set local role authenticated';
  begin
    update public.provider_listings set status = 'approved' where id = b;
    insert into t(step, ok) values ('the prestataire still cannot approve themselves', false);
  exception when insufficient_privilege then
    insert into t(step, ok) values ('the prestataire still cannot approve themselves', true);
  end;
  execute 'reset role';
  perform set_config(claims, '', true);

  -- F-20: the http extension is not callable by API roles --------------------------
  select coalesce(bool_and(not has_function_privilege('anon', p.oid, 'execute')
                           and not has_function_privilege('authenticated', p.oid, 'execute')), true)
    into ok
    from pg_proc p join pg_depend d on d.objid = p.oid and d.deptype = 'e'
    join pg_extension x on x.oid = d.refobjid and x.extname = 'http';
  insert into t(step, ok, detail) values ('the http extension is not executable by anon or signed-in users',
    ok, case when exists (select 1 from pg_extension where extname = 'http') then 'installed' else 'not installed here' end);
end $$;

select n, ok, step, coalesce(detail, '') from t order by n;
rollback;
