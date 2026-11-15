-- Tests for supabase/migrations/20261115000000_admin_agent.sql.
-- Run by supabase/tests/run-local.sh. Everything rolls back.
--   A: a client. B: a prestataire whose dossier is complete. C: a prestataire
--   whose dossier is not (a biography of four letters).
begin;
create temp table t (n serial, step text, ok boolean, detail text) on commit drop;
grant insert, select on t to authenticated;
grant usage on sequence t_n_seq to authenticated;

do $$
declare
  a uuid := (select id from auth.users order by created_at limit 1);
  free uuid[] := (select array_agg(id order by created_at) from (
                    select u.id, u.created_at from auth.users u
                    where u.id <> (select id from auth.users order by created_at limit 1)
                      and not exists (select 1 from public.provider_listings l where l.id = u.id)
                    order by u.created_at limit 2) x);
  b uuid := free[1]; c uuid := free[2];
  claims constant text := 'request.jwt.claims';
  q jsonb; r jsonb; v text; n int; act bigint; req uuid;
  u uuid;
begin
  -- Three accounts as the app leaves them after sign-up.
  insert into public.profiles (id, email, phone, phone_country, full_name, country, city, profiles, active_profile, particulier)
    values (a, (select lower(email) from auth.users where id = a), '242000000981', 'CG', 'Client Alpha', 'CG', 'Pointe-Noire',
            array['particulier'], 'particulier', '{"address":"Avenue Tiboti 12","addressReference":"Marché","interests":[]}')
    on conflict (id) do update set full_name = excluded.full_name, country = excluded.country, city = excluded.city,
      profiles = excluded.profiles, particulier = excluded.particulier;
  update public.profiles set full_name = 'Bernard Mabiala', country = 'CG', city = 'Pointe-Noire',
      profiles = array['prestataire'], active_profile = 'prestataire', avatar_url = 'https://example.test/b.jpg',
      prestataire = '{"birthDate":"1990-04-12","tradeId":"plombier","zone":"Mpaka","documents":["data:image/png;base64,AAAA"],"formations":"CAP plomberie","diplomas":"","experience":"Dix ans de chantiers","verified":false}'
    where id = b;
  update public.profiles set full_name = 'Celestin Ngoma', country = 'CG', city = 'Brazzaville',
      profiles = array['prestataire'], active_profile = 'prestataire', avatar_url = 'https://example.test/c.jpg',
      prestataire = '{"birthDate":"12/04/1988","tradeId":"peintre","zone":"Bacongo","documents":[],"verified":false}'
    where id = c;

  foreach u in array array[a, b, c] loop
    perform set_config(claims, json_build_object('sub', u, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    insert into public.consent_records (kind, version) values ('terms', '1'), ('privacy', '1');
    if u <> a then
      insert into public.consent_records (kind, version, signature) values ('provider_contract', '1', 'Signature');
    end if;
    execute 'reset role';
  end loop;

  perform set_config(claims, json_build_object('sub', b, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.provider_listings (id, full_name, trade_id, zone, city, country, pricing, durations, bio)
    values (b, 'Bernard Mabiala', 'plombier', 'Mpaka', 'Pointe-Noire', 'CG', '{"model":"hourly","amount":15000,"currency":"FCFA"}',
            '{hours,days}', 'Plombier depuis dix ans, installations et dépannages.');
  perform set_config(claims, json_build_object('sub', c, 'role', 'authenticated')::text, true);
  insert into public.provider_listings (id, full_name, trade_id, zone, city, country, pricing, durations, bio)
    values (c, 'Celestin Ngoma', 'peintre', 'Bacongo', 'Brazzaville', 'CG', '{"model":"quote"}', '{hours}', 'test');
  execute 'reset role';
  perform set_config(claims, '', true);

  -- The queue -----------------------------------------------------------------
  q := public.admin_queue();
  select count(*) into n from jsonb_array_elements(q -> 'listings_to_review') e where (e ->> 'id')::uuid in (b, c);
  insert into t(step, ok, detail) values ('new listings wait in the queue', n = 2, n::text);
  select e into r from jsonb_array_elements(q -> 'listings_to_review') e where (e ->> 'id')::uuid = b;
  insert into t(step, ok, detail) values ('a complete dossier has no criterion left',
    r -> 'criteria_not_met' = '[]'::jsonb and r ->> 'why' = 'new' and (r ->> 'documents')::int = 1 and (r ->> 'age')::int >= 16, r::text);
  select e into r from jsonb_array_elements(q -> 'listings_to_review') e where (e ->> 'id')::uuid = c;
  insert into t(step, ok, detail) values ('an incomplete one says what is missing',
    r -> 'criteria_not_met' ? 'bio_too_short' and not (r -> 'criteria_not_met' ? 'birth_date_missing'), (r -> 'criteria_not_met')::text);
  v := q::text;
  insert into t(step, ok) values ('the queue carries no e-mail, phone, address, birth date or document',
    v not like '%@example.test%' and v not like '%242000000%' and v not like '%Tiboti%'
    and v not like '%1990-04-12%' and v not like '%base64%' and v not like '%example.test/b.jpg%');
  select count(*) into n from jsonb_array_elements(q -> 'accounts_to_check') e where (e ->> 'id')::uuid in (a, b, c);
  insert into t(step, ok, detail) values ('new accounts wait to be checked', n = 3, n::text);

  -- Approving -----------------------------------------------------------------
  begin
    perform public.admin_decide_listing(c, 'approve');
    insert into t(step, ok) values ('the agent cannot approve an incomplete dossier', false);
  exception when others then
    insert into t(step, ok, detail) values ('the agent cannot approve an incomplete dossier', sqlerrm like 'cannot approve, criteria not met:%bio_too_short%', sqlerrm);
  end;
  r := public.admin_decide_listing(b, 'approve');
  select status into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('a complete dossier is approved and listed', (r ->> 'applied')::boolean and v = 'approved', r::text);
  select count(*) into n from public.admin_actions where subject_id = b and decision = 'approve' and applied and actor = 'agent';
  insert into t(step, ok, detail) values ('the approval is in the journal', n = 1, n::text);
  select count(*) into n from jsonb_array_elements(public.admin_queue() -> 'listings_to_review') e where (e ->> 'id')::uuid = b;
  insert into t(step, ok, detail) values ('and the listing leaves the queue', n = 0, n::text);

  perform set_config(claims, json_build_object('sub', b, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  update public.provider_listings set bio = bio, zone = zone where id = b; -- what a sign-in does
  execute 'reset role';
  select count(*) into n from jsonb_array_elements(public.admin_queue() -> 'listings_to_review') e where (e ->> 'id')::uuid = b;
  insert into t(step, ok, detail) values ('republishing it unchanged does not bring it back', n = 0, n::text);
  execute 'set local role authenticated';
  update public.provider_listings set bio = 'Plombier. Appelez le 06 123 45 67 directement.' where id = b;
  execute 'reset role';
  select e ->> 'why' into v from jsonb_array_elements(public.admin_queue() -> 'listings_to_review') e where (e ->> 'id')::uuid = b;
  insert into t(step, ok, detail) values ('editing it after approval does', v = 'edited_after_approval', v);

  -- Holding ---------------------------------------------------------------------
  begin
    perform public.admin_decide_listing(c, 'hold', 'non');
    insert into t(step, ok) values ('a hold needs a reason the prestataire can act on', false);
  exception when others then
    insert into t(step, ok, detail) values ('a hold needs a reason the prestataire can act on', sqlerrm like 'a hold or a refusal needs a reason%', sqlerrm);
  end;
  r := public.admin_decide_listing(c, 'hold', 'Décrivez votre activité en quelques phrases dans la biographie.');
  select status || '/' || coalesce(refusal_reason, '') into v from public.provider_listings where id = c;
  insert into t(step, ok, detail) values ('a hold keeps the listing hidden and tells the prestataire why',
    (r ->> 'applied')::boolean and v like 'pending/Décrivez%', v);
  select count(*) into n from jsonb_array_elements(public.admin_queue() -> 'listings_to_review') e where (e ->> 'id')::uuid = c;
  insert into t(step, ok, detail) values ('it waits for the prestataire, not in the queue', n = 0, n::text);
  perform set_config(claims, json_build_object('sub', c, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  update public.provider_listings set bio = 'Peintre en bâtiment, intérieur et extérieur, depuis 2012.' where id = c;
  execute 'reset role';
  select e into r from jsonb_array_elements(public.admin_queue() -> 'listings_to_review') e where (e ->> 'id')::uuid = c;
  insert into t(step, ok, detail) values ('once corrected it comes back, with what was said before',
    r ->> 'why' = 'resubmitted' and r -> 'criteria_not_met' = '[]'::jsonb and jsonb_array_length(r -> 'earlier_decisions') = 1, r::text);

  -- Refusing: a proposal while supervised ------------------------------------------
  r := public.admin_decide_listing(c, 'refuse', 'Le métier indiqué ne correspond pas à la biographie.');
  select status into v from public.provider_listings where id = c;
  act := (r ->> 'action')::bigint;
  insert into t(step, ok, detail) values ('supervised: a refusal is a proposal, nothing changes', not (r ->> 'applied')::boolean and v = 'pending', r::text);
  q := public.admin_queue();
  select count(*) into n from jsonb_array_elements(q -> 'listings_to_review') e where (e ->> 'id')::uuid = c;
  insert into t(step, ok, detail) values ('the proposal waits for the founder, once',
    n = 0 and exists (select 1 from jsonb_array_elements(q -> 'proposals_waiting') e where (e ->> 'proposal')::bigint = act), n::text);
  perform public.admin_resolve(act, 'dismiss');
  select status into v from public.provider_listings where id = c;
  select e into r from jsonb_array_elements(public.admin_queue() -> 'listings_to_review') e where (e ->> 'id')::uuid = c;
  insert into t(step, ok, detail) values ('dismissed: nothing applied, and the agent sees the founder said no',
    v = 'pending' and (r -> 'earlier_decisions' -> 0 ->> 'resolution') = 'dismissed', r::text);
  begin
    perform public.admin_resolve(act, 'confirm');
    insert into t(step, ok) values ('a proposal is resolved once', false);
  exception when others then
    insert into t(step, ok, detail) values ('a proposal is resolved once', sqlerrm = 'this is not an open proposal', sqlerrm);
  end;
  r := public.admin_decide_listing(c, 'refuse', 'Le métier indiqué ne correspond pas à la biographie.');
  perform public.admin_resolve((r ->> 'action')::bigint, 'confirm');
  select status || '/' || coalesce(refusal_reason, '') into v from public.provider_listings where id = c;
  insert into t(step, ok, detail) values ('confirmed by the founder: refused, with the reason', v like 'refused/Le métier%', v);

  -- Suspending -------------------------------------------------------------------
  r := public.admin_decide_account(a, 'suspend', 'Messages insultants signalés par deux prestataires.');
  insert into t(step, ok, detail) values ('supervised: a suspension is a proposal',
    not (r ->> 'applied')::boolean and r ->> 'status' = 'active', r::text);
  perform public.admin_resolve((r ->> 'action')::bigint, 'dismiss');

  update public.admin_settings set value = '"auto"' where key = 'agent_mode';
  update public.admin_settings set value = '1' where key = 'max_suspensions_per_day';
  r := public.admin_decide_account(a, 'suspend', 'Messages insultants signalés par deux prestataires.');
  insert into t(step, ok, detail) values ('auto: the suspension is applied', (r ->> 'applied')::boolean and r ->> 'status' = 'suspended', r::text);
  r := public.admin_decide_account(b, 'suspend', 'Deuxième suspension du jour, au-delà du plafond.');
  insert into t(step, ok, detail) values ('beyond the daily cap it goes back to the founder',
    not (r ->> 'applied')::boolean and r ->> 'status' = 'active', r::text);
  perform public.admin_resolve((r ->> 'action')::bigint, 'dismiss');

  update public.provider_listings set status = 'approved', bio = 'Plombier depuis dix ans, installations et dépannages.' where id = b;
  perform set_config(claims, json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    perform public.contact_provider(b, 'Bonjour');
    insert into t(step, ok) values ('a suspended account cannot contact anyone', false);
  exception when others then
    insert into t(step, ok, detail) values ('a suspended account cannot contact anyone', sqlerrm = 'this account is suspended', sqlerrm);
  end;
  select status into v from public.account_reviews where id = a;
  insert into t(step, ok, detail) values ('it can read its own status', v = 'suspended', v);
  begin
    update public.account_reviews set status = 'active' where id = a;
    insert into t(step, ok) values ('and cannot lift it', false);
  exception when insufficient_privilege then
    insert into t(step, ok) values ('and cannot lift it', true);
  end;
  begin
    perform public.admin_decide_account(a, 'reinstate', null, 'founder');
    insert into t(step, ok) values ('nor call the admin functions', false);
  exception when insufficient_privilege then
    insert into t(step, ok) values ('nor call the admin functions', true);
  end;
  begin
    select count(*) into n from public.admin_actions;
    insert into t(step, ok) values ('nor read the journal', false);
  exception when insufficient_privilege then
    insert into t(step, ok) values ('nor read the journal', true);
  end;
  perform set_config(claims, json_build_object('sub', b, 'role', 'authenticated')::text, true);
  select count(*) into n from public.account_reviews where id = a;
  insert into t(step, ok, detail) values ('nobody else sees that status', n = 0, n::text);
  execute 'reset role';

  begin
    perform public.admin_decide_account(a, 'reinstate');
    insert into t(step, ok) values ('the agent does not reinstate', false);
  exception when others then
    insert into t(step, ok, detail) values ('the agent does not reinstate', sqlerrm = 'only the founder reinstates an account', sqlerrm);
  end;
  perform public.admin_decide_account(a, 'reinstate', null, 'founder');
  perform set_config(claims, json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  req := public.contact_provider(b, 'Bonjour, une fuite sous évier.');
  execute 'reset role';
  insert into t(step, ok) values ('reinstated by the founder, the account works again', req is not null);

  -- A prestataire suspended leaves the directory.
  update public.admin_settings set value = '5' where key = 'max_suspensions_per_day';
  perform public.admin_decide_account(b, 'suspend', 'Usurpation d''identité signalée, pièces à vérifier.');
  select status into v from public.provider_listings where id = b;
  insert into t(step, ok, detail) values ('a suspended prestataire leaves the directory', v = 'refused', v);
  perform set_config(claims, json_build_object('sub', b, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    update public.provider_listings set bio = 'Je reviens sous un autre texte, bien assez long.' where id = b;
    insert into t(step, ok) values ('and cannot republish', false);
  exception when others then
    insert into t(step, ok, detail) values ('and cannot republish', sqlerrm = 'this account is suspended', sqlerrm);
  end;
  execute 'reset role';
  begin
    perform public.admin_decide_listing(b, 'approve');
    insert into t(step, ok) values ('nor be approved by the agent while suspended', false);
  exception when others then
    insert into t(step, ok, detail) values ('nor be approved by the agent while suspended', sqlerrm like '%account_suspended%', sqlerrm);
  end;
  perform public.admin_decide_account(b, 'reinstate', null, 'founder');
  perform public.admin_decide_listing(b, 'approve', null, 'founder');

  -- Following up a contact -----------------------------------------------------------
  update public.service_requests set created_at = now() - interval '30 hours' where id = req;
  select e into r from jsonb_array_elements(public.admin_queue() -> 'contacts_waiting') e where (e ->> 'request')::uuid = req;
  insert into t(step, ok, detail) values ('a contact unanswered for a day is followed up', (r ->> 'hours_waiting')::int >= 30, r::text);
  perform set_config(claims, json_build_object('sub', b, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.request_messages (request_id, body) values (req, 'Bonjour, je passe demain.');
  execute 'reset role';
  select count(*) into n from jsonb_array_elements(public.admin_queue() -> 'contacts_waiting') e where (e ->> 'request')::uuid = req;
  insert into t(step, ok, detail) values ('once the prestataire answered, it is not', n = 0, n::text);

  -- Modes and the switch ---------------------------------------------------------------
  update public.admin_settings set value = '"observe"' where key = 'agent_mode';
  update public.provider_listings set status = 'pending', refusal_reason = null where id = c;
  r := public.admin_decide_listing(c, 'approve');
  select status into v from public.provider_listings where id = c;
  insert into t(step, ok, detail) values ('observe: even an approval is only proposed', not (r ->> 'applied')::boolean and v = 'pending', r::text);
  r := public.admin_decide_account(c, 'ok');
  insert into t(step, ok, detail) values ('checking an account is always recorded', (r ->> 'applied')::boolean, r::text);
  select count(*) into n from jsonb_array_elements(public.admin_queue() -> 'accounts_to_check') e where (e ->> 'id')::uuid = c;
  insert into t(step, ok, detail) values ('and a checked account leaves the queue', n = 0, n::text);
  update public.profiles set city = 'Dolisie' where id = c;
  select e ->> 'why' into v from jsonb_array_elements(public.admin_queue() -> 'accounts_to_check') e where (e ->> 'id')::uuid = c;
  insert into t(step, ok, detail) values ('until its details change', v = 'details_changed', v);

  update public.admin_settings set value = 'false' where key = 'agent_enabled';
  begin
    perform public.admin_decide_account(c, 'ok');
    insert into t(step, ok) values ('switched off, the agent decides nothing', false);
  exception when others then
    insert into t(step, ok, detail) values ('switched off, the agent decides nothing', sqlerrm = 'the administrator agent is switched off', sqlerrm);
  end;
  r := public.admin_decide_listing(c, 'approve', null, 'founder');
  insert into t(step, ok, detail) values ('the founder still does', (r ->> 'applied')::boolean and r ->> 'status' = 'approved', r::text);

  -- The journal and the criteria ----------------------------------------------------------
  begin
    update public.admin_actions set reason = 'rewritten' where id = (select min(id) from public.admin_actions);
    insert into t(step, ok) values ('the journal cannot be rewritten', false);
  exception when others then
    insert into t(step, ok, detail) values ('the journal cannot be rewritten', sqlerrm = 'admin_actions is append-only', sqlerrm);
  end;
  begin
    delete from public.admin_actions where id = (select min(id) from public.admin_actions);
    insert into t(step, ok) values ('nor erased', false);
  exception when others then
    insert into t(step, ok, detail) values ('nor erased', sqlerrm = 'admin_actions is append-only', sqlerrm);
  end;
  update public.profiles set prestataire = jsonb_set(prestataire, '{birthDate}', to_jsonb(to_char(current_date - interval '15 years', 'YYYY-MM-DD'))) where id = c;
  insert into t(step, ok, detail) values ('a prestataire under 16 does not qualify',
    public.admin_listing_criteria(c) @> array['under_16'], array_to_string(public.admin_listing_criteria(c), ','));
  update public.admin_settings set value = 'true' where key = 'require_document';
  insert into t(step, ok, detail) values ('documents can be made mandatory by a setting',
    public.admin_listing_criteria(c) @> array['document_missing'], array_to_string(public.admin_listing_criteria(c), ','));
  r := public.admin_dashboard();
  insert into t(step, ok, detail) values ('the dashboard counts accounts, listings and contacts',
    (r #>> '{accounts,total}')::int >= 3 and (r #>> '{listings,approved}')::int >= 2 and (r #>> '{requests,contacts_open}')::int >= 1, r::text);
end $$;

select n, ok, step, coalesce(detail, '') from t order by n;
rollback;
