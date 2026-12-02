-- 242Konnect — revue de sécurité n°2 (1er et 2 décembre 2026).
--
-- À coller dans Supabase → SQL Editor → New query, puis « Run ».
-- Identique à supabase/migrations/20261201000000_security_round2.sql, testé
-- sur la copie locale de la base (175/175). Ajoute deux fonctions et un
-- déclencheur, en remplace une, retire un droit d'exécution ; ne modifie ni
-- ne supprime aucune donnée. Peut être relancé sans risque.
--
-- L'éditeur affichera un avertissement (« destructive operation ») : il vient
-- de « drop trigger if exists », qui remplace le déclencheur par lui-même
-- pour que le fichier soit relançable. Confirmer.
--
-- Résultat attendu en bas : une ligne, quatre « true ».

begin;

-- F-17 -----------------------------------------------------------------------
create or replace function public.pin_begin_attempt(p_user uuid)
returns table (allowed boolean, failed_attempts smallint, locked_until timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.user_pin_security;
  recent_locks integer;
begin
  insert into public.user_pin_security (user_id) values (p_user) on conflict (user_id) do nothing;
  -- One reservation at a time per account: this row lock is what makes a
  -- burst of parallel requests count one by one.
  select * into s from public.user_pin_security where user_id = p_user for update;

  if s.locked_until is not null and s.locked_until > now() then
    return query select false, s.failed_attempts, s.locked_until;
    return;
  end if;

  if s.failed_attempts + 1 >= 5 then
    -- The last attempt of the window: it is evaluated, and the lock is set
    -- now so that nothing arriving meanwhile is. A correct PIN on this
    -- attempt clears the lock again (pin_register_attempt(true)).
    select count(*) into recent_locks
      from public.security_events e
     where e.kind = 'pin.locked' and e.user_id = p_user and e.at > now() - interval '24 hours';
    update public.user_pin_security
       set failed_attempts = 0,
           locked_until = now() + case when recent_locks >= 2 then interval '24 hours' else interval '15 minutes' end,
           updated_at = now()
     where user_id = p_user returning * into s;
    perform public.log_security_event('pin.locked', 'high', p_user,
      jsonb_build_object('until', s.locked_until, 'previous_locks_24h', recent_locks));
    return query select true, 5::smallint, s.locked_until;
    return;
  end if;

  update public.user_pin_security
     set failed_attempts = s.failed_attempts + 1, updated_at = now()
   where user_id = p_user returning * into s;
  return query select true, s.failed_attempts, null::timestamptz;
end;
$$;
revoke execute on function public.pin_begin_attempt(uuid) from public, anon, authenticated;
grant execute on function public.pin_begin_attempt(uuid) to service_role;

-- F-19 -----------------------------------------------------------------------
-- Security definer, like request_message_mask(): it calls the shared masking
-- function and writes to the security log, neither of which the prestataire
-- may do directly. Its order relative to provider_listing_touch does not
-- matter: neither undoes what the other sets.
create or replace function public.provider_listing_review_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  masked_name text := public.mask_contact_details(new.full_name);
  masked_zone text := public.mask_contact_details(new.zone);
  masked_bio  text := public.mask_contact_details(new.bio);
begin
  if masked_name is distinct from new.full_name
     or masked_zone is distinct from new.zone
     or masked_bio is distinct from new.bio then
    new.full_name := masked_name;
    new.zone := masked_zone;
    new.bio := masked_bio;
    perform public.log_security_event('listing.contact_masked', 'low', new.id,
      jsonb_build_object('listing', new.id));
  end if;

  -- Only the prestataire's own edits: a status set by 242Konnect (service
  -- role, no auth.uid()) passes as it is.
  if tg_op = 'UPDATE' and auth.uid() is not null
     and old.status = 'approved' and new.status = 'approved'
     and (new.trade_id is distinct from old.trade_id
          or new.country is distinct from old.country
          or lower(btrim(new.full_name)) is distinct from lower(btrim(old.full_name))) then
    new.status := 'pending';
    new.refusal_reason := null;
    perform public.log_security_event('listing.back_to_review', 'info', new.id,
      jsonb_build_object('listing', new.id,
        'trade_changed', new.trade_id is distinct from old.trade_id,
        'country_changed', new.country is distinct from old.country,
        'name_changed', lower(btrim(new.full_name)) is distinct from lower(btrim(old.full_name))));
  end if;
  return new;
end;
$$;
revoke execute on function public.provider_listing_review_guard() from public, anon, authenticated;

drop trigger if exists provider_listing_review_guard on public.provider_listings;
create trigger provider_listing_review_guard
  before insert or update on public.provider_listings
  for each row execute function public.provider_listing_review_guard();

-- F-20 -----------------------------------------------------------------------
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      join pg_depend d on d.objid = p.oid and d.deptype = 'e'
      join pg_extension x on x.oid = d.refobjid and x.extname = 'http'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end;
$$;

-- F-22 -----------------------------------------------------------------------
create or replace function public.enforce_user_quota()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  n   integer;
begin
  if uid is null then
    return new;
  end if;
  -- One count at a time per account and table, held until this transaction
  -- ends: a parallel insert from the same account waits, then counts this
  -- row once it is committed. Without it a burst all saw the same total.
  perform pg_advisory_xact_lock(hashtextextended(tg_table_name || ':' || uid::text, 0));
  execute format('select count(*) from %s where %I = $1 and %I > now() - $2::interval',
                 tg_relid::regclass, tg_argv[0], tg_argv[1])
     into n
    using uid, tg_argv[2];
  if n >= tg_argv[3]::integer then
    raise exception 'rate_limited: too many % in %', tg_table_name, tg_argv[2]
      using errcode = 'P0001', hint = 'Réessayez plus tard.';
  end if;
  return new;
end;
$$;

-- If the detection engine (2026-12-02) is already installed, record these
-- changes as the reviewed state, so they are not reported as drift.
do $$
begin
  if to_regprocedure('public.security_baseline_capture()') is not null then
    perform public.security_baseline_capture();
  end if;
end;
$$;

commit;

select
  to_regprocedure('public.pin_begin_attempt(uuid)') is not null
    and not has_function_privilege('authenticated', 'public.pin_begin_attempt(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.pin_begin_attempt(uuid)', 'execute') as pin_atomique,
  exists (select 1 from pg_trigger where tgname = 'provider_listing_review_guard' and not tgisinternal) as garde_annonces,
  -- Effective access: calling a function needs both execute on it and usage
  -- on its schema. On Supabase the public execute grant is supabase_admin's
  -- and cannot be revoked from the SQL editor (postgres); usage on the
  -- extensions schema is what keeps users out.
  coalesce((select bool_and(not (has_function_privilege(r, p.oid, 'execute') and has_schema_privilege(r, p.pronamespace, 'usage')))
              from pg_proc p join pg_depend d on d.objid = p.oid and d.deptype = 'e'
              join pg_extension x on x.oid = d.refobjid and x.extname = 'http',
              unnest(array['anon', 'authenticated']) r), true) as http_ferme,
  pg_get_functiondef('public.enforce_user_quota()'::regprocedure) like '%pg_advisory_xact_lock%' as quotas_serialises,
  to_regprocedure('public.security_drift()') is null
    or not exists (select 1 from public.security_drift()) as aucune_derive;
