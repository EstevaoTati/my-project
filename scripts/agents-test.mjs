#!/usr/bin/env node
// End-to-end test of the two AI agents with the REAL functions and FAKE
// services (Supabase REST + Storage, Anthropic, Manus, Resend) on localhost.
// No key, no credit, no network.   node scripts/agents-test.mjs
//
// Flow under test: submit (manuscript) → signed upload → manuscript-done
// → ai_jobs row + kick → background worker (Manus task + Claude editing in
// chunks, forced to continue across passes) → scheduled poll (collects Manus
// files) → exactly one email to the house with the deliverables.
import http from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
const ok = (c, m) => { console.log((c ? "  ✓ " : "  ✗ ") + m); if (!c) failed++; };

// ------------------------------------------------------------------ fake world
const tables = { manuscript_submissions: [], submission_events: [], ai_jobs: [], contact_messages: [] };
const storage = new Map(); // "bucket/path" -> Buffer
const calls = { anthropic: [], manus: [], emails: [], received: [], authors: [], kicks: 0 };
let manusPolls = 0;
const keyViolations = [];

function filterRows(rows, qs) {
  return rows.filter((r) => [...qs].every(([k, v]) => {
    if (["select", "limit", "order"].includes(k)) return true;
    const [op, ...rest] = v.split("."); const val = rest.join(".");
    if (op === "eq") return String(r[k]) === val;
    if (op === "is" && val === "null") return r[k] == null;
    if (op === "gte") return String(r[k]) >= val;
    return true;
  }));
}
const readBody = (req) => new Promise((res) => { const b = []; req.on("data", (c) => b.push(c)); req.on("end", () => res(Buffer.concat(b))); });
const send = (res, code, obj, type = "application/json") => { res.writeHead(code, { "content-type": type }); res.end(typeof obj === "string" || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj)); };

let BASE; // set when listening
let handlers = {};
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"); const p = u.pathname; const body = await readBody(req);
  // Supabase's new secret keys are accepted in the apikey header ONLY.
  if (/^\/(rest|storage)\/v1\//.test(p) && !/\/(upload\/sign|public-signed)\//.test(p)) {
    if (req.headers.authorization) keyViolations.push(`${req.method} ${p}`);
    if (req.headers.apikey !== "sb_secret_testkey") return send(res, 401, { code: "PGRST301", message: "bad key" });
  }
  // ---- Supabase REST
  let m = /^\/rest\/v1\/(\w+)$/.exec(p);
  if (m) {
    const t = tables[m[1]];
    if (req.method === "GET") return send(res, 200, filterRows(t, u.searchParams));
    const NEW_COLS = ["comm_lang", "ms_status", "readership", "services", "authorized"];
    if (req.method === "POST" && m[1] === "manuscript_submissions" && global.NO_0003 && NEW_COLS.some((c) => c in JSON.parse(body))) return send(res, 400, { code: "PGRST204", message: "Could not find the column" });
    if (req.method === "POST") { const row = { id: randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), edit_status: m[1] === "ai_jobs" ? "pending" : undefined, design_status: m[1] === "ai_jobs" ? "pending" : undefined, edit_done: 0, design_nudges: 0, ...JSON.parse(body) }; t.push(row); return send(res, 201, [row]); }
    if (req.method === "PATCH") { const rows = filterRows(t, u.searchParams); const patch = JSON.parse(body); rows.forEach((r) => Object.assign(r, patch, { updated_at: new Date().toISOString() })); return send(res, 200, rows); }
  }
  // ---- Supabase Storage
  if ((m = /^\/storage\/v1\/object\/upload\/sign\/([^/]+)\/(.+)$/.exec(p))) {
    if (req.method === "POST") return send(res, 200, { url: `/object/upload/sign/${m[1]}/${m[2]}?token=t` });
    if (req.method === "PUT") { storage.set(`${m[1]}/${m[2]}`, body); return send(res, 200, { Key: m[2] }); }
  }
  if ((m = /^\/storage\/v1\/object\/list\/([^/]+)$/.exec(p))) { const { prefix } = JSON.parse(body); return send(res, 200, [...storage.keys()].filter((k) => k.startsWith(`${m[1]}/${prefix}`)).map((k) => ({ name: k.split("/").pop() }))); }
  if ((m = /^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/.exec(p))) return send(res, 200, { signedURL: `/object/public-signed/${m[1]}/${m[2]}?token=s` });
  if ((m = /^\/storage\/v1\/object\/public-signed\/(.+)$/.exec(p))) { const b = storage.get(m[1]); return b ? send(res, 200, b, "application/octet-stream") : send(res, 404, {}); }
  if ((m = /^\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(p))) {
    const key = `${m[1]}/${m[2]}`;
    if (req.method === "POST") { storage.set(key, body); return send(res, 200, { Key: key }); }
    const b = storage.get(key); return b ? send(res, 200, b, "application/octet-stream") : send(res, 404, { error: "not found" });
  }
  // ---- Anthropic Messages API
  if (p === "/v1/messages") {
    const j = JSON.parse(body); calls.anthropic.push({ headers: req.headers, body: j });
    const text = j.messages[0].content;
    let out;
    if (j.output_config?.format) {
      const chunk = /<extrait>\n([\s\S]*)\n<\/extrait>/.exec(text)[1];
      out = JSON.stringify({ edited_text: chunk.replace(/ erreurr /g, " erreur "), changes: [{ kind: "orthographe", before: "erreurr", after: "erreur", reason: "coquille" }], notes: "Ton constant, quelques coquilles." });
    } else out = "## Synthèse\nUn manuscrit prometteur.\n\n## Recommandations\nRelire le chapitre 2.";
    return send(res, 200, { id: "msg_" + calls.anthropic.length, type: "message", role: "assistant", model: j.model, content: [{ type: "text", text: out }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } });
  }
  // ---- Manus API v2
  if (p.startsWith("/v2/")) {
    calls.manus.push({ path: p, key: req.headers["x-manus-api-key"], body: body.length ? JSON.parse(body) : null });
    if (p === "/v2/task.create") return send(res, 200, { ok: true, request_id: "r", task_id: "TASK0000000000000000001", task_url: "https://manus.im/app/TASK1" });
    if (p === "/v2/task.detail") { manusPolls++; return send(res, 200, { ok: true, task: { id: "TASK1", status: manusPolls < 2 ? "running" : "stopped", has_running_background_jobs: false } }); }
    if (p === "/v2/task.listMessages") return send(res, 200, { ok: true, messages: [
      { id: "e2", type: "assistant_message", assistant_message: { content: "Voici la couverture.", attachments: [{ filename: "couverture-face.png", url: `${BASE}/files/cover.png` }, { filename: "4e-de-couverture.txt", url: `${BASE}/files/back.txt` }] } },
    ], has_more: false });
  }
  if (p === "/files/cover.png") return send(res, 200, Buffer.from("\x89PNG fake cover"), "image/png");
  if (p === "/files/back.txt") return send(res, 200, "Texte de 4e de couverture.", "text/plain");
  // ---- Resend
  if (p === "/emails") { const e = JSON.parse(body); (/Agents IA/.test(e.subject) ? calls.emails : e.to?.[0] === "leselitespublishinghouse@gmail.com" ? calls.received : calls.authors).push({ auth: req.headers.authorization, body: e }); return send(res, 200, { id: "email_1" }); }
  // ---- our own functions (kick → background worker, async like Netlify)
  if (p === "/.netlify/functions/ai-agents-background") {
    calls.kicks++;
    res.writeHead(202); res.end();
    const r = new Request(BASE + p, { method: "POST", headers: req.headers, body });
    handlers.background(r).catch((e) => { console.error("background crashed", e); failed++; });
    return;
  }
  send(res, 404, { error: "no route " + p });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
BASE = `http://127.0.0.1:${server.address().port}`;

Object.assign(process.env, {
  SUPABASE_URL: BASE, SUPABASE_SERVICE_KEY: "sb_secret_testkey", ANTHROPIC_API_KEY: "test-key", ANTHROPIC_BASE_URL: BASE,
  MANUS_API_KEY: "manus-test", MANUS_API_BASE: BASE, RESEND_API_KEY: "re_test", RESEND_API_BASE: BASE,
  AGENTS_SECRET: "x".repeat(40), URL: BASE, AGENTS_CHUNK_WORDS: "1200", AGENTS_CONCURRENCY: "2",
  AGENTS_BUDGET_MS: "1", // force the worker to hand over after its first chunks: tests continuation
  AGENTS_NOTIFY_TO: "leselitespublishinghouse@gmail.com", NOTIFY_FROM: "LES ÉLITES <onboarding@resend.dev>", IP_SALT: "s",
});
// Make (make.com) webhook: intercept the real hostname, record the payload.
const makeCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => String(url).startsWith("https://hook.eu2.make.com/")
  ? (makeCalls.push({ headers: opts.headers, body: JSON.parse(opts.body) }), Promise.resolve(new Response("Accepted")))
  : realFetch(url, opts);
process.env.MAKE_WEBHOOK_URL = "https://hook.eu2.make.com/abc123";
process.env.MAKE_WEBHOOK_SECRET = "make-secret-test";
const fn = (f) => import(join(ROOT, "netlify/functions", f)).then((m) => m.default);
const submit = await fn("submit.mjs");
handlers.background = await fn("ai-agents-background.mjs");
const poll = await fn("ai-agents-poll.mjs");
const until = async (cond, ms = 30000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 50)); } return true; };

// ------------------------------------------------------------------ a real .docx manuscript (~4 000 words)
const { Document, Packer, Paragraph } = await import("docx");
const paras = Array.from({ length: 40 }, (_, i) => `Chapitre ${i + 1}. ` + "La foi éclaire l'intelligence et une erreurr se glisse parfois dans le texte ".repeat(8).trim());
const docx = Buffer.from(await Packer.toBuffer(new Document({ sections: [{ children: paras.map((t) => new Paragraph(t)) }] })));

const post = (body) => submit(new Request(BASE + "/api/submit", { method: "POST", headers: { "content-type": "application/json", host: new URL(BASE).host, "x-nf-client-connection-ip": "1.2.3.4" }, body: JSON.stringify(body) })).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const form = { kind: "manuscript", name: "Auteur Test", email: "auteur@example.com", country: "France", title: "Le Livre Témoin", genre: "Foi & Inspiration", language: "Français", summary: "Un essai sur la foi et l'intelligence.", length: "4000 mots", consent: true, authorized: true, comm_lang: "fr", ms_status: "ready", readership: ["Théologiens et pasteurs", "Étudiants et jeunes leaders"], services: ["correction", "couverture", "hack"], file: { name: "livre.docx", size: docx.length, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } };

console.log("submission → agents start");
const r1 = await post(form);
ok(r1.ok && /^MS-/.test(r1.ref) && r1.upload?.url, `manuscript registered (${r1.ref}) with a signed upload URL`);
const up = await fetch(r1.upload.url, { method: "PUT", headers: { "content-type": r1.upload.type }, body: docx });
ok(up.ok, "file uploaded straight to (fake) private storage");
const r2 = await post({ kind: "manuscript-done", ref: r1.ref, claim: r1.claim });
ok(r2.ok && r2.agents === "started", `manuscript-done → agents ${r2.agents}`);
ok(tables.manuscript_submissions[0].ai_consent === true, "agents run by default (form has no AI box)");

console.log("6-step form answers");
const row0 = tables.manuscript_submissions[0];
ok(row0.authorized === true && row0.ms_status === "ready" && row0.comm_lang === "fr", "authorisation, manuscript status and language stored");
ok(JSON.stringify(row0.services) === JSON.stringify(["correction", "couverture"]), "only known services are stored (an unknown id is dropped)");
ok(row0.readership === "Théologiens et pasteurs; Étudiants et jeunes leaders", "intended readership stored");
const rNoAuth = await post({ ...form, email: "noauth@example.com", authorized: false });
ok(rNoAuth.status === 422 && rNoAuth.fields?.authorized === "required", "submission refused without the authorisation box");

console.log("submission e-mail to the house");
const rec = calls.received[0]?.body || {};
ok(calls.received.length === 1 && rec.to?.[0] === "leselitespublishinghouse@gmail.com", "manuscript e-mailed to leselitespublishinghouse@gmail.com at once");
ok(rec.reply_to === "auteur@example.com", "Reply goes to the author");
ok(rec.attachments?.[0]?.filename === "livre.docx" && Buffer.from(rec.attachments[0].content, "base64").equals(docx), "the manuscript file itself is attached");
ok(/Le Livre Témoin/.test(rec.subject) && /lien privé, 7 jours/.test(rec.text) && /Agents IA : lancés/.test(rec.text), "subject names the book; private link; agents status");
ok(/Services souhaités : correction, couverture/.test(rec.text) && /État du manuscrit : ready/.test(rec.text), "the house e-mail lists the author's answers");
const au = calls.authors[0]?.body || {};
ok(calls.authors.length === 1 && au.to?.[0] === "auteur@example.com" && /a bien été reçu/.test(au.subject) && au.text.includes(r1.ref) && /5 jours ouvrables/.test(au.text), "confirmation e-mail to the author, with the reference");
ok(r2.author_mailed === true, "the page is told the confirmation e-mail went out");

console.log("Make hand-off (optional)");
const mk = makeCalls[0]?.body || {};
ok(makeCalls.length === 1 && makeCalls[0].headers["x-les-elites-secret"] === "make-secret-test", "Make webhook called once, with the shared secret");
ok(mk.ref === r1.ref && mk.title === "Le Livre Témoin" && mk.email === "auteur@example.com" && mk.file_name === "livre.docx", "payload carries ref, book, author, file name");
const viaLink = await realFetch(mk.file_url.startsWith("http") ? mk.file_url : BASE + "/storage/v1" + mk.file_url);
ok(viaLink.ok && Buffer.from(await viaLink.arrayBuffer()).equals(docx), "file_url downloads the manuscript (signed, private)");

console.log("design agent (Manus)");
ok(await until(() => calls.manus.some((c) => c.path === "/v2/task.create")), "Manus task created");
const create = calls.manus.find((c) => c.path === "/v2/task.create");
ok(create.key === "manus-test", "x-manus-api-key header sent");
const content = create.body.message.content;
ok(content[0].type === "text" && content[0].text.includes("Le Livre Témoin") && content[0].text.includes("Auteur Test"), "brief carries exact title and author");
ok(content.some((c) => c.type === "file" && /public-signed\/manuscripts\//.test(c.file_url)), "manuscript attached via a signed URL (never public)");
ok(content.some((c) => c.type === "file" && /logo-full\.png$/.test(c.file_url)), "house logo attached");

console.log("editing agent (Claude)");
ok(await until(() => tables.ai_jobs[0]?.edit_status === "done", 60000), `edit finished across ${calls.kicks} worker run(s)`);
ok(calls.kicks >= 2, "worker handed over to a fresh run when its time budget ran out");
const job = tables.ai_jobs[0];
ok(job.edit_outputs.stats.chunks >= 3 && job.edit_outputs.stats.changes === job.edit_outputs.stats.chunks, `${job.edit_outputs.stats.chunks} chunks edited, ${job.edit_outputs.stats.changes} changes listed`);
const a0 = calls.anthropic[0];
ok(a0.body.model === "claude-opus-5-5" && a0.body.output_config?.effort === "medium" && a0.body.output_config?.format, "Claude request: claude-opus-5-5, effort medium, structured output");
ok((a0.headers["anthropic-beta"] || "").includes("server-side-fallback-2026-07-01") && a0.body.fallbacks === "default", "refusal fallbacks enabled");
const editedDocx = storage.get(`ai-deliverables/${job.edit_outputs.docx}`);
const mammoth = (await import("mammoth")).default;
const editedText = (await mammoth.extractRawText({ buffer: editedDocx })).value;
ok(editedText.includes("Chapitre 40") && !editedText.includes("erreurr") && editedText.includes("une erreur se glisse"), "edited .docx holds the whole text, corrected");
ok(storage.has(`ai-deliverables/${job.edit_outputs.report}`), "editorial report .docx stored");
ok(calls.emails.length === 0, "no email yet: the cover is still in progress");

console.log("scheduled poll → delivery");
await poll(); // Manus still running on the first detail call
ok(tables.ai_jobs[0].design_status === "running" && calls.emails.length === 0, "poll 1: design still running, nothing sent");
await poll(); // now stopped → files collected → email
ok(tables.ai_jobs[0].design_status === "done" && tables.ai_jobs[0].design_outputs.length === 2, "poll 2: cover files copied to private storage");
ok(calls.emails.length === 1, "exactly one email sent");
const mail = calls.emails[0]?.body || {};
ok(mail.to?.[0] === "leselitespublishinghouse@gmail.com" && calls.emails[0].auth === "Bearer re_test", "sent to the house address with the Resend key");
const names = (mail.attachments || []).map((a) => a.filename).sort();
ok(["4e-de-couverture.txt", "couverture-face.png", "manuscrit-corrige.docx", "rapport-editorial.docx"].every((n) => names.includes(n)), `attachments: ${names.join(", ")}`);
ok(/Le Livre Témoin/.test(mail.subject) && /Ouvrir la tâche dans Manus/.test(mail.html) && /relire par l'équipe éditoriale/.test(mail.html), "email names the book, links the Manus task, flags human review");
await poll();
ok(calls.emails.length === 1, "a later poll does not send it twice");

console.log("safety net when Supabase refuses");
process.env.SUPABASE_SERVICE_KEY = "sb_secret_wrong";
const rx = await post({ ...form, email: "x@example.com" });
ok(rx.status === 502 && rx.upstream === 401 && rx.code === "PGRST301", `the error names the cause (upstream ${rx.upstream}, ${rx.code})`);
const nMail = calls.received.length;
const small = docx.toString("base64");
const rm = await post({ ...form, kind: "manuscript-mail", email: "direct@example.com", file: { name: "livre.docx", type: "x", size: docx.length, data: small } });
const dm = calls.received[nMail]?.body || {};
ok(rm.ok && /^MS-/.test(rm.ref) && rm.via === "mail", `direct route answers ok (${rm.ref})`);
ok(dm.to?.[0] === "leselitespublishinghouse@gmail.com" && dm.reply_to === "direct@example.com" && Buffer.from(dm.attachments?.[0]?.content || "", "base64").equals(docx), "manuscript e-mailed to the house with the file, even with Supabase down");
const big = Buffer.alloc(4.2 * 1024 * 1024, 65).toString("base64");
const rb = await post({ ...form, kind: "manuscript-mail", file: { name: "big.pdf", type: "application/pdf", size: 1, data: big } });
ok(rb.status === 422 && rb.fields?.file === "size", "files over 4 MB are refused on the direct route (mail app fallback instead)");
process.env.SUPABASE_SERVICE_KEY = "sb_secret_testkey";

console.log("Supabase URL pasted with /rest/v1");
const goodUrl = process.env.SUPABASE_URL;
process.env.SUPABASE_URL = goodUrl + "/rest/v1/";
const rp = await post({ ...form, email: "path@example.com" });
ok(rp.ok && rp.upload?.url?.startsWith(goodUrl + "/storage/v1/"), "a pasted /rest/v1 is ignored: requests still reach the project");
process.env.SUPABASE_URL = goodUrl;

console.log("database without migration 0003");
global.NO_0003 = true;
const rOld = await post({ ...form, email: "old@example.com" });
const oldRow = tables.manuscript_submissions.find((r) => r.email === "old@example.com");
ok(rOld.ok && oldRow && !("services" in oldRow) && /Services souhaités : correction, couverture/.test(oldRow.message || "") && /Autorisé à soumettre : oui/.test(oldRow.message || ""), "answers folded into the message, nothing lost");
global.NO_0003 = false;

console.log("explicit opt-out → no AI");
const before = { a: calls.anthropic.length, m: calls.manus.length };
const r3 = await post({ ...form, email: "autre@example.com", ai_consent: false });
await fetch(r3.upload.url, { method: "PUT", body: docx });
const r4 = await post({ kind: "manuscript-done", ref: r3.ref, claim: r3.claim });
await new Promise((r) => setTimeout(r, 300));
ok(/non demandés/.test(calls.received.at(-1)?.body.text || ""), "without consent the manuscript is still e-mailed to the house");
ok(r4.agents === "not_requested" && calls.anthropic.length === before.a && calls.manus.length === before.m && tables.ai_jobs.length === 1, "manuscript received, no data sent to any AI service");

ok(keyViolations.length === 0, "Supabase secret key sent in apikey only, never as Bearer" + (keyViolations.length ? ` (${keyViolations.slice(0, 3).join(", ")})` : ""));
server.close();
console.log(failed ? `\n${failed} check(s) FAILED` : "\nall agent checks passed");
process.exit(failed ? 1 : 0);
