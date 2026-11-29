// LES ÉLITES — editorial dashboard API (/api/editorial).
//
// Who can do what (checked here, on every request — never in the browser):
//   reviewer  sees and annotates only the manuscripts assigned to them
//   editor    all manuscripts: status, assignment, notes, messages to authors,
//             catalogue edits
//   admin     everything an editor can, plus the team (accounts, roles)
//
// Sessions: an HttpOnly, Secure, SameSite=Strict cookie signed with
// EDITORIAL_SECRET (HMAC-SHA256), 8 hours, invalidated when the password
// changes. Passwords: scrypt with a per-user salt. Five wrong passwords lock
// the account for 15 minutes. Every sign-in, download, status change,
// assignment, message and account change is written to editorial_audit.
// Manuscripts are only ever handed out as 60-second signed links.
//
// First sign-in: while no account exists, DASHBOARD_ADMIN_EMAIL +
// DASHBOARD_ADMIN_PASSWORD create the first admin. After that they are ignored.
import { createHash, createHmac, randomBytes, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { env, db, signedUrl } from "./_agents.mjs";

const scrypt = promisify(_scrypt);
const COOKIE = "le_ed";
const SESSION_H = 8;
const ROLES = ["admin", "editor", "reviewer"];
const STATUSES = ["received", "in_review", "assessment", "more_info", "accepted", "declined", "in_production", "published", "decision_sent"];
const HOUSE_MAIL = "leselitespublishinghouse@gmail.com";
const MAX_BODY = 64 * 1024;

const json = (status, obj, headers = {}) => new Response(JSON.stringify(obj), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", ...headers },
});
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const b64u = (b) => Buffer.from(b).toString("base64url");
const secret = () => env("EDITORIAL_SECRET");
const uuid = (v) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
const str = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max) : "");
const EMAIL = /^[^\s@<>()[\],;:"]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;

// ---------------------------------------------------------------- passwords
async function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt.toString("base64")}$${key.toString("base64")}`;
}
async function checkPassword(pw, stored) {
  const [alg, N, r, p, s, h] = String(stored || "").split("$");
  if (alg !== "scrypt") { await scrypt(pw, "x", 64); return false; }
  const key = await scrypt(pw, Buffer.from(s, "base64"), 64, { N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
  const want = Buffer.from(h, "base64");
  return want.length === key.length && timingSafeEqual(want, key);
}
const strongEnough = (pw) => typeof pw === "string" && pw.length >= 12 && pw.length <= 200;

// ---------------------------------------------------------------- sessions
function sign(payload) {
  const body = b64u(JSON.stringify(payload));
  return body + "." + b64u(createHmac("sha256", secret()).update(body).digest());
}
function verify(token) {
  if (!token || !token.includes(".")) return null;
  const [body, mac] = token.split(".");
  const want = createHmac("sha256", secret()).update(body).digest();
  const got = Buffer.from(mac || "", "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try { const p = JSON.parse(Buffer.from(body, "base64url").toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
}
const cookieOf = (req) => (req.headers.get("cookie") || "").split(/;\s*/).map((c) => c.split("=")).find(([k]) => k === COOKIE)?.[1];
const setCookie = (v, maxAge) => `${COOKIE}=${v}; Path=/api/editorial; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
const pwTag = (hash) => sha(hash).slice(0, 16); // a password change ends every session

// ---------------------------------------------------------------- guards
const ipHash = (req) => sha((req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "").split(",")[0] + env("IP_SALT"));
const hits = new Map();
function throttled(key, max, ms) {
  const now = Date.now(), list = (hits.get(key) || []).filter((t) => now - t < ms);
  list.push(now); hits.set(key, list);
  return list.length > max;
}
function sameOrigin(req) {
  const o = req.headers.get("origin");
  if (!o) return true;
  try { return new URL(o).host === req.headers.get("host"); } catch { return false; }
}
async function audit(actor, action, target, meta, req) {
  try { await db.insert("editorial_audit", { actor_id: actor ? actor.id : null, action, target: target || null, meta: meta || {}, ip_hash: req ? ipHash(req) : null }); }
  catch (e) { console.error("audit", e.message); }
}
const can = (user, role) => role === "reviewer" || (role === "editor" ? user.role !== "reviewer" : user.role === "admin");

async function currentUser(req) {
  const s = verify(cookieOf(req));
  if (!s || !uuid(s.uid)) return null;
  const [u] = await db.get("editorial_users", `id=eq.${s.uid}&select=id,email,name,role,active,pass_hash`);
  if (!u || !u.active || pwTag(u.pass_hash) !== s.pt) return null;
  delete u.pass_hash;
  return u;
}

// ---------------------------------------------------------------- catalogue (overrides committed to GitHub)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
function baseCatalog() {
  try {
    const sb = { window: {} };
    vm.runInNewContext(readFileSync(join(ROOT, "data/catalog.js"), "utf8"), sb);
    return sb.window.LE_DATA;
  } catch (e) { console.error("catalog", e.message); return null; }
}
const GH = () => ({ token: env("GITHUB_TOKEN"), repo: env("GITHUB_REPO", "EstevaoTati/my-project"), branch: env("GITHUB_BRANCH", "les-elites-standalone"), path: "data/overrides.json" });
async function ghGet() {
  const g = GH();
  const r = await fetch(`${env("GITHUB_API_BASE", "https://api.github.com")}/repos/${g.repo}/contents/${g.path}?ref=${encodeURIComponent(g.branch)}`, { headers: { authorization: `Bearer ${g.token}`, accept: "application/vnd.github+json", "user-agent": "les-elites-editorial" } });
  if (r.status === 404) return { data: { books: {}, text: { fr: {}, en: {} } }, sha: null };
  if (!r.ok) throw new Error("github " + r.status);
  const j = await r.json();
  return { data: JSON.parse(Buffer.from(j.content, "base64").toString("utf8")), sha: j.sha };
}
async function ghPut(data, sha, who) {
  const g = GH();
  const r = await fetch(`${env("GITHUB_API_BASE", "https://api.github.com")}/repos/${g.repo}/contents/${g.path}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${g.token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "les-elites-editorial" },
    body: JSON.stringify({ message: `Catalogue edit from the editorial dashboard (${who})`, content: Buffer.from(JSON.stringify(data, null, 2) + "\n").toString("base64"), branch: g.branch, ...(sha ? { sha } : {}) }),
  });
  if (!r.ok) throw new Error("github " + r.status);
}
// Only these fields can be changed from the dashboard; the site regenerates on deploy.
function cleanBookEdit(e) {
  const out = {};
  for (const l of ["fr", "en"]) {
    if (e[l] && typeof e[l] === "object") {
      const t = str(e[l].title, 200), d = str(e[l].desc, 4000);
      if (t || d) out[l] = { ...(t ? { title: t } : {}), ...(d ? { desc: d } : {}) };
    }
  }
  if (e.buy && typeof e.buy === "object") {
    const url = str(e.buy.url, 500), label = str(e.buy.label, 60);
    if (url && /^https:\/\/[^\s]+$/.test(url)) out.buy = { label: label || "Acheter", url };
    if (e.buy.url === "") out.buy = null;
  }
  if (Array.isArray(e.languages)) out.languages = e.languages.map((x) => str(x, 40)).filter(Boolean).slice(0, 8);
  if (typeof e.price === "string") out.price = str(e.price, 40) || null;
  return out;
}

// ---------------------------------------------------------------- handler
export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "method" });
  if (!sameOrigin(req) || req.headers.get("x-requested-with") !== "editorial") return json(403, { error: "origin" });
  if (!env("SUPABASE_URL") || !env("SUPABASE_SERVICE_KEY") || secret().length < 32) return json(501, { error: "not_configured" });
  const text = await req.text();
  if (text.length > MAX_BODY) return json(413, { error: "too_large" });
  let b;
  try { b = JSON.parse(text || "{}"); } catch { return json(400, { error: "bad_json" }); }
  const ip = ipHash(req);

  try {
    // ---------- sign in / out
    if (b.action === "login") {
      if (throttled("login:" + ip, 10, 15 * 60e3)) return json(429, { error: "rate_limited" });
      const email = str(b.email, 200).toLowerCase(), pw = typeof b.password === "string" ? b.password : "";
      if (!email || !pw) return json(400, { error: "invalid" });
      let [u] = await db.get("editorial_users", `email=eq.${encodeURIComponent(email)}&select=*`);
      if (!u) {
        // Bootstrap: the very first admin, from Netlify variables.
        const anyone = await db.get("editorial_users", "select=id&limit=1");
        const be = env("DASHBOARD_ADMIN_EMAIL").toLowerCase(), bp = env("DASHBOARD_ADMIN_PASSWORD");
        const okB = !anyone.length && be && bp && strongEnough(bp) && email === be && pw.length === bp.length && timingSafeEqual(Buffer.from(pw), Buffer.from(bp));
        if (!okB) { await hashPassword("timing-pad"); await audit(null, "login_failed", email, {}, req); return json(401, { error: "credentials" }); }
        u = await db.insert("editorial_users", { email, name: "Administrateur", role: "admin", pass_hash: await hashPassword(pw) });
        await audit(u, "bootstrap_admin", email, {}, req);
      } else {
        if (u.locked_until && new Date(u.locked_until) > new Date()) return json(423, { error: "locked" });
        if (!u.active || !(await checkPassword(pw, u.pass_hash))) {
          const failed = (u.failed || 0) + 1;
          await db.patch("editorial_users", `id=eq.${u.id}`, { failed, ...(failed >= 5 ? { locked_until: new Date(Date.now() + 15 * 60e3).toISOString(), failed: 0 } : {}) });
          await audit(u, "login_failed", email, { failed }, req);
          return json(401, { error: "credentials" });
        }
      }
      await db.patch("editorial_users", `id=eq.${u.id}`, { failed: 0, locked_until: null, last_login_at: new Date().toISOString() });
      await audit(u, "login", email, {}, req);
      const token = sign({ uid: u.id, pt: pwTag(u.pass_hash), exp: Date.now() + SESSION_H * 3600e3 });
      return json(200, { ok: true, user: { id: u.id, email: u.email, name: u.name, role: u.role } }, { "set-cookie": setCookie(token, SESSION_H * 3600) });
    }
    if (b.action === "logout") return json(200, { ok: true }, { "set-cookie": setCookie("", 0) });

    const me = await currentUser(req);
    if (!me) return json(401, { error: "signin" });
    if (throttled("u:" + me.id, 240, 60e3)) return json(429, { error: "rate_limited" });
    const need = (role) => { if (!can(me, role)) throw Object.assign(new Error("forbidden"), { http: 403 }); };
    async function submission(id) {
      if (!uuid(id)) throw Object.assign(new Error("bad id"), { http: 400 });
      const [s] = await db.get("manuscript_submissions", `id=eq.${id}&select=*`);
      if (!s || (me.role === "reviewer" && s.assigned_to !== me.id)) throw Object.assign(new Error("not found"), { http: 404 });
      return s;
    }

    switch (b.action) {
      case "me":
        return json(200, { ok: true, user: me, statuses: STATUSES });

      case "list": {
        const q = ["select=id,ref,created_at,received_at,status,name,email,country,title,genre,language,assigned_to,ms_status,services", "order=created_at.desc", "limit=300", "status=neq.pending_upload"];
        if (STATUSES.includes(b.status)) q.push(`status=eq.${b.status}`);
        if (me.role === "reviewer") q.push(`assigned_to=eq.${me.id}`);
        let rows = await db.get("manuscript_submissions", q.join("&"));
        const s = str(b.q, 100).toLowerCase();
        if (s) rows = rows.filter((r) => [r.ref, r.name, r.email, r.title, r.genre].some((v) => String(v || "").toLowerCase().includes(s)));
        const team = me.role === "reviewer" ? [] : await db.get("editorial_users", "select=id,name,role,active&order=name.asc");
        return json(200, { ok: true, rows, team });
      }

      case "get": {
        const s = await submission(b.id);
        delete s.claim_hash; delete s.ip_hash;
        const [notes, events, messages, jobs] = await Promise.all([
          db.get("submission_notes", `submission_id=eq.${s.id}&select=id,body,created_at,author_id&order=created_at.asc`),
          db.get("submission_events", `submission_id=eq.${s.id}&select=status,actor,at:created_at&order=id.asc`).catch(() => []),
          can(me, "editor") ? db.get("author_messages", `submission_id=eq.${s.id}&select=subject,body,delivered,error,sent_at&order=sent_at.asc`) : [],
          db.get("ai_jobs", `submission_id=eq.${s.id}&select=edit_status,edit_outputs,edit_error,design_status,design_outputs,design_error,manus_task_url,email_sent_at`).catch(() => []),
        ]);
        await audit(me, "view", s.ref, {}, req);
        return json(200, { ok: true, submission: s, notes, events, messages, ai: jobs[0] || null });
      }

      case "download": {
        const s = await submission(b.id);
        let path = null, bucket = "manuscripts";
        if (b.what === "manuscript") path = s.file_path;
        else if (typeof b.what === "string" && b.what.startsWith("ai:")) {
          // Only files the agents produced for THIS manuscript.
          const p = b.what.slice(3);
          if (p.startsWith(s.ref + "/") && !p.includes("..") && !p.includes("/work/")) { path = p; bucket = "ai-deliverables"; }
        }
        if (!path) return json(400, { error: "invalid" });
        const url = await signedUrl(bucket, path, 60);
        await audit(me, "download", s.ref, { bucket, path }, req);
        return json(200, { ok: true, url });
      }

      case "note": {
        const s = await submission(b.id);
        const body = str(b.body, 4000);
        if (!body) return json(400, { error: "invalid" });
        await db.insert("submission_notes", { submission_id: s.id, author_id: me.id, body });
        await audit(me, "note", s.ref, {}, req);
        return json(200, { ok: true });
      }

      case "status": {
        need("editor");
        const s = await submission(b.id);
        if (!STATUSES.includes(b.status)) return json(400, { error: "invalid" });
        await db.patch("manuscript_submissions", `id=eq.${s.id}`, { status: b.status, updated_at: new Date().toISOString() });
        await audit(me, "status", s.ref, { from: s.status, to: b.status }, req);
        return json(200, { ok: true });
      }

      case "assign": {
        need("editor");
        const s = await submission(b.id);
        const to = b.user_id === null ? null : uuid(b.user_id);
        if (b.user_id !== null && !to) return json(400, { error: "invalid" });
        if (to) { const [u] = await db.get("editorial_users", `id=eq.${to}&active=eq.true&select=id`); if (!u) return json(400, { error: "invalid" }); }
        await db.patch("manuscript_submissions", `id=eq.${s.id}`, { assigned_to: to, updated_at: new Date().toISOString() });
        await audit(me, "assign", s.ref, { to }, req);
        return json(200, { ok: true });
      }

      case "message": {
        need("editor");
        const s = await submission(b.id);
        const subject = str(b.subject, 200), body = str(b.body, 6000);
        if (!subject || !body) return json(400, { error: "invalid" });
        let delivered = false, error = null;
        if (!env("RESEND_API_KEY")) error = "RESEND_API_KEY manquante";
        else {
          const r = await fetch(env("RESEND_API_BASE", "https://api.resend.com") + "/emails", {
            method: "POST",
            headers: { authorization: `Bearer ${env("RESEND_API_KEY")}`, "content-type": "application/json" },
            body: JSON.stringify({ from: env("NOTIFY_FROM", "LES ÉLITES <onboarding@resend.dev>"), to: [s.email], reply_to: env("NOTIFY_TO", HOUSE_MAIL).split(",")[0].trim(), subject: `${subject} — ${s.ref}`, text: body }),
          });
          delivered = r.ok;
          if (!r.ok) error = `Resend ${r.status}: ${(await r.text()).slice(0, 200)}`;
        }
        await db.insert("author_messages", { submission_id: s.id, sender_id: me.id, subject, body, delivered, error });
        await audit(me, "message", s.ref, { delivered }, req);
        return json(delivered ? 200 : 502, { ok: delivered, error });
      }

      case "password": {
        const [u] = await db.get("editorial_users", `id=eq.${me.id}&select=pass_hash`);
        if (!(await checkPassword(String(b.current || ""), u.pass_hash))) return json(401, { error: "credentials" });
        if (!strongEnough(b.next)) return json(400, { error: "weak" });
        await db.patch("editorial_users", `id=eq.${me.id}`, { pass_hash: await hashPassword(b.next) });
        await audit(me, "password", me.email, {}, req);
        return json(200, { ok: true }, { "set-cookie": setCookie("", 0) });
      }

      // ---------- team (admin)
      case "users": {
        need("admin");
        return json(200, { ok: true, users: await db.get("editorial_users", "select=id,email,name,role,active,last_login_at,created_at&order=created_at.asc") });
      }
      case "user_save": {
        need("admin");
        const role = ROLES.includes(b.role) ? b.role : null, name = str(b.name, 120);
        if (b.id) {
          const id = uuid(b.id); if (!id) return json(400, { error: "invalid" });
          if (id === me.id && (b.active === false || (role && role !== "admin"))) return json(400, { error: "self" });
          const patch = { ...(role ? { role } : {}), ...(name ? { name } : {}), ...(typeof b.active === "boolean" ? { active: b.active } : {}) };
          if (b.password) { if (!strongEnough(b.password)) return json(400, { error: "weak" }); patch.pass_hash = await hashPassword(b.password); patch.failed = 0; patch.locked_until = null; }
          await db.patch("editorial_users", `id=eq.${id}`, patch);
          await audit(me, "user_update", id, { role: patch.role, active: patch.active, password: !!b.password }, req);
          return json(200, { ok: true });
        }
        const email = str(b.email, 200).toLowerCase();
        if (!EMAIL.test(email) || !role || !name) return json(400, { error: "invalid" });
        if (!strongEnough(b.password)) return json(400, { error: "weak" });
        const [dupe] = await db.get("editorial_users", `email=eq.${encodeURIComponent(email)}&select=id`);
        if (dupe) return json(409, { error: "exists" });
        await db.insert("editorial_users", { email, name, role, pass_hash: await hashPassword(b.password) });
        await audit(me, "user_create", email, { role }, req);
        return json(200, { ok: true });
      }

      // ---------- catalogue (editor+)
      case "catalog": {
        need("editor");
        const base = baseCatalog();
        const books = (base ? base.books : []).map((x) => ({ id: x.id, fr: { title: x.fr.title, desc: x.fr.desc || "" }, en: { title: x.en.title, desc: x.en.desc || "" }, buy: x.buy || null, languages: x.languages || [], price: x.price || null }));
        let overrides = { books: {} }, editable = !!env("GITHUB_TOKEN");
        if (editable) { try { overrides = (await ghGet()).data; } catch (e) { editable = false; console.error("catalog read", e.message); } }
        return json(200, { ok: true, books, overrides, editable });
      }
      case "catalog_save": {
        need("editor");
        if (!env("GITHUB_TOKEN")) return json(501, { error: "github_not_configured" });
        const id = str(b.book, 120);
        const base = baseCatalog();
        if (!base || !base.books.some((x) => x.id === id)) return json(400, { error: "invalid" });
        const { data, sha: fileSha } = await ghGet();
        data.books = data.books || {};
        const edit = cleanBookEdit(b.edit || {});
        if (Object.keys(edit).length) data.books[id] = { ...(data.books[id] || {}), ...edit }; else delete data.books[id];
        await ghPut(data, fileSha, me.email);
        await audit(me, "catalog_save", id, { fields: Object.keys(edit) }, req);
        return json(200, { ok: true });
      }

      case "audit": {
        need("admin");
        return json(200, { ok: true, rows: await db.get("editorial_audit", "select=at,action,target,meta,actor_id&order=at.desc&limit=200") });
      }
    }
    return json(400, { error: "action" });
  } catch (e) {
    if (e.http) return json(e.http, { error: e.message });
    console.error("editorial", b.action, e.message);
    return json(502, { error: "upstream" });
  }
};

export const config = { path: "/api/editorial" };
