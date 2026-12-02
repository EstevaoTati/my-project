/**
 * The marketplace, on the server.
 *
 * Everything transactional used to live on one phone, so a prestataire could
 * never receive what a client sent. These calls reach the four tables of
 * `supabase/migrations/20261001010000_marketplace.sql`:
 *
 *   provider_listings        the directory
 *   service_requests         requests and missions
 *   service_request_private  the exact address, released on acceptance
 *   request_messages         the chat attached to a request
 *
 * The app never moves a request by writing to it. It asks `request_action`,
 * which checks who is calling and what state the request is in — so the rules
 * (pay before sending, one acceptance, no release before completion, frozen
 * funds in a dispute) hold even against a modified client.
 */

import type { Account } from './auth';
import type { Pricing } from './pricing';
import type { MissionDuration, MissionStage } from './store';
import { supabaseConfigured, supabaseFetch, type SupabaseSession } from './supabase';
import { T, tr } from './i18n';

/** Off when the build has no Supabase — the test builds, and nothing else. */
export const marketplaceEnabled = supabaseConfigured;

export type ListingStatus = 'pending' | 'approved' | 'refused';

export type Listing = {
  id: string;
  fullName: string;
  /** Only fetched for a single listing; the directory omits it to stay light. */
  avatar?: string;
  tradeId: string;
  zone: string;
  city: string;
  country: string;
  pricing?: Pricing;
  durations: string[];
  bio: string;
  status: ListingStatus;
  refusalReason?: string;
  /** Off: keeps their missions, receives no new open requests (Jobs §1.1). */
  available: boolean;
};

export type RequestStatus =
  | 'draft'
  | 'sent'
  | 'refused'
  | 'accepted'
  | 'validated'
  | 'disputed'
  | 'cancelled';

export type RemoteRequest = {
  id: string;
  /**
   * 'inquiry': a contact request ("Contacter", "Demander un devis") — a
   * conversation with no amount and no payment, which cannot become a mission.
   */
  kind: 'booking' | 'inquiry';
  clientId: string;
  /** Null on an open request until a prestataire claims it. */
  providerId: string | null;
  clientName: string;
  tradeId: string;
  /** The city an open request is shown in. */
  city: string;
  description: string;
  zoneHint: string;
  slot: string;
  duration: MissionDuration;
  contractAcceptedAt?: string;
  amount: number;
  currency: 'FCFA' | 'USD';
  idempotencyKey: string;
  status: RequestStatus;
  stage?: MissionStage;
  stageAt: Partial<Record<MissionStage, string>>;
  paymentMethod?: string;
  paymentRef?: string;
  paidAt?: string;
  responseDeadline?: string;
  refundStatus: 'none' | 'full' | 'under_review';
  dispute?: { reason: string; outcome: string; details: string };
  createdAt: string;
};

export type RemoteMessage = { id: number; senderId: string; body: string; createdAt: string };

/** A request past its 24 h response window with no answer (Commande §07). */
export function isExpired(r: RemoteRequest): boolean {
  return r.status === 'sent' && !!r.responseDeadline && Date.parse(r.responseDeadline) < Date.now();
}

/** Server messages, in the user's terms. */
const MESSAGES: [RegExp, string][] = [
  [/cannot be booked yet/, T("Ce prestataire est en cours de vérification : il ne peut pas encore être réservé.")],
  [/cannot book themselves/, T('Vous ne pouvez pas vous réserver vous-même.')],
  [/long project needs/, T('Un projet long demande la signature du contrat de projet.')],
  [/already paid/, T('Cette demande est déjà payée.')],
  [/only a completed mission/, T('Seule une mission terminée peut être validée.')],
  [/only an accepted mission can be disputed/, T('Seule une mission acceptée peut faire l’objet d’un signalement.')],
  [/can no longer be accepted/, T('Cette demande ne peut plus être acceptée (délai dépassé ou déjà traitée).')],
  [/not approved yet/, T("Votre profil n'est pas encore approuvé par 242Konnect.")],
  [/can no longer be cancelled/, T('Cette demande ne peut plus être annulée.')],
  [/confirmed by the payment service/, T('Le paiement passe par le service de paiement 242Konnect. Mettez l’application à jour.')],
  [/not available in your country/, T("Ce prestataire n'est pas disponible dans votre pays.")],
  [/a message is required/, T('Écrivez votre message.')],
  [/payment not verified/, T("Le paiement de cette demande n'est pas encore confirmé par l'opérateur.")],
  [/open request needs a city/, T('Indiquez votre ville pour que les prestataires de votre zone reçoivent la demande.')],
  [/open request needs a trade/, T('Choisissez le métier recherché.')],
  [/account is suspended/, T('Ce compte est suspendu par 242Konnect. Écrivez à l’assistance pour en savoir plus.')],
  [/temporarily restricted/, T('Les nouveaux messages et demandes sont mis en pause pour votre compte pendant une heure, à la suite d’une activité inhabituelle. Réessayez plus tard, ou écrivez à l’assistance.')],
  [/not signed in|JWT|jwt/, T('Votre session a expiré. Reconnectez-vous.')],
];

export class MarketplaceError extends Error {}

async function fail(response: Response): Promise<never> {
  const payload = (await response.json().catch(() => ({}))) as { message?: string };
  const raw = payload.message ?? '';
  const known = MESSAGES.find(([re]) => re.test(raw));
  throw new MarketplaceError(tr(known ? known[1] : "Le service 242Konnect n'a pas pu traiter la demande. Réessayez."));
}

async function call<T>(
  session: SupabaseSession,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<T> {
  if (!marketplaceEnabled) throw new MarketplaceError(tr('Service indisponible sur cette version.'));
  let response: Response;
  try {
    response = await supabaseFetch(path, init, session);
  } catch {
    throw new MarketplaceError(tr('Connexion impossible. Vérifiez votre réseau et réessayez.'));
  }
  if (!response.ok) return fail(response);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/* ------------------------------------------------------------------ */
/* Rows                                                               */
/* ------------------------------------------------------------------ */

type ListingRow = {
  id: string;
  full_name: string;
  avatar_url?: string | null;
  trade_id: string;
  zone: string;
  city: string;
  country: string;
  pricing: Pricing | null;
  durations: string[] | null;
  bio: string;
  status: ListingStatus;
  refusal_reason: string | null;
  available?: boolean;
};

const listingFrom = (row: ListingRow): Listing => ({
  id: row.id,
  fullName: row.full_name,
  ...(row.avatar_url ? { avatar: row.avatar_url } : {}),
  tradeId: row.trade_id,
  zone: row.zone,
  city: row.city,
  country: row.country,
  ...(row.pricing ? { pricing: row.pricing } : {}),
  durations: row.durations ?? [],
  bio: row.bio,
  status: row.status,
  ...(row.refusal_reason ? { refusalReason: row.refusal_reason } : {}),
  available: row.available !== false,
});

type RequestRow = {
  id: string;
  client_id: string;
  provider_id: string | null;
  client_name: string;
  trade_id: string;
  city?: string;
  description: string;
  zone_hint: string;
  slot: string;
  duration: MissionDuration;
  contract_accepted_at: string | null;
  amount: number | null;
  kind?: 'booking' | 'inquiry';
  currency: 'FCFA' | 'USD';
  idempotency_key: string;
  status: RequestStatus;
  stage: MissionStage | null;
  stage_at: Partial<Record<MissionStage, string>> | null;
  payment_method: string | null;
  payment_ref: string | null;
  paid_at: string | null;
  response_deadline: string | null;
  refund_status: 'none' | 'full' | 'under_review';
  dispute: { reason: string; outcome: string; details: string } | null;
  created_at: string;
};

const requestFrom = (row: RequestRow): RemoteRequest => ({
  id: row.id,
  kind: row.kind === 'inquiry' ? 'inquiry' : 'booking',
  clientId: row.client_id,
  providerId: row.provider_id,
  clientName: row.client_name,
  tradeId: row.trade_id,
  city: row.city ?? '',
  description: row.description,
  zoneHint: row.zone_hint,
  slot: row.slot,
  duration: row.duration,
  ...(row.contract_accepted_at ? { contractAcceptedAt: row.contract_accepted_at } : {}),
  amount: row.amount ?? 0,
  currency: row.currency,
  idempotencyKey: row.idempotency_key,
  status: row.status,
  ...(row.stage ? { stage: row.stage } : {}),
  stageAt: row.stage_at ?? {},
  ...(row.payment_method ? { paymentMethod: row.payment_method } : {}),
  ...(row.payment_ref ? { paymentRef: row.payment_ref } : {}),
  ...(row.paid_at ? { paidAt: row.paid_at } : {}),
  ...(row.response_deadline ? { responseDeadline: row.response_deadline } : {}),
  refundStatus: row.refund_status,
  ...(row.dispute ? { dispute: row.dispute } : {}),
  createdAt: row.created_at,
});

/* ------------------------------------------------------------------ */
/* Directory                                                          */
/* ------------------------------------------------------------------ */

const LISTING_COLUMNS = 'id,full_name,trade_id,zone,city,country,pricing,durations,bio,status,refusal_reason,available';

/**
 * The directory of one country: approved prestataires, plus the caller's own
 * listing whatever its status (the database shows nobody else's pending one).
 * A client never sees another country's prestataires (Client §11).
 */
export async function listListings(session: SupabaseSession, country?: 'CG' | 'US'): Promise<Listing[]> {
  const rows = await call<ListingRow[]>(
    session,
    `/rest/v1/provider_listings?select=${LISTING_COLUMNS}${country ? `&country=eq.${country}` : ''}&order=status.asc,updated_at.desc&limit=500`
  );
  return rows.map(listingFrom);
}

export async function getListing(session: SupabaseSession, id: string): Promise<Listing | null> {
  const rows = await call<ListingRow[]>(
    session,
    `/rest/v1/provider_listings?id=eq.${encodeURIComponent(id)}&select=${LISTING_COLUMNS},avatar_url&limit=1`
  );
  return rows[0] ? listingFrom(rows[0]) : null;
}

/**
 * Publishes (or refreshes) the account's listing from its prestataire record.
 * `status` is never sent — the database does not let the app set it.
 */
export async function upsertListing(session: SupabaseSession, account: Account): Promise<void> {
  const p = account.prestataire;
  if (!p || !account.profiles.includes('prestataire')) return;
  await call<void>(session, '/rest/v1/provider_listings?on_conflict=id', {
    method: 'POST',
    body: {
      id: session.userId,
      full_name: account.name,
      avatar_url: account.avatar ?? null,
      trade_id: p.tradeId,
      zone: p.zone,
      city: account.location.city ?? '',
      country: account.location.country === 'US' ? 'US' : 'CG',
      pricing: p.pricing ?? (p.hourlyRate > 0 ? { model: 'hourly', amount: p.hourlyRate, negotiable: false, currency: 'FCFA' } : null),
      durations: p.durations ?? [],
      bio: account.bio ?? '',
    },
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  });
}

/* ------------------------------------------------------------------ */
/* Requests                                                           */
/* ------------------------------------------------------------------ */

/**
 * Creates a draft: addressed to one prestataire, or — with `providerId: null`
 * — open to every approved, available prestataire of `tradeId` in `city`. In
 * both cases nothing is sent until the payment service confirms the payment.
 */
export async function createRequest(
  session: SupabaseSession,
  input: {
    providerId: string | null;
    /** Open requests only: who may see it. A directed one takes the prestataire's. */
    tradeId?: string;
    city?: string;
    description: string;
    zoneHint: string;
    address: string;
    slot: string;
    duration: MissionDuration;
    contractSigned: boolean;
    amount: number;
    currency: 'FCFA' | 'USD';
  }
): Promise<RemoteRequest> {
  const key = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  const rows = await call<RequestRow[]>(session, '/rest/v1/service_requests', {
    method: 'POST',
    body: {
      provider_id: input.providerId,
      ...(input.providerId === null ? { trade_id: input.tradeId ?? '', city: input.city ?? '' } : {}),
      description: input.description,
      zone_hint: input.zoneHint,
      slot: input.slot,
      duration: input.duration,
      // The server stamps its own time; this only says the box was ticked.
      contract_accepted_at: input.contractSigned ? new Date().toISOString() : null,
      amount: Math.round(input.amount),
      currency: input.currency,
      idempotency_key: key,
    },
    headers: { Prefer: 'return=representation' },
  });
  const created = requestFrom(rows[0]);
  // Stored apart, so the prestataire cannot read it before accepting.
  await call<void>(session, '/rest/v1/service_request_private', {
    method: 'POST',
    body: { request_id: created.id, address: input.address },
    headers: { Prefer: 'return=minimal' },
  });
  return created;
}

/** The slot the server gives a contact request: no time was asked for. */
export const NO_SLOT = T('À convenir');

/**
 * "Contacter" / "Demander un devis": opens a conversation with an approved
 * prestataire of the client's country, with no amount and no payment. Writing
 * again to the same prestataire continues the open conversation. Returns the
 * request that carries it.
 */
export async function contactProvider(session: SupabaseSession, providerId: string, message: string): Promise<string> {
  return call<string>(session, '/rest/v1/rpc/contact_provider', {
    method: 'POST',
    body: { p_provider: providerId, p_message: message },
  });
}

/** Requests this account made, newest first. */
export async function listMyRequests(session: SupabaseSession): Promise<RemoteRequest[]> {
  const rows = await call<RequestRow[]>(
    session,
    `/rest/v1/service_requests?client_id=eq.${encodeURIComponent(session.userId)}&select=*&order=created_at.desc&limit=100`
  );
  return rows.map(requestFrom);
}

/** Requests sent to this account as a prestataire. Drafts never appear. */
export async function listIncoming(session: SupabaseSession): Promise<RemoteRequest[]> {
  const rows = await call<RequestRow[]>(
    session,
    `/rest/v1/service_requests?provider_id=eq.${encodeURIComponent(session.userId)}&select=*&order=created_at.desc&limit=100`
  );
  return rows.map(requestFrom);
}

/** The exact address — null for a prestataire until the request is accepted. */
export async function getAddress(session: SupabaseSession, requestId: string): Promise<string | null> {
  const rows = await call<{ address: string }[]>(
    session,
    `/rest/v1/service_request_private?request_id=eq.${encodeURIComponent(requestId)}&select=address&limit=1`
  );
  return rows[0]?.address ?? null;
}

/**
 * There is no 'pay' action: the app cannot mark a request paid (security
 * finding F-01). Payment goes through `payRequest` below, and the server moves
 * the request to 'sent' once the operator has confirmed the money.
 */
export type RequestAction = 'cancel' | 'validate' | 'dispute' | 'accept' | 'decline' | 'advance';

export async function requestAction(
  session: SupabaseSession,
  requestId: string,
  action: RequestAction,
  payload: Record<string, unknown> = {}
): Promise<RemoteRequest> {
  const row = await call<RequestRow>(session, '/rest/v1/rpc/request_action', {
    method: 'POST',
    body: { p_request: requestId, p_action: action, p_payload: payload },
  });
  return requestFrom(row);
}

/* ------------------------------------------------------------------ */
/* Prestataire workspace (open requests, availability, History)       */
/* ------------------------------------------------------------------ */

/**
 * Open requests this prestataire may take: same trade and city, paid, not
 * expired, not declined. The database decides who sees what; this only asks.
 */
export async function listOpenRequests(session: SupabaseSession): Promise<RemoteRequest[]> {
  const rows = await call<RequestRow[]>(
    session,
    `/rest/v1/service_requests?provider_id=is.null&status=eq.sent&client_id=neq.${encodeURIComponent(session.userId)}&select=*&order=created_at.desc&limit=100`
  );
  return rows.map(requestFrom);
}

export type ClaimResult = 'claimed' | 'already_assigned' | 'expired' | 'not_found';

/** Accepts an open request. Atomic on the server: the first prestataire wins. */
export async function claimRequest(session: SupabaseSession, requestId: string): Promise<ClaimResult> {
  const result = await call<string>(session, '/rest/v1/rpc/claim_request', {
    method: 'POST',
    body: { p_request: requestId },
  });
  return (['claimed', 'already_assigned', 'expired'].includes(result) ? result : 'not_found') as ClaimResult;
}

/** "Pas pour moi": hides an open request from this prestataire only. */
export async function dismissRequest(session: SupabaseSession, requestId: string): Promise<void> {
  await call<void>(session, '/rest/v1/rpc/dismiss_request', { method: 'POST', body: { p_request: requestId } });
}

export type Dismissal = {
  requestId: string;
  reason: 'declined' | 'assigned' | 'expired';
  tradeId: string;
  zoneHint: string;
  slot: string;
  amount: number;
  currency: 'FCFA' | 'USD';
  at: string;
};

/** Open requests this prestataire declined or lost, for History. */
export async function listDismissals(session: SupabaseSession): Promise<Dismissal[]> {
  const rows = await call<
    { request_id: string; reason: Dismissal['reason']; trade_id: string; zone_hint: string; slot: string; amount: number; currency: string; at: string }[]
  >(session, '/rest/v1/request_dismissals?select=*&order=at.desc&limit=100');
  return rows.map((d) => ({
    requestId: d.request_id,
    reason: d.reason,
    tradeId: d.trade_id,
    zoneHint: d.zone_hint,
    slot: d.slot,
    amount: d.amount,
    currency: d.currency === 'USD' ? 'USD' : 'FCFA',
    at: d.at,
  }));
}

export async function setAvailable(session: SupabaseSession, available: boolean): Promise<void> {
  await call<void>(session, `/rest/v1/provider_listings?id=eq.${encodeURIComponent(session.userId)}`, {
    method: 'PATCH',
    body: { available },
    headers: { Prefer: 'return=minimal' },
  });
}

/* ------------------------------------------------------------------ */
/* Conversations                                                      */
/* ------------------------------------------------------------------ */

export type Conversation = {
  requestId: string;
  tradeId: string;
  status: RequestStatus;
  stage?: MissionStage;
  slot: string;
  /** The other party: the client's name, or the prestataire's. */
  counterpart: string;
  iAm: 'client' | 'prestataire';
  lastBody?: string;
  lastAt: string;
  lastMine: boolean;
  unread: number;
};

/** Every conversation of this account with unread counts, newest first. */
export async function listConversations(session: SupabaseSession): Promise<Conversation[]> {
  const rows = await call<
    {
      request_id: string;
      trade_id: string;
      status: RequestStatus;
      stage: MissionStage | null;
      slot: string;
      counterpart: string;
      i_am: 'client' | 'prestataire';
      last_body: string | null;
      last_at: string;
      last_mine: boolean | null;
      unread: number;
    }[]
  >(session, '/rest/v1/rpc/my_conversations', { method: 'POST', body: {} });
  return rows.map((c) => ({
    requestId: c.request_id,
    tradeId: c.trade_id,
    status: c.status,
    ...(c.stage ? { stage: c.stage } : {}),
    slot: c.slot,
    counterpart: c.counterpart,
    iAm: c.i_am,
    ...(c.last_body ? { lastBody: c.last_body } : {}),
    lastAt: c.last_at,
    lastMine: c.last_mine === true,
    unread: c.unread,
  }));
}

export async function markRead(session: SupabaseSession, requestId: string): Promise<void> {
  await call<void>(session, '/rest/v1/rpc/mark_read', { method: 'POST', body: { p_request: requestId } });
}

/** One request by id, if this account may read it. */
export async function getRequest(session: SupabaseSession, requestId: string): Promise<RemoteRequest | null> {
  const rows = await call<RequestRow[]>(
    session,
    `/rest/v1/service_requests?id=eq.${encodeURIComponent(requestId)}&select=*&limit=1`
  );
  return rows[0] ? requestFrom(rows[0]) : null;
}

/* ------------------------------------------------------------------ */
/* Payments                                                           */
/* ------------------------------------------------------------------ */

export type CollectionStatus = 'pending' | 'successful' | 'failed' | 'expired';

export type PaymentOutcome = {
  status: CollectionStatus;
  /** Where the request stands once the server has seen the collection. */
  requestStatus?: RequestStatus;
  /** Why it did not go through, in French. */
  reason?: string;
};

/** A refusal from the payment service; `code` is its error, e.g. `payments_unavailable`. */
export class PaymentError extends MarketplaceError {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

async function paymentCall<T>(session: SupabaseSession, body: Record<string, unknown>): Promise<T> {
  if (!marketplaceEnabled) throw new MarketplaceError(tr('Service indisponible sur cette version.'));
  let response: Response;
  try {
    response = await supabaseFetch('/functions/v1/payment', { method: 'POST', body }, session);
  } catch {
    throw new MarketplaceError(tr('Connexion impossible. Vérifiez votre réseau et réessayez.'));
  }
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!response.ok || payload.error) {
    throw new PaymentError(
      payload.message ?? tr("Le service de paiement n'a pas pu traiter la demande. Réessayez."),
      payload.error ?? 'unknown'
    );
  }
  return payload;
}

/** How long the operator leaves the PIN prompt up, plus slack for a slow network. */
export const PAYMENT_TIMEOUT_MS = 120_000;
const PAYMENT_POLL_MS = 3000;

/**
 * Pays a draft request by Mobile Money: the operator prompts `phone` for its
 * PIN, and this waits until the collection settles or the prompt runs out.
 *
 * The amount is the request's, read by the server; nothing here can change it.
 * Starting twice for the same request and number returns the same collection,
 * so a double tap or a retry never prompts — or debits — twice.
 */
export async function payRequest(
  session: SupabaseSession,
  requestId: string,
  method: 'mtn' | 'airtel',
  phone: string,
  options: { signal?: AbortSignal; onPending?: () => void; timeoutMs?: number; pollMs?: number } = {}
): Promise<PaymentOutcome> {
  const started = await paymentCall<{ collection: string; status: CollectionStatus }>(session, {
    action: 'start',
    request: requestId,
    method,
    phone,
  });
  options.onPending?.();
  const deadline = Date.now() + (options.timeoutMs ?? PAYMENT_TIMEOUT_MS);
  let last: PaymentOutcome = { status: started.status };
  do {
    if (options.signal?.aborted) break;
    try {
      last = await paymentCall<PaymentOutcome>(session, { action: 'status', collection: started.collection });
      // Settled, and the server has applied it (or flagged it) on the request.
      if (last.status !== 'pending' && (last.status !== 'successful' || last.requestStatus !== undefined)) return last;
    } catch (e) {
      // One failed read in the middle of a payment is not a failed payment.
      if (e instanceof PaymentError && e.code === 'invalid_token') throw e;
    }
    await new Promise((r) => setTimeout(r, options.pollMs ?? PAYMENT_POLL_MS));
  } while (Date.now() < deadline);
  return last.status === 'pending'
    ? { status: 'expired', reason: tr('Aucune confirmation reçue. Si votre compte a été débité, relancez le paiement avec le même numéro : il sera retrouvé, sans second débit.') }
    : last;
}

/* ------------------------------------------------------------------ */
/* Messages                                                           */
/* ------------------------------------------------------------------ */

export async function listMessages(session: SupabaseSession, requestId: string): Promise<RemoteMessage[]> {
  const rows = await call<{ id: number; sender_id: string; body: string; created_at: string }[]>(
    session,
    `/rest/v1/request_messages?request_id=eq.${encodeURIComponent(requestId)}&select=id,sender_id,body,created_at&order=created_at.asc&limit=500`
  );
  return rows.map((m) => ({ id: m.id, senderId: m.sender_id, body: m.body, createdAt: m.created_at }));
}

export async function sendMessage(session: SupabaseSession, requestId: string, body: string): Promise<void> {
  await call<void>(session, '/rest/v1/request_messages', {
    method: 'POST',
    body: { request_id: requestId, body },
    headers: { Prefer: 'return=minimal' },
  });
}
