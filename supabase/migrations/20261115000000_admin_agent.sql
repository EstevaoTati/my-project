-- The administrator agent's database layer.
--
-- The founder asked for an agent that administers every account — approves
-- prestataires and particuliers against the opening criteria, follows up the
-- contacts between them — connected to Supabase and invisible on the
-- platform. The agent itself (a Claude agent, .claude/agents/konnect-admin.md)
-- lives outside the app. This is what it is allowed to do, and nothing else:
--
--   admin_queue()            what needs a decision, with the minimum of
--                            personal data: no e-mail, phone, address, birth
--                            date or document ever leaves the database
--   admin_decide_listing()   approve / hold / refuse a prestataire's listing
--   admin_decide_account()   mark an account checked, or suspend it
--   admin_note()             write an observation in the journal
--   admin_resolve()          the founder confirms or dismisses a proposal
--   admin_dashboard()        the figures of the back office
--
-- Guardrails are in the database, not in the agent's instructions:
--   - an approval is refused unless every objective criterion is met
--     (admin_listing_criteria); the agent's judgement can only add caution
--   - admin_settings.agent_mode decides what the agent applies itself:
--       observe     nothing; every decision is a proposal for the founder
--       supervised  approvals and holds are applied; a refusal or a
--                   suspension — which costs a real person something if
--                   wrong — waits for the founder (default)
--       auto        everything, within the daily caps
--   - admin_settings.agent_enabled = false stops it at once
--   - every decision, applied or proposed, is in admin_actions (append-only)
--   - a suspended account can no longer create requests, write messages or
--     publish a listing; nothing is ever deleted
--
-- No account is visible for the agent on the platform: it has no profile, no
-- listing, no session. It acts through the service role.
--
-- Additive. Tests: supabase/tests/admin_agent_tests.sql.

-- 1. The switch and the dials ------------------------------------------------
create table if not exists public.admin_settings (
  key        text primary key check (key ~ '^[a-z_]{3,40}$'),
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
comment on table public.admin_settings is
  '242Konnect administrator agent: switch, mode and thresholds. Service role only.';
alter table public.admin_settings enable row level security;
revoke all on public.admin_settings from public, anon, authenticated;
grant select, insert, update on public.admin_settings to service_role;

insert into public.admin_settings (key, value) values
  ('agent_enabled',           'true'),
  ('agent_mode',              '"supervised"'),
  ('min_bio_length',          '20'),
  ('require_document',        'false'),
  ('max_refusals_per_day',    '10'),
  ('max_suspensions_per_day', '3')
on conflict (key) do nothing;

-- 2. Account status ----------------------------------------------------------
-- A separate table rather than a column of profiles: a user may update their
-- own profile row, and this must never be theirs to write.
create table if not exists public.account_reviews (
  id                   uuid primary key references auth.users (id) on delete cascade,
  status               text not null default 'active' check (status in ('active', 'suspended')),
  reason               text check (reason is null or length(reason) between 5 and 300),
  -- What the account and the listing looked like when last reviewed, so an
  -- edit made afterwards comes back to the queue and a sign-in does not.
  account_checked_at   timestamptz,
  account_fingerprint  text,
  listing_reviewed_at  timestamptz,
  listing_fingerprint  text,
  updated_at           timestamptz not null default now()
);
comment on table public.account_reviews is
  '242Konnect account status and review marks. Written by the admin functions only; a user reads their own row.';
alter table public.account_reviews enable row level security;
drop policy if exists "account review: own row" on public.account_reviews;
create policy "account review: own row" on public.account_reviews
  for select to authenticated using ((select auth.uid()) = id);
revoke all on public.account_reviews from public, anon, authenticated;
grant select on public.account_reviews to authenticated;
grant select, insert, update on public.account_reviews to service_role;

-- 3. The journal -------------------------------------------------------------
create table if not exists public.admin_actions (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  actor        text not null check (actor in ('agent', 'founder', 'system')),
  subject_type text not null check (subject_type in ('listing', 'account', 'request', 'system')),
  -- No foreign key: the journal outlives the account it is about.
  subject_id   uuid,
  decision     text not null check (decision ~ '^[a-z_]{2,30}$'),
  reason       text check (reason is null or length(reason) <= 600),
  detail       jsonb not null default '{}'::jsonb
               check (jsonb_typeof(detail) = 'object' and pg_column_size(detail) <= 8000),
  -- false: a proposal waiting for the founder.
  applied      boolean not null default true,
  resolution   text check (resolution in ('confirmed', 'dismissed')),
  resolved_at  timestamptz
);
comment on table public.admin_actions is
  '242Konnect administration journal. Append-only: a proposal can be resolved once, nothing else changes. Service role only.';
create index if not exists admin_actions_at_idx      on public.admin_actions (at desc);
create index if not exists admin_actions_subject_idx on public.admin_actions (subject_id, at desc);
create index if not exists admin_actions_open_idx    on public.admin_actions (at desc) where not applied and resolved_at is null;
alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from public, anon, authenticated;
grant select on public.admin_actions to service_role;

create or replace function public.admin_actions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and old.resolved_at is null and not old.applied
     and new.resolved_at is not null and new.resolution is not null
     and (to_jsonb(new) - 'resolution' - 'resolved_at') = (to_jsonb(old) - 'resolution' - 'resolved_at') then
    return new;
  end if;
  raise exception 'admin_actions is append-only' using errcode = '42501';
end;
$$;
revoke execute on function public.admin_actions_guard() from public, anon, authenticated;
drop trigger if exists admin_actions_guard on public.admin_actions;
create trigger admin_actions_guard
  before update or delete on public.admin_actions
  for each row execute function public.admin_actions_guard();

-- 4. A suspended account is stopped at the door --------------------------------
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
  return new;
end;
$$;
revoke execute on function public.account_active_guard() from public, anon, authenticated;

drop trigger if exists account_active_guard on public.service_requests;
create trigger account_active_guard
  before insert on public.service_requests
  for each row execute function public.account_active_guard();
drop trigger if exists account_active_guard on public.request_messages;
create trigger account_active_guard
  before insert on public.request_messages
  for each row execute function public.account_active_guard();
drop trigger if exists account_active_guard on public.provider_listings;
create trigger account_active_guard
  before insert or update on public.provider_listings
  for each row execute function public.account_active_guard();

-- 5. The objective criteria ----------------------------------------------------
create or replace function public.admin_setting(p_key text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select value from public.admin_settings where key = p_key;
$$;
revoke execute on function public.admin_setting(text) from public, anon, authenticated;
grant execute on function public.admin_setting(text) to service_role;

-- What every account needs, whatever its profile. Returns the criteria that
-- are NOT met; an empty array is a complete account.
create or replace function public.admin_account_criteria(p_user uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p      public.profiles;
  failed text[] := '{}';
begin
  select * into p from public.profiles where id = p_user;
  if not found then
    return array['no_profile'];
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and u.email_confirmed_at is not null) then
    failed := array_append(failed, 'email_not_verified');
  end if;
  if coalesce(p.full_name, '') !~ '[[:alpha:]]{2}' then
    failed := array_append(failed, 'name_missing');
  end if;
  if coalesce(p.phone, '') = '' then
    failed := array_append(failed, 'phone_missing');
  end if;
  if coalesce(p.country, '') not in ('CG', 'US') then
    failed := array_append(failed, 'country_missing');
  end if;
  if btrim(coalesce(p.city, '')) = '' then
    failed := array_append(failed, 'city_missing');
  end if;
  if 'particulier' = any (p.profiles)
     and btrim(coalesce(p.particulier ->> 'address', '')) = '' then
    failed := array_append(failed, 'address_missing');
  end if;
  -- The latest answer counts: a consent can be withdrawn by a newer row.
  if not coalesce((select c.granted from public.consent_records c
                    where c.user_id = p_user and c.kind = 'terms'
                    order by c.accepted_at desc, c.id desc limit 1), false) then
    failed := array_append(failed, 'terms_not_accepted');
  end if;
  if not coalesce((select c.granted from public.consent_records c
                    where c.user_id = p_user and c.kind = 'privacy'
                    order by c.accepted_at desc, c.id desc limit 1), false) then
    failed := array_append(failed, 'privacy_not_accepted');
  end if;
  return failed;
end;
$$;
revoke execute on function public.admin_account_criteria(uuid) from public, anon, authenticated;
grant execute on function public.admin_account_criteria(uuid) to service_role;

-- A birth date as the app has stored it over time: ISO, or day/month/year.
create or replace function public.admin_parse_birth_date(p_text text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_text ~ '^\d{4}-\d{2}-\d{2}' then
    return to_date(left(p_text, 10), 'YYYY-MM-DD');
  elsif p_text ~ '^\d{2}/\d{2}/\d{4}$' then
    return to_date(p_text, 'DD/MM/YYYY');
  end if;
  return null;
exception when others then
  return null;
end;
$$;
revoke execute on function public.admin_parse_birth_date(text) from public, anon, authenticated;

-- What a prestataire's listing needs before clients may see it. Terms and
-- privacy are not asked again here: the provider contract covers the listing,
-- and the account criteria report the rest separately.
create or replace function public.admin_listing_criteria(p_user uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  l      public.provider_listings;
  p      public.profiles;
  d      jsonb;
  born   date;
  failed text[] := '{}';
begin
  select * into l from public.provider_listings where id = p_user;
  if not found then
    return array['no_listing'];
  end if;
  select * into p from public.profiles where id = p_user;
  if not found then
    return array['no_profile'];
  end if;
  d := p.prestataire;

  if exists (select 1 from public.account_reviews r where r.id = p_user and r.status = 'suspended') then
    failed := array_append(failed, 'account_suspended');
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and u.email_confirmed_at is not null) then
    failed := array_append(failed, 'email_not_verified');
  end if;
  if not ('prestataire' = any (p.profiles)) then
    failed := array_append(failed, 'not_a_prestataire');
  end if;
  if coalesce(l.full_name, '') !~ '[[:alpha:]]{2}' then
    failed := array_append(failed, 'name_missing');
  end if;
  if l.avatar_url is null and p.avatar_url is null then
    failed := array_append(failed, 'photo_missing');
  end if;
  if l.trade_id !~ '^[a-z0-9-]{2,64}$' then
    failed := array_append(failed, 'trade_invalid');
  end if;
  if length(btrim(l.zone)) < 3 then
    failed := array_append(failed, 'zone_missing');
  end if;
  if btrim(l.city) = '' then
    failed := array_append(failed, 'city_missing');
  end if;
  if l.country is distinct from p.country then
    failed := array_append(failed, 'country_mismatch');
  end if;
  if coalesce(l.pricing ->> 'model', '') not in ('fixed', 'from', 'hourly', 'quote') then
    failed := array_append(failed, 'pricing_missing');
  elsif l.pricing ->> 'model' <> 'quote'
        and not coalesce((l.pricing ->> 'amount') ~ '^[0-9]+(\.[0-9]+)?$' and (l.pricing ->> 'amount')::numeric > 0, false) then
    failed := array_append(failed, 'pricing_amount_missing');
  end if;
  if cardinality(l.durations) = 0 then
    failed := array_append(failed, 'durations_missing');
  end if;
  if length(btrim(l.bio)) < coalesce((public.admin_setting('min_bio_length'))::int, 20) then
    failed := array_append(failed, 'bio_too_short');
  end if;

  if jsonb_typeof(d) is distinct from 'object' then
    failed := array_append(failed, 'dossier_missing');
  else
    born := public.admin_parse_birth_date(d ->> 'birthDate');
    if born is null then
      failed := array_append(failed, 'birth_date_missing');
    elsif born > (current_date - interval '16 years') then
      failed := array_append(failed, 'under_16');
    end if;
    if coalesce((public.admin_setting('require_document'))::boolean, false)
       and jsonb_array_length(case when jsonb_typeof(d -> 'documents') = 'array' then d -> 'documents' else '[]'::jsonb end) = 0 then
      failed := array_append(failed, 'document_missing');
    end if;
  end if;

  if not coalesce((select c.granted from public.consent_records c
                    where c.user_id = p_user and c.kind = 'provider_contract'
                    order by c.accepted_at desc, c.id desc limit 1), false) then
    failed := array_append(failed, 'contract_not_signed');
  end if;
  return failed;
end;
$$;
revoke execute on function public.admin_listing_criteria(uuid) from public, anon, authenticated;
grant execute on function public.admin_listing_criteria(uuid) to service_role;

-- What a review looked at. A sign-in republishes the same listing and must
-- not bring it back to the queue; an edit must.
create or replace function public.admin_listing_fingerprint(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select md5(concat_ws('|', l.full_name, l.trade_id, l.zone, l.city, l.country, coalesce(l.pricing::text, ''),
                       array_to_string(l.durations, ','), l.bio, md5(coalesce(l.avatar_url, '')),
                       md5(coalesce((p.prestataire - 'verified' - 'submittedAt')::text, ''))))
    from public.provider_listings l
    left join public.profiles p on p.id = l.id
   where l.id = p_user;
$$;
revoke execute on function public.admin_listing_fingerprint(uuid) from public, anon, authenticated;

create or replace function public.admin_account_fingerprint(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select md5(concat_ws('|', p.full_name, p.email, p.phone, p.country, coalesce(p.state, ''), coalesce(p.city, ''),
                       array_to_string(p.profiles, ','), coalesce(p.particulier ->> 'address', '')))
    from public.profiles p
   where p.id = p_user;
$$;
revoke execute on function public.admin_account_fingerprint(uuid) from public, anon, authenticated;

-- 6. Decisions -----------------------------------------------------------------
-- Whether the agent applies this decision itself, or leaves it as a proposal.
create or replace function public.admin_agent_applies(p_decision text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  mode text := coalesce(public.admin_setting('agent_mode') #>> '{}', 'supervised');
begin
  if not coalesce((public.admin_setting('agent_enabled'))::boolean, false) then
    raise exception 'the administrator agent is switched off' using errcode = '42501';
  end if;
  -- Marking an account as looked at changes nothing for its owner.
  if p_decision = 'ok' or mode = 'auto' then
    return true;
  elsif mode = 'supervised' then
    -- Nothing here takes anything away from anyone.
    return p_decision in ('approve', 'hold');
  end if;
  return false; -- observe, or anything unexpected
end;
$$;
revoke execute on function public.admin_agent_applies(text) from public, anon, authenticated;

create or replace function public.admin_decide_listing(
  p_user     uuid,
  p_decision text,
  p_reason   text default null,
  p_actor    text default 'agent',
  p_detail   jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l       public.provider_listings;
  failed  text[];
  applies boolean := true;
  reason  text := nullif(btrim(coalesce(p_reason, '')), '');
  act     bigint;
begin
  if p_actor not in ('agent', 'founder') then
    raise exception 'unknown actor' using errcode = '22023';
  end if;
  if coalesce(p_decision, '') not in ('approve', 'hold', 'refuse') then
    raise exception 'unknown decision' using errcode = '22023';
  end if;
  if p_decision <> 'approve' and coalesce(length(reason), 0) not between 10 and 300 then
    raise exception 'a hold or a refusal needs a reason the prestataire can act on (10 to 300 characters)' using errcode = '22023';
  end if;
  select * into l from public.provider_listings where id = p_user for update;
  if not found then
    raise exception 'listing not found' using errcode = 'P0002';
  end if;
  if p_decision = 'refuse' and l.status = 'refused' then
    raise exception 'this listing is already refused' using errcode = '22023';
  end if;

  failed := public.admin_listing_criteria(p_user);
  if p_actor = 'agent' then
    applies := public.admin_agent_applies(p_decision);
    -- The agent's judgement can add caution, never remove a requirement.
    if p_decision = 'approve' and cardinality(failed) > 0 then
      raise exception 'cannot approve, criteria not met: %', array_to_string(failed, ', ') using errcode = '22023';
    end if;
    if applies and p_decision = 'refuse' and (
         select count(*) from public.admin_actions a
          where a.actor = 'agent' and a.subject_type = 'listing' and a.decision = 'refuse' and a.applied
            and a.at > now() - interval '24 hours'
       ) >= coalesce((public.admin_setting('max_refusals_per_day'))::int, 10) then
      applies := false; -- over the cap: the founder decides the rest
    end if;
  end if;

  if applies then
    update public.provider_listings
       set status = case p_decision when 'approve' then 'approved' when 'refuse' then 'refused' else 'pending' end,
           refusal_reason = case when p_decision = 'approve' then null else reason end
     where id = p_user;
    insert into public.account_reviews as r (id, listing_reviewed_at, listing_fingerprint)
      values (p_user, now(), public.admin_listing_fingerprint(p_user))
      on conflict (id) do update
        set listing_reviewed_at = excluded.listing_reviewed_at,
            listing_fingerprint = excluded.listing_fingerprint,
            updated_at = now();
    perform public.log_security_event('admin.listing.' || p_decision, 'info', p_user,
      jsonb_build_object('actor', p_actor));
  end if;

  insert into public.admin_actions (actor, subject_type, subject_id, decision, reason, detail, applied)
    values (p_actor, 'listing', p_user, p_decision, reason,
            coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('criteria_not_met', to_jsonb(failed), 'was', l.status),
            applies)
    returning id into act;
  return jsonb_build_object('action', act, 'applied', applies,
    'status', (select status from public.provider_listings where id = p_user));
end;
$$;
revoke execute on function public.admin_decide_listing(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_decide_listing(uuid, text, text, text, jsonb) to service_role;

create or replace function public.admin_decide_account(
  p_user     uuid,
  p_decision text,
  p_reason   text default null,
  p_actor    text default 'agent',
  p_detail   jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  applies boolean := true;
  reason  text := nullif(btrim(coalesce(p_reason, '')), '');
  was     text;
  act     bigint;
begin
  if p_actor not in ('agent', 'founder') then
    raise exception 'unknown actor' using errcode = '22023';
  end if;
  if coalesce(p_decision, '') not in ('ok', 'suspend', 'reinstate') then
    raise exception 'unknown decision' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  if p_decision = 'suspend' and coalesce(length(reason), 0) not between 10 and 300 then
    raise exception 'a suspension needs a reason (10 to 300 characters)' using errcode = '22023';
  end if;
  if p_decision = 'reinstate' and p_actor <> 'founder' then
    raise exception 'only the founder reinstates an account' using errcode = '42501';
  end if;
  select coalesce((select status from public.account_reviews where id = p_user), 'active') into was;
  if p_decision = 'suspend' and was = 'suspended' then
    raise exception 'this account is already suspended' using errcode = '22023';
  end if;

  if p_actor = 'agent' then
    applies := public.admin_agent_applies(p_decision);
    if applies and p_decision = 'suspend' and (
         select count(*) from public.admin_actions a
          where a.actor = 'agent' and a.subject_type = 'account' and a.decision = 'suspend' and a.applied
            and a.at > now() - interval '24 hours'
       ) >= coalesce((public.admin_setting('max_suspensions_per_day'))::int, 3) then
      applies := false;
    end if;
  end if;

  if applies then
    if p_decision = 'ok' then
      insert into public.account_reviews as r (id, account_checked_at, account_fingerprint)
        values (p_user, now(), public.admin_account_fingerprint(p_user))
        on conflict (id) do update
          set account_checked_at = excluded.account_checked_at,
              account_fingerprint = excluded.account_fingerprint,
              updated_at = now();
    elsif p_decision = 'suspend' then
      insert into public.account_reviews as r (id, status, reason, account_checked_at, account_fingerprint)
        values (p_user, 'suspended', reason, now(), public.admin_account_fingerprint(p_user))
        on conflict (id) do update
          set status = 'suspended', reason = excluded.reason,
              account_checked_at = excluded.account_checked_at,
              account_fingerprint = excluded.account_fingerprint,
              updated_at = now();
      -- Out of the directory too; the listing is kept, not deleted.
      update public.provider_listings
         set status = 'refused', refusal_reason = 'Compte suspendu par 242Konnect.'
       where id = p_user and status <> 'refused';
      perform public.log_security_event('admin.account.suspended', 'medium', p_user,
        jsonb_build_object('actor', p_actor));
    else
      update public.account_reviews
         set status = 'active', reason = null, updated_at = now()
       where id = p_user;
      perform public.log_security_event('admin.account.reinstated', 'info', p_user,
        jsonb_build_object('actor', p_actor));
    end if;
  end if;

  insert into public.admin_actions (actor, subject_type, subject_id, decision, reason, detail, applied)
    values (p_actor, 'account', p_user, p_decision, reason,
            coalesce(p_detail, '{}'::jsonb) || jsonb_build_object(
              'criteria_not_met', to_jsonb(public.admin_account_criteria(p_user)), 'was', was),
            applies)
    returning id into act;
  return jsonb_build_object('action', act, 'applied', applies,
    'status', coalesce((select status from public.account_reviews where id = p_user), 'active'));
end;
$$;
revoke execute on function public.admin_decide_account(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_decide_account(uuid, text, text, text, jsonb) to service_role;

-- An observation with no effect: a match worth following up, a doubt, the end
-- of a run.
create or replace function public.admin_note(
  p_subject_type text,
  p_subject      uuid,
  p_note         text,
  p_detail       jsonb default '{}'::jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  act bigint;
begin
  if coalesce(length(btrim(p_note)), 0) not between 3 and 600 then
    raise exception 'a note needs 3 to 600 characters' using errcode = '22023';
  end if;
  insert into public.admin_actions (actor, subject_type, subject_id, decision, reason, detail)
    values ('agent', p_subject_type, p_subject, 'note', btrim(p_note), coalesce(p_detail, '{}'::jsonb))
    returning id into act;
  return act;
end;
$$;
revoke execute on function public.admin_note(text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_note(text, uuid, text, jsonb) to service_role;

-- The founder's answer to a proposal. Confirming applies it as the founder,
-- who is not bound by the agent's mode.
create or replace function public.admin_resolve(p_action bigint, p_resolution text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a      public.admin_actions;
  result jsonb := '{}'::jsonb;
begin
  if coalesce(p_resolution, '') not in ('confirm', 'dismiss') then
    raise exception 'unknown resolution' using errcode = '22023';
  end if;
  select * into a from public.admin_actions where id = p_action for update;
  if not found then
    raise exception 'proposal not found' using errcode = 'P0002';
  end if;
  if a.applied or a.resolved_at is not null then
    raise exception 'this is not an open proposal' using errcode = '22023';
  end if;
  if p_resolution = 'confirm' then
    if a.subject_type = 'listing' then
      result := public.admin_decide_listing(a.subject_id, a.decision, a.reason, 'founder',
                  jsonb_build_object('confirms', a.id));
    elsif a.subject_type = 'account' then
      result := public.admin_decide_account(a.subject_id, a.decision, a.reason, 'founder',
                  jsonb_build_object('confirms', a.id));
    else
      raise exception 'nothing to apply for this proposal' using errcode = '22023';
    end if;
  end if;
  update public.admin_actions
     set resolution = case p_resolution when 'confirm' then 'confirmed' else 'dismissed' end,
         resolved_at = now()
   where id = a.id;
  return result || jsonb_build_object('proposal', a.id, 'resolution', p_resolution);
end;
$$;
revoke execute on function public.admin_resolve(bigint, text) from public, anon, authenticated;
grant execute on function public.admin_resolve(bigint, text) to service_role;

-- 7. What the agent reads --------------------------------------------------------
-- The figures of the back office, in one call.
create or replace function public.admin_dashboard()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'accounts', jsonb_build_object(
      'total',        (select count(*) from public.profiles),
      'particuliers', (select count(*) from public.profiles where not ('prestataire' = any (profiles))),
      'prestataires', (select count(*) from public.profiles where 'prestataire' = any (profiles)),
      'suspended',    (select count(*) from public.account_reviews where status = 'suspended'),
      'new_7_days',   (select count(*) from public.profiles where created_at > now() - interval '7 days'),
      'new_30_days',  (select count(*) from public.profiles where created_at > now() - interval '30 days'),
      'by_country',   coalesce((select jsonb_object_agg(country, n) from (
                         select country, count(*) n from public.profiles group by country) c), '{}'::jsonb)),
    'listings', jsonb_build_object(
      'approved', (select count(*) from public.provider_listings where status = 'approved'),
      'pending',  (select count(*) from public.provider_listings where status = 'pending'),
      'refused',  (select count(*) from public.provider_listings where status = 'refused'),
      'prestataires_without_listing', (select count(*) from public.profiles p
                     where 'prestataire' = any (p.profiles)
                       and not exists (select 1 from public.provider_listings l where l.id = p.id)),
      'by_country_and_trade', coalesce((select jsonb_agg(jsonb_build_object('country', country, 'trade', trade_id, 'n', n))
                     from (select country, trade_id, count(*) n from public.provider_listings
                            where status = 'approved' group by country, trade_id order by country, trade_id) t), '[]'::jsonb)),
    'requests', jsonb_build_object(
      'by_status', coalesce((select jsonb_object_agg(status, n) from (
                      select status, count(*) n from public.service_requests where kind = 'booking' group by status) s), '{}'::jsonb),
      'contacts_open',   (select count(*) from public.service_requests where kind = 'inquiry' and status = 'sent'),
      'contacts_closed', (select count(*) from public.service_requests where kind = 'inquiry' and status <> 'sent')),
    'proposals_waiting', (select count(*) from public.admin_actions where not applied and resolved_at is null),
    'agent', jsonb_build_object(
      'enabled', public.admin_setting('agent_enabled'),
      'mode',    public.admin_setting('agent_mode'),
      'last_run', (select max(at) from public.admin_actions where actor = 'agent')));
$$;
revoke execute on function public.admin_dashboard() from public, anon, authenticated;
grant execute on function public.admin_dashboard() to service_role;

-- What was already decided about someone, so a dismissed proposal is not made
-- again and a hold is not repeated word for word.
create or replace function public.admin_history(p_subject uuid, p_type text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('at', h.at, 'actor', h.actor, 'decision', h.decision,
                                               'reason', h.reason, 'applied', h.applied, 'resolution', h.resolution)
                            order by h.id desc), '[]'::jsonb)
    from (select * from public.admin_actions a
           where a.subject_id = p_subject and a.subject_type = p_type and a.decision <> 'ok'
           order by a.id desc limit 5) h;
$$;
revoke execute on function public.admin_history(uuid, text) from public, anon, authenticated;

-- Everything that waits for a decision. Personal data is kept to what a
-- reviewer needs to judge a public listing: the name, the trade, the place and
-- the text the prestataire wrote. No e-mail, phone, address, birth date,
-- photo or document is returned — only whether they are there.
create or replace function public.admin_queue()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'agent', jsonb_build_object(
      'enabled', public.admin_setting('agent_enabled'),
      'mode',    public.admin_setting('agent_mode')),

    'listings_to_review', coalesce((
      select jsonb_agg(x.item order by x.since) from (
        select l.updated_at as since, jsonb_build_object(
          'id', l.id,
          'why', case when r.listing_reviewed_at is null then 'new'
                      when l.status = 'approved' then 'edited_after_approval'
                      else 'resubmitted' end,
          'status', l.status,
          'full_name', l.full_name,
          'trade_id', l.trade_id,
          'zone', l.zone,
          'city', l.city,
          'country', l.country,
          'bio', l.bio,
          'pricing', l.pricing,
          'durations', to_jsonb(l.durations),
          'formations', left(coalesce(p.prestataire ->> 'formations', ''), 300),
          'diplomas',   left(coalesce(p.prestataire ->> 'diplomas', ''), 300),
          'experience', left(coalesce(p.prestataire ->> 'experience', ''), 300),
          'documents', jsonb_array_length(case when jsonb_typeof(p.prestataire -> 'documents') = 'array'
                                               then p.prestataire -> 'documents' else '[]'::jsonb end),
          'has_photo', (l.avatar_url is not null or p.avatar_url is not null),
          'age', date_part('year', age(public.admin_parse_birth_date(p.prestataire ->> 'birthDate'))),
          'criteria_not_met', to_jsonb(public.admin_listing_criteria(l.id)),
          'same_name_elsewhere', (select count(*) from public.profiles o
                                   where o.id <> l.id and lower(btrim(o.full_name)) = lower(btrim(l.full_name))),
          'earlier_decisions', public.admin_history(l.id, 'listing'),
          'signed_up_at', p.created_at,
          'updated_at', l.updated_at
        ) as item
        from public.provider_listings l
        left join public.profiles p on p.id = l.id
        left join public.account_reviews r on r.id = l.id
        where ((l.status = 'pending' and (l.refusal_reason is null
                  or r.listing_fingerprint is distinct from public.admin_listing_fingerprint(l.id)))
            or (l.status = 'approved'
                  and r.listing_fingerprint is distinct from public.admin_listing_fingerprint(l.id)))
          -- Already in the founder's hands.
          and not exists (select 1 from public.admin_actions a
                           where a.subject_type = 'listing' and a.subject_id = l.id
                             and not a.applied and a.resolved_at is null)
        order by l.updated_at
        limit 40) x), '[]'::jsonb),

    'accounts_to_check', coalesce((
      select jsonb_agg(x.item order by x.since) from (
        select p.created_at as since, jsonb_build_object(
          'id', p.id,
          'why', case when r.account_checked_at is null then 'new' else 'details_changed' end,
          'full_name', p.full_name,
          'country', p.country,
          'state', p.state,
          'city', p.city,
          'profiles', to_jsonb(p.profiles),
          'has_listing', exists (select 1 from public.provider_listings l where l.id = p.id),
          'criteria_not_met', to_jsonb(public.admin_account_criteria(p.id)),
          'same_name_elsewhere', (select count(*) from public.profiles o
                                   where o.id <> p.id and lower(btrim(o.full_name)) = lower(btrim(p.full_name))),
          'earlier_decisions', public.admin_history(p.id, 'account'),
          'signed_up_at', p.created_at
        ) as item
        from public.profiles p
        left join public.account_reviews r on r.id = p.id
        where coalesce(r.status, 'active') = 'active'
          and r.account_fingerprint is distinct from public.admin_account_fingerprint(p.id)
          and not exists (select 1 from public.admin_actions a
                           where a.subject_type = 'account' and a.subject_id = p.id
                             and not a.applied and a.resolved_at is null)
        order by p.created_at
        limit 60) x), '[]'::jsonb),

    -- A client wrote and nobody answered: the prestataires who could.
    'contacts_waiting', coalesce((
      select jsonb_agg(x.item order by x.since) from (
        select q.created_at as since, jsonb_build_object(
          'request', q.id,
          'client', q.client_id,
          'provider', q.provider_id,
          'trade_id', q.trade_id,
          'city', q.city,
          'country', l.country,
          'hours_waiting', floor(extract(epoch from now() - q.created_at) / 3600),
          'other_prestataires', coalesce((
             select jsonb_agg(jsonb_build_object('id', o.id, 'full_name', o.full_name, 'city', o.city)
                              order by (lower(o.city) = lower(q.city)) desc, o.updated_at desc)
               from (select * from public.provider_listings o2
                      where o2.status = 'approved' and o2.country = l.country and o2.trade_id = q.trade_id
                        and o2.id not in (q.provider_id, q.client_id)
                      order by (lower(o2.city) = lower(q.city)) desc, o2.updated_at desc
                      limit 5) o), '[]'::jsonb)
        ) as item
        from public.service_requests q
        join public.provider_listings l on l.id = q.provider_id
        where q.kind = 'inquiry' and q.status = 'sent'
          and q.created_at < now() - interval '24 hours'
          and not exists (select 1 from public.request_messages m
                           where m.request_id = q.id and m.sender_id = q.provider_id)
        order by q.created_at
        limit 30) x), '[]'::jsonb),

    -- A paid request open to the trade that nobody has taken.
    'open_requests_waiting', coalesce((
      select jsonb_agg(x.item order by x.since) from (
        select q.created_at as since, jsonb_build_object(
          'request', q.id,
          'client', q.client_id,
          'trade_id', q.trade_id,
          'city', q.city,
          'country', c.country,
          'hours_waiting', floor(extract(epoch from now() - q.created_at) / 3600),
          'eligible_prestataires', (select count(*) from public.provider_listings o
                                     where o.status = 'approved' and o.country = c.country
                                       and o.trade_id = q.trade_id and o.id <> q.client_id)
        ) as item
        from public.service_requests q
        join public.profiles c on c.id = q.client_id
        where q.provider_id is null and q.status = 'sent'
        order by q.created_at
        limit 30) x), '[]'::jsonb),

    'proposals_waiting', coalesce((
      select jsonb_agg(jsonb_build_object('proposal', a.id, 'at', a.at, 'subject_type', a.subject_type,
                                          'subject', a.subject_id, 'decision', a.decision, 'reason', a.reason)
                       order by a.at)
        from public.admin_actions a
       where not a.applied and a.resolved_at is null), '[]'::jsonb),

    'dashboard', public.admin_dashboard());
$$;
revoke execute on function public.admin_queue() from public, anon, authenticated;
grant execute on function public.admin_queue() to service_role;

-- 8. What exists today -----------------------------------------------------------
-- The listings approved by the founder before the agent existed are marked
-- reviewed as they stand: the agent starts from new sign-ups and from edits,
-- it does not reopen the founder's decisions.
insert into public.account_reviews (id, listing_reviewed_at, listing_fingerprint)
select l.id, now(), public.admin_listing_fingerprint(l.id)
  from public.provider_listings l
 where l.status = 'approved'
on conflict (id) do nothing;

insert into public.admin_actions (actor, subject_type, decision, reason)
select 'system', 'system', 'installed', 'Administrator agent layer installed; listings already approved kept as reviewed.'
 where not exists (select 1 from public.admin_actions where decision = 'installed');
