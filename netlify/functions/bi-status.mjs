// MWINDA AI BUSINESS INTELLIGENCE — job status.
//
// The browser polls this while bi-run-background.mjs works. It is deliberately
// tiny and fast: no model, no reference data, one blob read.
//
// A result is served only to the account that started it: the job record
// carries its owner, and the session is verified on every poll. Someone else's
// job id answers exactly like an unknown one (404). The id is also 112 random
// bits, so this is defence in depth, not the only lock. Rate limited, because
// a poll loop is repetitive and a broken client should not hammer it.
import { json, clientIp, SlidingWindow } from "./_security.mjs";
import { getJob, dropJob } from "./_jobs.mjs";
import { currentUser, withCookies } from "./_auth.mjs";

// A client polls every 2-4s for at most a few minutes, and "generate the
// complete dossier" runs four stages at once. Generous, but not unbounded.
const POLL_RATE = new SlidingWindow({ windowMs: 600_000, max: 1500 });

/**
 * `originRejected` cannot be used here: it treats a missing Origin header as
 * hostile, and browsers do not send Origin on same-origin GET requests. Using
 * it would 403 every single poll — the endpoint would never once answer.
 *
 * `sec-fetch-site` is the header that carries this information for a GET, so
 * check that instead. It is only a hardening measure either way: this endpoint
 * is read-only, rate limited, and the job id is 18 random bytes, so there is
 * nothing here for a cross-site caller to reach without already having the id.
 */
function crossSite(req) {
  const site = req.headers.get("sec-fetch-site");
  return !!site && site !== "same-origin" && site !== "none";
}

export default async (req) => {
  if (req.method !== "GET") return json(405, { error: "method not allowed" });
  if (crossSite(req)) return json(403, { error: "forbidden" });

  const ip = clientIp(req);
  const wait = POLL_RATE.check(ip);
  if (wait) return json(429, { error: "too many status checks" }, { "retry-after": String(wait) });

  const params = new URL(req.url).searchParams;
  const id = params.get("job") || "";
  if (!/^[0-9a-f]{36}$/.test(id)) return json(400, { error: "invalid job id" });

  const session = await currentUser(req);
  if (!session.user) return withCookies(json(401, { error: "not signed in", code: "signed_out" }), session.cookies);
  const reply = (status, body) => withCookies(json(status, body), session.cookies);

  // The browser confirms it has stored the result; only then is it deleted.
  // Deleting on the first read lost finished work whenever that one response
  // did not arrive — a phone switching networks, a tab backgrounded mid-poll:
  // the next poll found nothing, and the founder was told to start again.
  let rec;
  try {
    rec = await getJob(id);
  } catch (error) {
    console.error("bi-status read error", error?.message);
    return reply(503, { error: "the generation store is unavailable — please retry" });
  }

  if (!rec || rec.owner !== session.user.id) return reply(404, { error: "unknown or expired job" });

  if (params.get("ack") === "1") {
    await dropJob(id);
    return reply(200, { ok: true });
  }

  if (rec.status === "done") {
    // Kept until acknowledged (or until the TTL sweep): a business plan should
    // not sit in a store longer than it must, but it must survive one lost reply.
    return reply(200, { status: "done", stage: rec.stage, data: rec.data });
  }
  if (rec.status === "error") {
    await dropJob(id);
    return reply(200, { status: "error", stage: rec.stage, error: rec.error });
  }
  if (rec.status === "expired") {
    await dropJob(id);
    return reply(200, { status: "error", stage: rec.stage, error: "the generation timed out — please retry" });
  }

  return reply(200, { status: rec.status || "running", stage: rec.stage, chars: rec.chars || 0 });
};
