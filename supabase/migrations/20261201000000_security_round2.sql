-- Security review, round 2 (2026-12-01). Findings F-17, F-19 and F-20 in
-- docs/security/assessment.md.
--
-- F-17 · High — The PIN lockout could be outrun by parallel requests.
--   The pin function checked the lock, spent ~100 ms on PBKDF2, then counted
--   the wrong guess. Requests sent at the same moment all passed the check
--   before any of them was counted, so a burst of N requests tested N PINs
--   per lockout window instead of 5 — and a correct guess among them cleared
--   the lock. pin_begin_attempt() now reserves the attempt *before* the PIN is
--   compared, under a row lock: the fifth reservation sets the lock, and every
--   request after it is refused without being evaluated. The pin function v8
--   calls it; pin_register_attempt() stays for compatibility and for success.
--
-- F-19 · Medium — An approved listing could be changed without review.
--   Approval looked at one version of the listing; afterwards the prestataire
--   could add a phone number to the biography, or switch to another trade,
--   country or name, and stay listed. Now, on every write:
--     - phone numbers, e-mail addresses and links are masked in the name,
--       zone and biography, exactly as in conversations;
--     - changing the trade, the country or the name of an approved listing
--       sends it back to review (pending), out of the directory.
--   Biography and price edits stay live: they are reviewed on the agent's
--   next pass (admin_queue reports them as edited_after_approval).
--
-- F-20 · Medium (defence in depth) — extensions.http* executable by anon.
--   The pgsql-http extension (installed for Mwinda Digital's reference data)
--   lets SQL make outbound HTTP requests, and its functions were executable
--   by anon and authenticated. They are not reachable today — the extensions
--   schema is not exposed by the API and no public function passes input to
--   them — but one configuration change would make the database an SSRF
--   relay. Only the owner and the service role keep them.
--
-- F-22 · Medium — The per-user quotas could be outrun by parallel requests.
--   enforce_user_quota() counted the caller's recent rows, then let the insert
--   through. Concurrent transactions cannot see each other's uncommitted rows,
--   so a burst all counted the same total: 60 overlapping messages were all
--   stored against a quota of 20 a minute (found on 2026-12-02 by applying
--   a race-condition checklist from a third-party security skills library).
--   Same for requests (20/hour), consents and data requests. The count now
--   runs under a transaction-scoped advisory lock per table and user, so
--   bursts from one account are counted one by one; other accounts are not
--   slowed.
--
-- Additive. Tests: supabase/tests/security_round2_tests.sql, plus parallel
-- PIN and quota tests in run-local.sh.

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
