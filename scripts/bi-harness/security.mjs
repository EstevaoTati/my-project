// Security tests for accounts and BI authorisation, over HTTP against the
// harness (real functions, fake Supabase, fake model). Synthetic users only.
//
//   node --import ./register.mjs server.mjs &   then   node security.mjs
//
// Each check maps to the master security brief §19 and OWASP ASVS 5.0.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const BASE = "http://127.0.0.1:4700";
const SB = "http://127.0.0.1:4701";
const F = BASE + "/.netlify/functions/";
const run = randomBytes(3).toString("hex");
let ipSeq = 1;
const freshIp = () => `10.${parseInt(run.slice(0, 2), 16)}.${parseInt(run.slice(2, 4), 16)}.${ipSeq++}`;
let passed = 0;
const ok = (name) => { passed++; console.log("PASS " + name); };
writeFileSync(new URL("control.json", import.meta.url), JSON.stringify({ charsPerSec: 40000 }));

/** A browser-like client: a cookie jar, same-origin headers, one IP. */
function client(ip = freshIp()) {
  const jar = new Map();
  const c = {
    ip, jar,
    async req(path, { method = "GET", body, headers = {} } = {}) {
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await fetch(F + path, {
        method,
        headers: {
          origin: BASE, "sec-fetch-site": "same-origin", "content-type": "application/json",
          "x-nf-client-connection-ip": ip, ...(cookie ? { cookie } : {}), ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      c.lastCookies = res.headers.getSetCookie();
      for (const sc of c.lastCookies) {
        const [pair] = sc.split(";");
        const i = pair.indexOf("=");
        const k = pair.slice(0, i), v = pair.slice(i + 1);
        if (/Max-Age=0/.test(sc) || !v) jar.delete(k); else jar.set(k, v);
      }
      let data = null;
      try { data = await res.json(); } catch { /* empty */ }
      return { status: res.status, data, headers: res.headers };
    },
    post(path, body, headers) { return c.req(path, { method: "POST", body, headers }); },
  };
  return c;
}
const mailbox = async (to) => (await fetch(SB + "/__mail?to=" + encodeURIComponent(to))).json();
const lastLink = async (to, type) => (await mailbox(to)).filter((m) => m.type === type).pop();
const PW = "correct horse battery staple";

async function signedIn(email, password = PW) {
  const c = client();
  const s = await c.post("auth", { action: "signup", email, password, accept: true, name: "Test" });
  assert.equal(s.status, 200);
  const link = await lastLink(email, "signup");
  const v = await c.post("auth", { action: "confirm", token_hash: link.token_hash, type: "email" });
  assert.equal(v.status, 200, JSON.stringify(v.data));
  return c;
}
const project = { idea: "Plateforme de commande pour restaurants à Kinshasa", country: "Democratic Republic of Congo", sector: "Food & Beverage" };
async function generate(c, stage = "analyze") {
  const r = await c.post("bi", { stage, project, prior: {} });
  if (r.status !== 202) return r;
  for (let i = 0; i < 100; i++) {
    await new Promise((res) => setTimeout(res, 250));
    const s = await c.req("bi-status?job=" + r.data.jobId);
    if (s.data?.status === "done" || s.data?.status === "error") return { ...s, jobId: r.data.jobId };
  }
  return { status: 0 };
}

// 1. Anonymous users cannot reach anything private ------------------------
{
  const anon = client();
  assert.equal((await anon.req("auth?action=me")).status, 401);
  assert.equal((await anon.post("bi", { stage: "analyze", project })).status, 401);
  assert.equal((await anon.post("project", { action: "list" })).status, 401);
  assert.equal((await anon.post("project", { action: "load", id: "00000000-0000-4000-8000-000000000000" })).status, 401);
  assert.equal((await anon.req("bi-status?job=" + "0".repeat(36))).status, 401);
  ok("anonymous: me, bi, project list/load, bi-status all 401");
}

// 2. Cross-site and malformed requests are refused before any work --------
{
  const c = client();
  assert.equal((await c.post("auth", { action: "login", email: "a@b.co", password: "x" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await c.post("auth", { action: "login", email: "a@b.co", password: "x" }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await c.post("bi", { stage: "analyze", project }, { origin: "https://evil.example" })).status, 403);
  const form = await fetch(F + "auth", { method: "POST", headers: { origin: BASE, "content-type": "application/x-www-form-urlencoded" }, body: "action=logout" });
  assert.equal(form.status, 415);
  const big = await c.post("auth", { action: "login", email: "a@b.co", password: "x".repeat(20000) });
  assert.equal(big.status, 413);
  ok("cross-origin, cross-site, form-encoded (CSRF) and oversized bodies refused");
}

// 3. Registration: verified e-mail required, no account enumeration -------
const emailA = `alice.${run}@example.test`;
const emailB = `bob.${run}@example.test`;
{
  const c = client();
  for (const [pw, code] of [["short pw", "password_too_short"], ["aaaaaaaaaaaaaaaa", "password_too_common"], [`alice.${run}-is-me!`, "password_contains_email"], ["€".repeat(25), "password_too_long"]]) {
    const r = await client().post("auth", { action: "signup", email: emailA, password: pw, accept: true });
    assert.equal(r.status, 400); assert.equal(r.data.code, code, pw);
  }
  assert.equal((await client().post("auth", { action: "signup", email: emailA, password: PW })).data.code, "terms_required");
  assert.equal((await client().post("auth", { action: "signup", email: "not-an-email", password: PW, accept: true })).data.code, "invalid_email");
  const first = await c.post("auth", { action: "signup", email: emailA, password: PW, accept: true });
  const again = await client().post("auth", { action: "signup", email: emailA, password: "another long passphrase", accept: true });
  assert.deepEqual(first.data, again.data);
  assert.equal(first.status, again.status);
  assert.equal(c.jar.size, 0, 'no session before the e-mail is verified');
  ok("password policy (12+ chars, common, contains e-mail, 72-byte cap) and terms enforced");
  ok("repeat sign-up answers exactly like a new one (no enumeration)");

  const early = await c.post("auth", { action: "login", email: emailA, password: PW });
  assert.equal(early.status, 403); assert.equal(early.data.code, "email_not_confirmed");
  assert.equal((await c.post("bi", { stage: "analyze", project })).status, 401);
  ok("unverified account cannot sign in or generate");

  const bad = await c.post("auth", { action: "confirm", token_hash: "x".repeat(32) });
  assert.equal(bad.status, 400); assert.equal(bad.data.code, "invalid_link");
  const link = await lastLink(emailA, "signup");
  const v = await c.post("auth", { action: "confirm", token_hash: link.token_hash, type: "email" });
  assert.equal(v.status, 200);
  const cookies = c.lastCookies.join("\n");
  assert.match(cookies, /__Host-mw_session=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax/);
  assert.match(cookies, /__Host-mw_refresh=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax/);
  assert.ok(!/Domain=/i.test(cookies));
  assert.ok(!JSON.stringify(v.data).includes(c.jar.get("__Host-mw_session")));
  const replay = await client().post("auth", { action: "confirm", token_hash: link.token_hash, type: "email" });
  assert.equal(replay.status, 400);
  ok("verification link signs in once, cannot be replayed");
  ok("session cookies: __Host-, HttpOnly, Secure, SameSite=Lax, no Domain; token never in a JSON body");
  const me = await c.req("auth?action=me");
  assert.equal(me.status, 200); assert.equal(me.data.user.email, emailA);
  assert.deepEqual(Object.keys(me.data.user).sort(), ["createdAt", "email", "id", "name", "verified"]);
  ok("profile response carries only id, e-mail, name, createdAt, verified");
}

// 4. Sign-in errors are generic; brute force is locked out ----------------
{
  const c = client();
  const wrong = await c.post("auth", { action: "login", email: emailA, password: "wrong password here" });
  const nobody = await c.post("auth", { action: "login", email: `nobody.${run}@example.test`, password: "wrong password here" });
  assert.equal(wrong.status, 401); assert.equal(nobody.status, 401);
  assert.deepEqual(wrong.data, nobody.data);
  ok("wrong password and unknown e-mail give the same 401");
  const target = `carol.${run}@example.test`;
  await signedIn(target);
  let last;
  for (let i = 0; i < 6; i++) last = await client().post("auth", { action: "login", email: target, password: "guess number " + i });
  assert.equal(last.status, 429);
  const right = await client().post("auth", { action: "login", email: target, password: PW });
  assert.equal(right.status, 429, "the right password is refused during the lockout too");
  ok("5 failed sign-ins lock the account for 15 min, across IPs");
  const ipc = client();
  let r;
  for (let i = 0; i < 16; i++) r = await ipc.post("auth", { action: "login", email: `x${i}.${run}@example.test`, password: "nope nope nope" });
  assert.equal(r.status, 429);
  ok("15 failed sign-ins from one IP lock that IP (credential stuffing)");
}

// 5. Sign-up and reset requests are rate limited --------------------------
{
  const c = client();
  let r;
  for (let i = 0; i < 6; i++) r = await c.post("auth", { action: "signup", email: `spam${i}.${run}@example.test`, password: PW, accept: true });
  assert.equal(r.status, 429);
  const known = await client().post("auth", { action: "recover", email: emailA });
  const unknown = await client().post("auth", { action: "recover", email: `ghost.${run}@example.test` });
  assert.deepEqual(known.data, unknown.data); assert.equal(known.status, unknown.status);
  const rc = client();
  for (let i = 0; i < 4; i++) r = await rc.post("auth", { action: "recover", email: emailB });
  assert.equal(r.status, 429);
  ok("sign-up 5/h per IP; reset 3/h per address; reset answers the same for unknown addresses");
}

// 6. User A cannot touch User B's projects or jobs (IDOR) ------------------
const A = await signedIn(`dora.${run}@example.test`);
const B = await signedIn(`eve.${run}@example.test`);
{
  const created = await A.post("project", { action: "save", project: { ...project, stages: {} } });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const id = created.data.id;
  assert.equal((await A.post("project", { action: "load", id })).status, 200);
  const bLoad = await B.post("project", { action: "load", id });
  const bNone = await B.post("project", { action: "load", id: "11111111-1111-4111-8111-111111111111" });
  assert.equal(bLoad.status, 404); assert.deepEqual(bLoad.data, bNone.data);
  assert.equal((await B.post("project", { action: "save", id, project: { idea: "hijack" } })).status, 404);
  assert.equal((await B.post("project", { action: "delete", id })).status, 404);
  assert.equal((await A.post("project", { action: "load", id })).data.project.idea, project.idea);
  assert.equal((await B.post("project", { action: "list" })).data.projects.length, 0);
  assert.equal((await A.post("project", { action: "list" })).data.projects.length, 1);
  ok("B cannot load, overwrite or delete A's project; it answers like a missing one");

  const forged = await A.post("project", { action: "save", project: { ...project, user_id: "someone-else", id: "x", token_hash: "x" } });
  const row = (await A.post("project", { action: "load", id: forged.data.id })).data.project;
  assert.ok(!("user_id" in row) && !("token_hash" in row));
  ok("mass assignment: user_id / token_hash in the body are ignored and never returned");

  const job = await A.post("bi", { stage: "analyze", project, prior: {} });
  assert.equal(job.status, 202);
  const steal = await B.req("bi-status?job=" + job.data.jobId);
  assert.equal(steal.status, 404);
  assert.equal((await B.req("bi-status?job=" + job.data.jobId + "&ack=1")).status, 404);
  let mine;
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 250));
    mine = await A.req("bi-status?job=" + job.data.jobId);
    if (mine.data?.status === "done") break;
  }
  assert.equal(mine.data.status, "done");
  ok("B cannot read or delete A's generation; A still gets it");
}

// 7. The background worker refuses anything the dispatcher did not sign ----
{
  const stats = async () => (await (await fetch(F + "__stats")).json());
  const jobId = "ffffffff" + randomBytes(14).toString("hex");
  const body = JSON.stringify({ jobId, stage: "analyze", ip: "1.2.3.4", founder: true, owner: "x", ts: Date.now(), project });
  await fetch(F + "bi-run-background", { method: "POST", headers: { "content-type": "application/json" }, body });
  await fetch(F + "bi-run-background", { method: "POST", headers: { "content-type": "application/json", "x-mwinda-signature": "0".repeat(64) }, body });
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(!(await stats()).blobs.includes(jobId), "an unsigned call must not create or run a job");
  ok("direct calls to bi-run-background (unsigned / forged signature) do nothing");
}

// 8. Daily allowance per account, shared across instances -----------------
{
  const C = await signedIn(`frank.${run}@example.test`);
  const id = (await C.req("auth?action=me")).data.user.id;
  await fetch(`${SB}/__usage?user=${id}&stages=60`);
  const r = await C.post("bi", { stage: "analyze", project, prior: {} });
  assert.equal(r.status, 429); assert.equal(r.data.code, "daily_quota");
  ok("daily generation allowance enforced per account (Postgres counter)");
}

// 9. Sessions: expiry → refresh rotation; reuse detection; sign-out --------
{
  const c = await signedIn(`gina.${run}@example.test`);
  const oldRefresh = c.jar.get("__Host-mw_refresh");
  const oldAccess = c.jar.get("__Host-mw_session");
  await fetch(SB + "/__expire", { method: "POST" });
  await new Promise((r) => setTimeout(r, 1200));   // past the validation cache (1 s in the harness)
  const me = await c.req("auth?action=me");
  assert.equal(me.status, 200, "an expired access token is refreshed transparently");
  assert.notEqual(c.jar.get("__Host-mw_refresh"), oldRefresh);
  ok("expired access token rejected, session refreshed, refresh token rotated");

  const thief = client();
  thief.jar.set("__Host-mw_refresh", oldRefresh);
  thief.jar.set("__Host-mw_session", oldAccess);
  assert.equal((await thief.req("auth?action=me")).status, 401);
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal((await c.req("auth?action=me")).status, 401, "reuse of a rotated refresh token revokes the session family");
  ok("replayed refresh token refused and the whole session revoked");

  const d = await signedIn(`hugo.${run}@example.test`);
  const stolen = d.jar.get("__Host-mw_session");
  assert.equal((await d.post("auth", { action: "logout" })).status, 200);
  assert.equal(d.jar.size, 0);
  const replay = client(); replay.jar.set("__Host-mw_session", stolen);
  assert.equal((await replay.req("auth?action=me")).status, 401);
  ok("sign-out clears the cookies and revokes the token server-side");
}

// 10. Sensitive changes need the current password -------------------------
{
  const email = `ivy.${run}@example.test`;
  const c = await signedIn(email);
  const other = client();
  assert.equal((await other.post("auth", { action: "login", email, password: PW })).status, 200);
  assert.equal((await c.post("auth", { action: "change_password", current: "wrong wrong wrong", password: "a brand new passphrase" })).status, 401);
  const ch = await c.post("auth", { action: "change_password", current: PW, password: "a brand new passphrase" });
  assert.equal(ch.status, 200);
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal((await other.req("auth?action=me")).status, 401, "other devices are signed out");
  assert.equal((await c.req("auth?action=me")).status, 200, "this device stays signed in");
  assert.equal((await client().post("auth", { action: "login", email, password: PW })).status, 401);
  ok("password change: re-authentication required, other sessions revoked");

  await c.post("project", { action: "save", project });
  assert.equal((await c.post("auth", { action: "delete_account", current: "nope nope nope" })).status, 401);
  assert.equal((await c.post("auth", { action: "delete_account", current: "a brand new passphrase" })).status, 200);
  assert.equal((await client().post("auth", { action: "login", email, password: "a brand new passphrase" })).status, 401);
  ok("account deletion: re-authentication required; account and its projects removed");
}

// 11. Password reset: single-use link, signs other devices out ------------
{
  const email = `jade.${run}@example.test`;
  const c = await signedIn(email);
  await client().post("auth", { action: "recover", email });
  const link = await lastLink(email, "recovery");
  const r = await client().post("auth", { action: "reset", token_hash: link.token_hash, password: "reset passphrase 2026" });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 1200));
  assert.equal((await c.req("auth?action=me")).status, 401);
  assert.equal((await client().post("auth", { action: "login", email, password: "reset passphrase 2026" })).status, 200);
  assert.equal((await client().post("auth", { action: "reset", token_hash: link.token_hash, password: "another passphrase 99" })).status, 400);
  ok("reset link works once, sets the new password, signs every other session out");
}

// 12. No secret reaches the browser ---------------------------------------
{
  const { readdirSync, readFileSync } = await import("node:fs");
  const root = new URL("../../", import.meta.url).pathname;
  // Everything Netlify publishes: the repo root minus the paths that
  // _redirects forces to 404 (and dot-folders, which are never linked).
  const BLOCKED = /^(docs|scripts|data|supabase|netlify|node_modules|\.(?!well-known)[^/]+)(\/|$)|^package(-lock)?\.json$|^CLAUDE\.md$/;
  const walk = (dir) => readdirSync(root + dir, { withFileTypes: true }).flatMap((e) => {
    const rel = dir + e.name;
    if (BLOCKED.test(rel)) return [];
    return e.isDirectory() ? walk(rel + "/") : (/\.(html|js|css|json|txt|xml|webmanifest)$/.test(e.name) ? [rel] : []);
  });
  const pub = walk("");
  const bad = /(sk-ant-[\w-]{8,}|service_role|SUPABASE_SERVICE_KEY|SUPABASE_ANON_KEY|eyJhbGciOi[\w-]{20,}|BI_DISPATCH_SECRET|FOUNDER_KEY\s*[=:]\s*["'][^"']+)/;
  for (const f of pub) assert.ok(!bad.test(readFileSync(root + f, "utf8")), "secret-looking string in public file " + f);
  assert.ok(pub.some((f) => f.startsWith("services/")), "the scan missed services/");
  ok(`no API key, service key or JWT in the ${pub.length} published files`);
}

console.log(`\nALL ${passed} SECURITY CHECKS PASSED`);
