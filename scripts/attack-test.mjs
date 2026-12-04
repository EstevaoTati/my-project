#!/usr/bin/env node
// Adversarial integration test: the REAL netlify/functions/submit.mjs against a
// fake Supabase (REST + RPC + Storage, same contracts as migrations 0001-0004)
// and a fake Resend, on localhost. Synthetic data only; no network.
//   node scripts/attack-test.mjs
// Phase 1 runs with migration 0004 applied (Postgres limiter, security_events);
// phase 2 with it missing (memory limiter + legacy row count, in-memory risk).
import http from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
const ok = (c, m) => { console.log((c ? "  ✓ " : "  ✗ ") + m); if (!c) failed++; };

// ------------------------------------------------------------------ fake world
const tables = { manuscript_submissions: [], submission_events: [], ai_jobs: [], contact_messages: [], security_events: [] };
const storage = new Map(), buckets = new Map();
const mails = [], kicks = [];
let migration4 = true;
const readBody = (req) => new Promise((res) => { const b = []; req.on("data", (c) => b.push(c)); req.on("end", () => res(Buffer.concat(b))); });
const send = (res, code, obj, type = "application/json") => { res.writeHead(code, { "content-type": type }); res.end(typeof obj === "string" || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj)); };
const match = (r, qs) => [...qs].every(([k, v]) => {
  if (["select", "limit", "order"].includes(k)) return true;
  const i = v.indexOf("."), op = v.slice(0, i), val = v.slice(i + 1);
  if (op === "eq") return String(r[k]) === val;
  if (op === "is") return r[k] == null;
  if (op === "gte") return String(r[k]) >= val;
  return false; // unknown operator: match nothing (PostgREST would 400)
});
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname, body = await readBody(req);
  if (/^\/(rest|storage)\/v1\//.test(p) && !/\/upload\/sign\//.test(p) && req.headers.apikey !== "sb_secret_attack") return send(res, 401, { code: "PGRST301", message: "JWT secret leaked? no: bad key" });
  let m;
  if ((m = /^\/rest\/v1\/rpc\/(\w+)$/.exec(p))) {
    if (!migration4) return send(res, 404, { code: "PGRST202", message: "function not found" });
    const a = JSON.parse(body), now = Date.now() / 1000, b = buckets.get(a.p_key) || { t: a.p_capacity, at: now };
    const t = Math.min(a.p_capacity, b.t + (now - b.at) * a.p_refill_per_sec), allowed = t >= a.p_cost;
    buckets.set(a.p_key, { t: allowed ? t - a.p_cost : t, at: now });
    return send(res, 200, [{ allowed, remaining: 0, retry_after_s: allowed ? 0 : Math.ceil((a.p_cost - t) / a.p_refill_per_sec) }]);
  }
  if (p === "/storage/v1/object/move") { const a = JSON.parse(body), k = `${a.bucketId}/${a.sourceKey}`; if (!storage.has(k)) return send(res, 404, {}); storage.set(`${a.bucketId}/${a.destinationKey}`, storage.get(k)); storage.delete(k); return send(res, 200, {}); }
  if ((m = /^\/rest\/v1\/(\w+)$/.exec(p))) {
    if (m[1] === "security_events" && !migration4) return send(res, 404, { code: "PGRST205" });
    const t = tables[m[1]];
    if (!t) return send(res, 404, { code: "PGRST205" });
    if (req.method === "GET") return send(res, 200, t.filter((r) => match(r, u.searchParams)));
    if (req.method === "POST") {
      const rows = [].concat(JSON.parse(body)).map((r) => ({ id: randomUUID(), created_at: new Date().toISOString(), at: new Date().toISOString(), ...r }));
      if (m[1] === "manuscript_submissions" && rows.some((r) => !["pending_upload", "received"].includes(r.status))) return send(res, 400, { code: "22P02" });
      t.push(...rows); return send(res, 201, req.headers.prefer === "return=representation" ? rows : "");
    }
    if (req.method === "PATCH") { const rows = t.filter((r) => match(r, u.searchParams)); rows.forEach((r) => Object.assign(r, JSON.parse(body))); return send(res, 200, req.headers.prefer === "return=representation" ? rows : ""); }
  }
  if ((m = /^\/storage\/v1\/object\/upload\/sign\/([^/]+)\/(.+)$/.exec(p))) {
    if (req.method === "POST") return send(res, 200, { url: `/object/upload/sign/${m[1]}/${m[2]}?token=t` });
    storage.set(`${m[1]}/${m[2]}`, body); return send(res, 200, {});
  }
  if ((m = /^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/.exec(p))) return send(res, 200, { signedURL: `/object/sign/${m[1]}/${m[2]}?token=s` });
  if ((m = /^\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(p))) { const b = storage.get(`${m[1]}/${m[2]}`); return b ? send(res, 200, b, "application/octet-stream") : send(res, 400, { error: "not_found" }); }
  if (p === "/emails") { mails.push(JSON.parse(body)); return send(res, 200, { id: "e" }); }
  if (p === "/.netlify/functions/ai-agents-background") { kicks.push(1); return send(res, 202, ""); }
  send(res, 404, {});
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const SECRETS = { SUPABASE_SERVICE_KEY: "sb_secret_attack", RESEND_API_KEY: "re_attack_secret", AGENTS_SECRET: "agents-secret-attack-0123456789", SECURITY_SECRET: "security-master-attack-0123456789abcdef" };
Object.assign(process.env, SECRETS, { SUPABASE_URL: BASE, RESEND_API_BASE: BASE, URL: BASE, SECURITY_POW_BITS: "10", NOTIFY_TO: "house@example.org" });
const submit = (await import(join(ROOT, "netlify/functions/submit.mjs"))).default;
const S = await import(join(ROOT, "netlify/functions/_security.mjs"));

const responses = [];
async function call({ ip = "198.51.100.1", body, headers = {}, method = "POST", raw } = {}) {
  const h = { "content-type": "application/json", host: "les-elites.test", "x-nf-client-connection-ip": ip, ...headers };
  const r = await submit(new Request("https://les-elites.test/api/submit", { method, headers: h, body: method === "GET" ? undefined : raw ?? JSON.stringify(body) }));
  const text = await r.text(); let json = {}; try { json = JSON.parse(text); } catch {}
  responses.push({ r, text });
  return { ...json, state: json.status, status: r.status, headers: r.headers };
}
const contact = (o = {}) => ({ kind: "contact", name: "Visiteur", email: "v@example.org", message: "Bonjour", consent: true, ...o });
const manuscript = (o = {}) => ({ kind: "manuscript", name: "Autrice", email: "a@example.org", country: "Congo", title: "Un titre", genre: "Roman", language: "Français", summary: "Résumé.", consent: true, file: { name: "roman.pdf", size: 1000, type: "application/pdf" }, ...o });
const PDF = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF");
const EXE = Buffer.from("MZ\x90\x00\x03\x00\x00\x00 This program cannot be run in DOS mode");
const ipKeyOf = (ip) => S.ipKey(new Request("https://x", { headers: { "x-nf-client-connection-ip": ip } }));
const eventsOf = (ip) => tables.security_events.filter((e) => e.ip_key === ipKeyOf(ip)).map((e) => e.kind);

// ------------------------------------------------------------------ phase 1
console.log("A01 · request validation (gateway)");
ok((await call({ method: "GET" })).status === 405, "GET → 405");
ok((await call({ headers: { "content-type": "text/plain" }, body: contact() })).status === 415, "wrong content type → 415");
ok((await call({ headers: { origin: "https://evil.example" }, body: contact() })).status === 403, "cross-site origin → 403 (CSRF from another site)");
ok((await call({ body: contact({ message: "x".repeat(40000) }) })).status === 413, "oversized body → 413");
ok((await call({ raw: "{\"kind\":\"contact\"," })).status === 400, "malformed JSON → 400");
ok((await call({ body: { kind: "admin-export" } })).status === 400, "unknown operation → 400 (function-level allow-list)");
const inv = await call({ ip: "198.51.100.2", body: contact({ email: "not-an-email", consent: "yes" }) });
ok(inv.status === 422 && inv.fields.email === "invalid" && inv.fields.consent === "required", "schema violations → 422 with field codes only");

console.log("A07/A11 · mass assignment, injection, object-level authorization");
const ms = await call({ ip: "198.51.100.3", body: manuscript({ status: "received", ip_hash: "forged", claim_hash: "x", file_path: "../../etc/passwd", name: "Robert'); DROP TABLE manuscript_submissions;--", file: { name: "../../../etc/passwd.pdf", size: 1000 } }) });
const row = tables.manuscript_submissions.find((r) => r.ref === ms.ref);
ok(ms.status === 200 && row.status === "pending_upload" && row.ip_hash !== "forged" && row.claim_hash !== "x", "client-supplied status / ip_hash / claim_hash ignored");
ok(/^\d{4}-\d{2}\/MS-\d{6}-[0-9A-F]{6}\.pdf$/.test(row.file_path) && !row.file_name.includes("/"), `storage path generated server-side (${row.file_path})`);
ok(row.name === "Robert'); DROP TABLE manuscript_submissions;--" && tables.manuscript_submissions.length >= 1, "SQL metacharacters stored as data (PostgREST parameterizes; no SQL is built)");
ok((await call({ ip: "198.51.100.3", body: { kind: "manuscript-done", ref: `${ms.ref}&status=eq.received`, claim: ms.claim } })).status === 400, "query-string injection in ref refused by the ref grammar");
const forged = await call({ ip: "198.51.100.3", body: { kind: "manuscript-done", ref: ms.ref, claim: "guess" } });
ok(forged.status === 404 && eventsOf("198.51.100.3").includes("claim_failed"), "another submission's ref without its claim → 404 + claim_failed (BOLA)");
ok(row.status === "pending_upload", "forged claim changed nothing");

console.log("A10 · malicious upload → quarantine");
const before = mails.length;
storage.set(`manuscripts/${row.file_path}`, EXE);
const q = await call({ ip: "198.51.100.3", body: { kind: "manuscript-done", ref: ms.ref, claim: ms.claim } });
ok(q.status === 422 && q.fields.file === "type", "executable renamed .pdf → 422");
ok(row.status === "quarantined" && row.claim_hash === null && storage.has(`manuscripts/quarantine/${row.file_path.replace(/^quarantine\//, "")}`) && !storage.has(`manuscripts/${row.file_path.replace(/^quarantine\//, "")}`), "file moved to quarantine/, row quarantined, claim burned");
const newMails = mails.slice(before);
ok(newMails.length === 1 && /fichier refusé/.test(newMails[0].subject) && !newMails[0].attachments, "house alerted once — the file is NOT attached");
ok(kicks.length === 0, "AI agents never see a quarantined file");
ok((await call({ ip: "198.51.100.3", body: { kind: "manuscript-done", ref: ms.ref, claim: ms.claim } })).status === 404, "the claim cannot be reused after quarantine");

console.log("A11 · race condition on manuscript-done (10 parallel)");
const m2 = await call({ ip: "198.51.100.4", body: manuscript({ file: { name: "fact‮txt.exe.pdf", size: PDF.length } }) });
const r2 = tables.manuscript_submissions.find((r) => r.ref === m2.ref);
storage.set(`manuscripts/${r2.file_path}`, PDF);
const m0 = mails.length, k0 = kicks.length;
const par = await Promise.all(Array.from({ length: 10 }, () => call({ ip: "198.51.100.4", body: { kind: "manuscript-done", ref: m2.ref, claim: m2.claim } })));
ok(par.every((x) => x.status === 200 && x.ok && x.state === "received"), `all 10 answered 200 — a retry after a lost response is not an error (${par.map((x) => x.status).join(",")})`);
ok(mails.length - m0 === 1 && kicks.length - k0 === 1 && tables.ai_jobs.length === 1, `exactly one e-mail, one agent start (mails ${mails.length - m0}, kicks ${kicks.length - k0})`);
const mm = mails.at(-1);
ok(!/[‪-‮]/.test(JSON.stringify(mm)) && mm.attachments[0].filename === `${m2.ref}.pdf`, "RLO spoofing removed; attachment named by the server");

console.log("A03 · rate limiting");
const rl = []; for (let i = 0; i < 7; i++) rl.push((await call({ ip: "198.51.100.5", body: contact({ email: `p${i}@example.org` }) })).status);
ok(rl.slice(0, 5).every((s) => s === 200) && rl[5] === 429, `contact: 5/h then 429 (${rl.join(",")})`);
ok(responses.at(-1).r.headers.get("content-type").startsWith("application/json") && JSON.parse(responses.at(-1).text).retry_after > 0, "429 carries retry_after");
ok((await call({ ip: "198.51.100.6", body: contact() })).status === 200, "another network is unaffected");

console.log("A02/A09/A14 · adaptive risk response");
const IP = "203.0.113.50";
for (let i = 0; i < 4; i++) await call({ ip: IP, headers: { "content-type": "text/plain" }, body: contact() });
const ch = await call({ ip: IP, body: contact() });
ok(ch.status === 428 && ch.challenge?.token && ch.challenge.bits === 10, "elevated risk → 428 proof-of-work challenge (no CAPTCHA vendor)");
const sol = S.solvePow(ch.challenge.token, ch.challenge.bits);
const passed = await call({ ip: IP, body: contact({ pow: { token: ch.challenge.token, solution: sol } }) });
ok(passed.status === 200 && passed.ok, "solved challenge → request served (legitimate user not locked out)");
ok((await call({ ip: IP, body: contact({ pow: { token: ch.challenge.token, solution: sol } }) })).status === 428, "replayed solution refused → new challenge");
ok((await call({ ip: "203.0.113.51", body: contact({ pow: { token: ch.challenge.token, solution: sol } }) })).status === 200, "token stolen to another network is useless there but does not hurt that network");
const IP3 = "203.0.113.60";
const seq = []; const a0 = mails.filter((x) => /critique/.test(x.subject)).length;
for (let i = 0; i < 14; i++) { await call({ ip: IP3, headers: { origin: "https://evil.example" }, body: contact() }); const r = await call({ ip: IP3, body: contact({ email: `s${i}@example.org` }) }); seq.push(r.status === 429 ? r.error : r.status); }
const rank = (s) => (s === "restricted" ? 2 : s === 428 ? 1 : 0);
ok(seq.every((s, i) => i === 0 || rank(s) >= rank(seq[i - 1])), `response only escalates, never oscillates (${seq.join(",")})`);
ok(seq[0] === 200 && seq.includes(428) && seq.at(-1) === "restricted", "allow → challenge → restrict, in that order");
const alerts = mails.filter((x) => /critique/.test(x.subject)).length - a0;
ok(alerts === 1, `critical tier notifies the house exactly once (${alerts})`);
ok((await call({ ip: IP3, body: { kind: "manuscript-done", ref: "MS-000000-000000", claim: "x" } })).status === 404, "non-sensitive route (finishing an upload) still served at critical risk");
ok(eventsOf(IP3).includes("risk_blocked") && eventsOf(IP).includes("challenge_failed") && eventsOf(IP).includes("challenge_issued") && eventsOf(IP).includes("challenge_passed"), "every decision is in the audit trail");

console.log("A08/A13 · confidentiality of responses and logs");
const allText = responses.map((x) => x.text).join("\n");
ok(Object.values(SECRETS).every((s) => !allText.includes(s)), "no secret in any response body");
ok(!JSON.stringify(tables.security_events).includes("198.51.100") && !JSON.stringify(tables.security_events).includes("203.0.113"), "no raw IP address in the audit trail");
ok(responses.every((x) => x.r.headers.get("x-content-type-options") === "nosniff" && x.r.headers.get("cache-control") === "no-store" && /^[0-9a-f-]{36}$/.test(x.r.headers.get("x-request-id"))), `all ${responses.length} responses carry security headers + request id`);
process.env.SUPABASE_SERVICE_KEY = "sb_secret_wrong";
const down = await call({ ip: "198.51.100.9", body: contact() });
ok(down.status === 502 && down.error === "upstream" && !("code" in down) && !/PGRST|JWT|secret/.test(responses.at(-1).text), "upstream failure → generic 502 with request id, no database detail");
process.env.SUPABASE_SERVICE_KEY = SECRETS.SUPABASE_SERVICE_KEY;

console.log("direct mail route (Supabase down)");
const mail0 = mails.length;
const bad = await call({ ip: "198.51.100.10", body: manuscript({ kind: "manuscript-mail", file: { name: "roman.docx", data: EXE.toString("base64") } }) });
ok(bad.status === 422 && bad.fields.file === "type" && mails.length === mail0, "executable as .docx on the mail route → 422, nothing e-mailed");
const good = await call({ ip: "198.51.100.10", body: manuscript({ kind: "manuscript-mail", file: { name: "roman.pdf", data: PDF.toString("base64") } }) });
ok(good.status === 200 && mails.length === mail0 + 1, "a clean PDF goes through");

// ------------------------------------------------------------------ phase 2
console.log("fail-safe when migration 0004 is missing (memory limiter + legacy count)");
migration4 = false;
const fl = []; for (let i = 0; i < 7; i++) fl.push((await call({ ip: "192.0.2.77", body: contact({ email: `q${i}@example.org` }) })).status);
ok(fl.slice(0, 5).every((s) => s === 200) && fl[5] === 429, `still limited without the database limiter (${fl.join(",")})`);
const IP2 = "192.0.2.78";
for (let i = 0; i < 4; i++) await call({ ip: IP2, headers: { "content-type": "text/plain" }, body: contact() });
ok((await call({ ip: IP2, body: contact() })).status === 428, "risk scoring still works from in-memory signals");
ok((await call({ ip: "192.0.2.79", body: contact() })).status === 200, "legitimate traffic still served (monitoring loss is not an outage)");

server.close();
console.log(failed ? `\n${failed} attack check(s) FAILED` : "\nall attack checks passed");
process.exit(failed ? 1 : 0);
