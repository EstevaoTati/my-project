#!/usr/bin/env node
// Editorial dashboard, end to end: the REAL netlify/functions/editorial.mjs
// against a fake Supabase (REST + signed URLs), a fake Resend and a fake
// GitHub contents API. No key, no network.   node scripts/editorial-test.mjs
import http from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
const ok = (c, m) => { console.log((c ? "  ✓ " : "  ✗ ") + m); if (!c) failed++; };

// ------------------------------------------------------------ fake world
const T = { editorial_users: [], manuscript_submissions: [], submission_notes: [], author_messages: [], editorial_audit: [], submission_events: [], ai_jobs: [] };
const emails = []; let ghFile = null; const signed = [];
const pick = (rows, qs) => rows.filter((r) => [...qs].every(([k, v]) => {
  if (["select", "order", "limit"].includes(k)) return true;
  const i = v.indexOf("."); const op = v.slice(0, i), val = decodeURIComponent(v.slice(i + 1));
  if (op === "eq") return String(r[k]) === val;
  if (op === "neq") return String(r[k]) !== val;
  return true;
}));
const body = (req) => new Promise((res) => { const b = []; req.on("data", (c) => b.push(c)); req.on("end", () => res(Buffer.concat(b).toString())); });
const send = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname, b = await body(req);
  let m = /^\/rest\/v1\/(\w+)$/.exec(p);
  if (m) {
    if (req.headers.authorization) return send(res, 401, { code: "PGRST301" }); // new secret keys: apikey only
    const t = T[m[1]];
    if (req.method === "GET") { let rows = pick(t, u.searchParams); const lim = u.searchParams.get("limit"); if (lim) rows = rows.slice(0, +lim); return send(res, 200, rows); }
    if (req.method === "POST") { const row = { id: m[1] === "editorial_audit" ? t.length + 1 : randomUUID(), created_at: new Date().toISOString(), ...(m[1] === "editorial_users" ? { active: true, failed: 0 } : {}), ...JSON.parse(b) }; if (m[1] === "editorial_audit") row.at = new Date().toISOString(); t.push(row); return send(res, 201, [row]); }
    if (req.method === "PATCH") { const rows = pick(t, u.searchParams); rows.forEach((r) => Object.assign(r, JSON.parse(b))); return send(res, 200, rows); }
  }
  if ((m = /^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/.exec(p))) { signed.push({ bucket: m[1], path: m[2], expiresIn: JSON.parse(b).expiresIn }); return send(res, 200, { signedURL: `/object/sign/${m[1]}/${m[2]}?token=t` }); }
  if (p === "/emails") { emails.push(JSON.parse(b)); return send(res, 200, { id: "e1" }); }
  if (p === "/repos/EstevaoTati/my-project/contents/data/overrides.json") {
    if (req.method === "GET") return ghFile ? send(res, 200, { content: Buffer.from(ghFile).toString("base64"), sha: "abc" }) : send(res, 404, {});
    if (req.method === "PUT") { const j = JSON.parse(b); ghFile = Buffer.from(j.content, "base64").toString(); return send(res, 200, { ok: true, branch: j.branch }); }
  }
  send(res, 404, { error: p });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, {
  SUPABASE_URL: BASE + "/rest/v1/", SUPABASE_SERVICE_KEY: "sb_secret_x", IP_SALT: "s",
  RESEND_API_KEY: "re_x", RESEND_API_BASE: BASE, GITHUB_API_BASE: BASE,
  DASHBOARD_ADMIN_EMAIL: "Admin@LesElites.test", DASHBOARD_ADMIN_PASSWORD: "correct horse battery",
});
delete process.env.GITHUB_TOKEN; // the test decides when GitHub is configured
const handler = (await import(join(ROOT, "netlify/functions/editorial.mjs"))).default;

// A tiny browser: keeps the cookie, sends the CSRF header unless told not to.
function client(ip = "1.1.1.1") {
  let cookie = "";
  return async (action, data = {}, opts = {}) => {
    const r = await handler(new Request("https://leselitespublishinghouse.com/api/editorial", {
      method: "POST",
      headers: { "content-type": "application/json", host: "leselitespublishinghouse.com", origin: opts.origin || "https://leselitespublishinghouse.com", ...(opts.noHeader ? {} : { "x-requested-with": "editorial" }), cookie, "x-nf-client-connection-ip": ip },
      body: JSON.stringify({ action, ...data }),
    }));
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const j = await r.json();
    return { status: r.status, ...j, setCookie: sc };
  };
}

console.log("configuration");
process.env.EDITORIAL_SECRET = "short";
ok((await client()("me")).status === 501, "refuses to run without a 32-character EDITORIAL_SECRET");
process.env.EDITORIAL_SECRET = "x".repeat(48);

console.log("first admin and sessions");
const admin = client();
ok((await admin("list")).status === 401, "nothing readable without signing in");
ok((await admin("me", {}, { noHeader: true })).status === 403, "requests without the dashboard header are refused (CSRF)");
ok((await admin("me", {}, { origin: "https://evil.example" })).status === 403, "cross-site requests are refused");
const li = await admin("login", { email: "admin@leselites.test", password: "correct horse battery" });
ok(li.ok && li.user.role === "admin", "first sign-in creates the admin from the Netlify variables");
ok(/HttpOnly/.test(li.setCookie) && /Secure/.test(li.setCookie) && /SameSite=Strict/.test(li.setCookie), "session cookie is HttpOnly, Secure, SameSite=Strict");
ok(/^scrypt\$/.test(T.editorial_users[0].pass_hash) && !T.editorial_users[0].pass_hash.includes("correct"), "password stored as a salted scrypt hash only");
{ const mm = await admin("me"); ok(mm.ok && mm.user.email === "admin@leselites.test", "session works"); }
const stranger = client("9.9.9.9");
ok((await stranger("login", { email: "admin@leselites.test", password: "correct horse battery!" })).status === 401, "wrong password refused");
ok((await client()("login", { email: "other@x.test", password: "correct horse battery" })).status === 401, "bootstrap variables no longer work once an account exists");

console.log("team and roles");
ok((await admin("user_save", { name: "Éditrice", email: "ed@leselites.test", role: "editor", password: "editor password 1" })).ok, "admin creates an editor");
ok((await admin("user_save", { name: "Relecteur", email: "rv@leselites.test", role: "reviewer", password: "short" })).error === "weak", "weak passwords refused");
ok((await admin("user_save", { name: "Relecteur", email: "rv@leselites.test", role: "reviewer", password: "reviewer password 1" })).ok, "admin creates a reviewer");
const editor = client("2.2.2.2"), reviewer = client("3.3.3.3");
await editor("login", { email: "ed@leselites.test", password: "editor password 1" });
await reviewer("login", { email: "rv@leselites.test", password: "reviewer password 1" });
ok((await editor("users")).status === 403, "an editor cannot manage the team");
const rvId = T.editorial_users.find((u) => u.role === "reviewer").id;

console.log("manuscripts");
const sub = { id: randomUUID(), ref: "MS-261129-AAAAAA", status: "received", name: "Auteur", email: "auteur@example.com", title: "Un Livre", genre: "Essai", language: "Français", summary: "Résumé", file_path: "2026-11/MS-261129-AAAAAA.docx", file_name: "livre.docx", file_size: 1000, claim_hash: "secret-hash", ip_hash: "iphash", created_at: new Date().toISOString() };
const pend = { ...sub, id: randomUUID(), ref: "MS-261129-BBBBBB", status: "pending_upload" };
T.manuscript_submissions.push(sub, pend);
const lst = await editor("list");
ok(lst.ok && lst.rows.length === 1 && lst.rows[0].ref === sub.ref, "list shows received manuscripts, not abandoned uploads");
ok((await reviewer("list")).rows.length === 0, "a reviewer sees nothing until assigned");
ok((await reviewer("get", { id: sub.id })).status === 404, "a reviewer cannot open an unassigned manuscript");
ok((await editor("assign", { id: sub.id, user_id: rvId })).ok, "editor assigns the manuscript");
const g = await reviewer("get", { id: sub.id });
ok(g.ok && g.submission.title === "Un Livre" && !("claim_hash" in g.submission) && !("ip_hash" in g.submission), "the reviewer now opens it; internal hashes never leave the server");
ok((await reviewer("status", { id: sub.id, status: "accepted" })).status === 403, "a reviewer cannot change the status");
ok((await reviewer("note", { id: sub.id, body: "Chapitre 2 à resserrer." })).ok && T.submission_notes.length === 1, "a reviewer adds an internal note");
const d = await reviewer("download", { id: sub.id, what: "manuscript" });
ok(d.ok && signed.at(-1).expiresIn === 60 && signed.at(-1).bucket === "manuscripts", "download = a 60-second signed link to the private file");
ok((await reviewer("download", { id: sub.id, what: "ai:OTHER-REF/edition/x.docx" })).status === 400, "AI files of another manuscript are refused");
ok((await reviewer("download", { id: sub.id, what: "ai:" + sub.ref + "/work/source.json" })).status === 400, "agents' working files are refused");
ok((await editor("status", { id: sub.id, status: "accepted" })).ok && sub.status === "accepted", "editor sets the status (Accepted)");
ok((await editor("status", { id: sub.id, status: "hacked" })).status === 400, "unknown statuses refused");
const msg = await editor("message", { id: sub.id, subject: "Votre manuscrit", body: "Bonne nouvelle." });
ok(msg.ok && emails[0].to[0] === "auteur@example.com" && emails[0].reply_to === "leselitespublishinghouse@gmail.com" && /MS-261129-AAAAAA/.test(emails[0].subject), "message to the author: sent, Reply to the house, reference in the subject");
ok(T.author_messages.length === 1 && T.author_messages[0].delivered === true, "message kept in the file");
ok(["login", "user_create", "assign", "view", "note", "download", "status", "message"].every((a) => T.editorial_audit.some((r) => r.action === a)), "every sensitive action is in the audit log");

console.log("lockout");
const att = client("4.4.4.4");
for (let i = 0; i < 5; i++) await att("login", { email: "ed@leselites.test", password: "wrong password xx" });
ok((await att("login", { email: "ed@leselites.test", password: "editor password 1" })).status === 423, "5 wrong passwords lock the account (even the right one is refused)");

console.log("password change ends sessions");
const pw = await reviewer("password", { current: "reviewer password 1", next: "a brand new password" });
ok(pw.ok && /Max-Age=0/.test(pw.setCookie), "password changed, cookie cleared");
const old = client("5.5.5.5");
await old("login", { email: "rv@leselites.test", password: "a brand new password" });
ok((await old("me")).ok, "new password works");

console.log("catalogue");
const c0 = await editor("catalog");
ok(c0.ok && c0.books.length >= 8 && c0.editable === false, "catalogue listed; read-only without GITHUB_TOKEN");
ok((await editor("catalog_save", { book: c0.books[0].id, edit: {} })).status === 501, "saving refused without GITHUB_TOKEN");
process.env.GITHUB_TOKEN = "ghp_test";
const id0 = c0.books[0].id;
const sv = await editor("catalog_save", { book: id0, edit: { fr: { desc: "Nouvelle description." }, buy: { url: "javascript:alert(1)", label: "x" }, price: "24,90 $" } });
const saved = JSON.parse(ghFile || "{}");
ok(sv.ok && saved.books[id0].fr.desc === "Nouvelle description." && !saved.books[id0].buy && saved.books[id0].price === "24,90 $", "edit committed to data/overrides.json; a non-https link is dropped");
ok((await reviewer("catalog")).status === 401 || (await old("catalog")).status === 403, "reviewers cannot edit the catalogue");

console.log("logout");
const lo = await admin("logout");
ok(/Max-Age=0/.test(lo.setCookie) && (await admin("me")).status === 401, "logout ends the session");

server.close();
console.log(failed ? `\n${failed} check(s) FAILED` : "\nall editorial checks passed");
process.exit(failed ? 1 : 0);
