// In-memory Supabase for the harness: the slice of Auth (GoTrue) and PostgREST
// the functions actually call, plus a mailbox so tests can follow the
// verification and reset links. Behaviour copies Supabase where it matters to
// security: e-mail confirmation on, repeat sign-ups answered like new ones,
// refresh tokens rotate and a reused one is refused, sign-out revokes.
//
// Test-only endpoints (never in production — this file is not deployed):
//   GET  /__mail?to=<email>   messages sent to that address
//   POST /__expire            expire every access token (forces refresh)
//   GET  /__state             counts, for assertions
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";

const users = new Map();      // id -> { id, email, password, confirmed, meta, created_at }
const access = new Map();     // token -> { userId, sid, exp }
const refresh = new Map();    // token -> { userId, sid, used }
const links = new Map();      // token_hash -> { userId, type, used, exp }
const mail = [];
const tables = { projects: [], events: [], leads: [], bi_usage: [] };
const tok = () => randomBytes(24).toString("base64url");
const ACCESS_TTL = Number(process.env.FAKE_ACCESS_TTL || 3600);

function session(u, sid = randomUUID()) {
  const a = tok(), r = tok();
  access.set(a, { userId: u.id, sid, exp: Date.now() + ACCESS_TTL * 1000 });
  refresh.set(r, { userId: u.id, sid, used: false });
  return { access_token: a, refresh_token: r, expires_in: ACCESS_TTL, token_type: "bearer", user: view(u) };
}
const view = (u) => ({
  id: u.id, email: u.email, created_at: u.created_at, user_metadata: u.meta,
  email_confirmed_at: u.confirmed ? u.created_at : null, confirmed_at: u.confirmed ? u.created_at : null,
});
const byEmail = (e) => [...users.values()].find((u) => u.email === e);
function queueMail(to, type, userId) {
  const token_hash = tok();
  links.set(token_hash, { userId, type, used: false, exp: Date.now() + 3600_000 });
  mail.push({ to, type, token_hash, at: Date.now() });
}
function bearer(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  return m ? m[1] : null;
}
function userFromToken(req) {
  const t = access.get(bearer(req));
  if (!t || t.exp < Date.now()) return null;
  return users.get(t.userId) || null;
}
function revoke(pred) {
  for (const [k, v] of access) if (pred(v)) access.delete(k);
  for (const [k, v] of refresh) if (pred(v)) refresh.delete(k);
}

// ----------------------------------------------------------- PostgREST --
function filterRows(rows, params) {
  let out = rows;
  for (const [k, v] of params) {
    if (["select", "order", "limit"].includes(k)) continue;
    const m = /^eq\.(.*)$/.exec(v);
    if (m) out = out.filter((r) => String(r[k]) === m[1]);
  }
  const order = params.get("order");
  if (order) {
    const [col, dir] = order.split(".");
    out = [...out].sort((a, b) => (a[col] < b[col] ? -1 : 1) * (dir === "desc" ? -1 : 1));
  }
  const lim = Number(params.get("limit"));
  if (lim) out = out.slice(0, lim);
  const sel = params.get("select");
  if (sel && sel !== "*") out = out.map((r) => Object.fromEntries(sel.split(",").map((c) => [c, r[c]])));
  return out;
}

function rest(req, res, path, params, body, send) {
  if (req.headers.apikey !== process.env.SUPABASE_SERVICE_KEY) return send(401, { message: "invalid key" });
  if (path === "/rpc/bi_take_credit") {
    const { p_user, p_limit } = body;
    const day = new Date().toISOString().slice(0, 10);
    let row = tables.bi_usage.find((r) => r.user_id === p_user && r.day === day);
    if (!row) { row = { user_id: p_user, day, stages: 0 }; tables.bi_usage.push(row); }
    if (row.stages >= p_limit) return send(200, -1);
    row.stages++;
    return send(200, p_limit - row.stages);
  }
  const table = path.slice(1);
  if (table === "kpi_overview") return send(200, [{ projects: tables.projects.length }]);
  if (!tables[table]) return send(200, []);
  const now = new Date(Date.now() + Math.random()).toISOString();
  if (req.method === "GET") return send(200, filterRows(tables[table], params));
  if (req.method === "POST") {
    const row = { id: randomUUID(), created_at: now, updated_at: now, ...body };
    if (table === "projects" && row.user_id && !users.has(row.user_id)) return send(409, { message: "fk violation" });
    tables[table].push(row);
    return send(201, [row]);
  }
  if (req.method === "PATCH") {
    const hit = filterRows(tables[table], new URLSearchParams([...params].filter(([k]) => !["select", "order", "limit"].includes(k))));
    const ids = new Set(hit.map((r) => r.id));
    const out = [];
    for (const r of tables[table]) if (ids.has(r.id)) { Object.assign(r, body, { updated_at: now }); out.push(r); }
    return send(200, out);
  }
  if (req.method === "DELETE") {
    const hit = new Set(filterRows(tables[table], params).map((r) => r.id));
    const out = tables[table].filter((r) => hit.has(r.id));
    tables[table] = tables[table].filter((r) => !hit.has(r.id));
    return send(200, out);
  }
  return send(405, {});
}

// ---------------------------------------------------------------- Auth --
function auth(req, path, params, body, send) {
  if (req.headers.apikey !== process.env.SUPABASE_ANON_KEY && req.headers.apikey !== process.env.SUPABASE_SERVICE_KEY) {
    return send(401, { message: "invalid key" });
  }
  const err = (status, code) => send(status, { error_code: code, msg: code });

  if (path === "/signup" && req.method === "POST") {
    const email = String(body.email || "").toLowerCase();
    const existing = byEmail(email);
    if (existing) {
      // Supabase with confirmation on: an obfuscated user, no session, no error.
      if (!existing.confirmed) queueMail(email, "signup", existing.id);
      return send(200, { id: randomUUID(), email, user_metadata: {}, identities: [] });
    }
    if (String(body.password).length < 6) return err(422, "weak_password");
    const u = { id: randomUUID(), email, password: body.password, confirmed: process.env.FAKE_AUTOCONFIRM === "1", meta: body.data || {}, created_at: new Date().toISOString() };
    users.set(u.id, u);
    if (u.confirmed) return send(200, session(u));
    queueMail(email, "signup", u.id);
    return send(200, view(u));
  }
  if (path === "/verify" && req.method === "POST") {
    const l = links.get(body.token_hash);
    const want = body.type === "recovery" ? "recovery" : "signup";
    if (!l || l.used || l.exp < Date.now() || l.type !== want) return err(403, "otp_expired");
    l.used = true;
    const u = users.get(l.userId);
    if (!u) return err(403, "otp_expired");
    u.confirmed = true;
    return send(200, session(u));
  }
  if (path === "/token" && req.method === "POST") {
    const grant = params.get("grant_type");
    if (grant === "password") {
      const u = byEmail(String(body.email || "").toLowerCase());
      if (!u || u.password !== body.password) return err(400, "invalid_credentials");
      if (!u.confirmed) return err(400, "email_not_confirmed");
      return send(200, session(u));
    }
    if (grant === "refresh_token") {
      const r = refresh.get(body.refresh_token);
      if (!r) return err(400, "refresh_token_not_found");
      if (r.used) {
        // Reuse of a rotated token: Supabase revokes the whole session family.
        revoke((v) => v.sid === r.sid);
        return err(400, "refresh_token_already_used");
      }
      r.used = true;
      const u = users.get(r.userId);
      if (!u) return err(400, "user_not_found");
      for (const [k, v] of access) if (v.sid === r.sid) access.delete(k);
      return send(200, session(u, r.sid));
    }
    return err(400, "unsupported_grant_type");
  }
  if (path === "/user" && req.method === "GET") {
    const u = userFromToken(req);
    return u ? send(200, view(u)) : err(401, "bad_jwt");
  }
  if (path === "/user" && req.method === "PUT") {
    const u = userFromToken(req);
    if (!u) return err(401, "bad_jwt");
    if (body.password !== undefined) {
      if (body.password === u.password) return err(422, "same_password");
      u.password = body.password;
    }
    if (body.data) u.meta = { ...u.meta, ...body.data };
    return send(200, view(u));
  }
  if (path === "/logout" && req.method === "POST") {
    const t = access.get(bearer(req));
    if (!t) return send(204, null);
    const scope = params.get("scope") || "global";
    if (scope === "local") revoke((v) => v.sid === t.sid);
    else if (scope === "others") revoke((v) => v.userId === t.userId && v.sid !== t.sid);
    else revoke((v) => v.userId === t.userId);
    return send(204, null);
  }
  if (path === "/recover" && req.method === "POST") {
    const u = byEmail(String(body.email || "").toLowerCase());
    if (u) queueMail(u.email, "recovery", u.id);
    return send(200, {});
  }
  const del = /^\/admin\/users\/([\w-]+)$/.exec(path);
  if (del && req.method === "DELETE") {
    if (req.headers.apikey !== process.env.SUPABASE_SERVICE_KEY) return err(403, "not_admin");
    if (!users.delete(del[1])) return err(404, "user_not_found");
    revoke((v) => v.userId === del[1]);
    tables.projects = tables.projects.filter((p) => p.user_id !== del[1]);
    tables.bi_usage = tables.bi_usage.filter((p) => p.user_id !== del[1]);
    return send(200, {});
  }
  return err(404, "not_found");
}

export function startFakeSupabase(port) {
  return new Promise((resolve) => {
    createServer(async (req, res) => {
      const url = new URL(req.url, "http://x");
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let body = {};
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; } catch { body = {}; }
      const reply = (status, data) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(data === null ? "" : JSON.stringify(data));
      };
      if (url.pathname === "/__mail") return reply(200, mail.filter((m) => m.to === url.searchParams.get("to")));
      if (url.pathname === "/__expire") { for (const v of access.values()) v.exp = 0; return reply(200, { ok: true }); }
      if (url.pathname === "/__state") return reply(200, { users: users.size, projects: tables.projects.length, sessions: refresh.size });
      if (url.pathname === "/__usage") {
        const day = new Date().toISOString().slice(0, 10), user_id = url.searchParams.get("user");
        tables.bi_usage = tables.bi_usage.filter((r) => r.user_id !== user_id);
        tables.bi_usage.push({ user_id, day, stages: Number(url.searchParams.get("stages")) });
        return reply(200, { ok: true });
      }
      if (url.pathname === "/__confirm") { const u = byEmail(url.searchParams.get("email")); if (u) u.confirmed = true; return reply(200, { ok: Boolean(u) }); }
      if (url.pathname.startsWith("/auth/v1")) return auth(req, url.pathname.slice(8), url.searchParams, body, reply);
      if (url.pathname.startsWith("/rest/v1")) return rest(req, res, url.pathname.slice(8), url.searchParams, body, reply);
      reply(404, {});
    }).listen(port, "127.0.0.1", resolve);
  });
}
