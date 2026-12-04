// LES ÉLITES — contact messages and manuscript submissions.
//
// POST /api/submit  (application/json)
//   { kind: "contact", name, email, phone?, country?, type?, subject?, message, consent, website }
//   { kind: "manuscript", name, email, phone?, country, title, genre, language,
//     summary, length?, message?, consent, website, file: { name, size, type } }
//   { kind: "manuscript-done", ref, claim }
//   { kind: "manuscript-mail", …manuscript fields, file: { name, size, type, data(base64) } }
//   any kind may carry pow: { token, solution } after a 428 challenge.
//
// Why manuscripts take two calls: a synchronous Netlify function accepts a
// ~6 MB body, a manuscript can be 20 MB. So this function never receives the
// file. It validates the form, stores the row, and returns a single-use signed
// upload URL for ONE private object path; the browser PUTs the file straight
// to Supabase Storage; the second call proves possession of a claim secret,
// then the file is downloaded and INSPECTED (real type, no macros/scripts,
// no zip bomb) before the submission becomes REÇU. A file that fails is moved
// to quarantine/ and never reaches the house mailbox or the AI agents.
//
// Every request runs the security pipeline of _security.mjs (docs/security.md):
// request id → content type → origin → bounded body → global rate limit →
// risk assessment (challenge / restriction) → route rate limit → validation →
// operation → audit events → sanitized response.
import { randomBytes } from "node:crypto";
import * as S from "./_security.mjs";
import { kick as kickAgents, signedUrl } from "./_agents.mjs";

const MAX_BODY = 32 * 1024;
// Direct e-mail route (no Supabase): the file travels in the request, so it is
// limited by Netlify's 6 MB request cap — 4 MB of file once base64-encoded.
const MAX_MAIL_FILE = 4 * 1024 * 1024;
const MAX_MAIL_BODY = 5_900_000;
const MAX_FILE = 20 * 1024 * 1024;
const BUCKET = "manuscripts";
const { FILE_TYPES } = S;

// Per-route token buckets: [capacity, window seconds]. `sensitive` routes are
// the ones a high risk score restricts and an elevated one challenges.
export const ROUTES = {
  contact: { limit: [5, 3600], sensitive: true },
  manuscript: { limit: [5, 3600], sensitive: true },
  "manuscript-mail": { limit: [3, 3600], sensitive: true },
  "manuscript-done": { limit: [30, 3600], sensitive: false },
};
const GLOBAL_LIMIT = [60, 600]; // every kind together, per network key

const env = S.env;
// Supabase keys: the new secret key (sb_secret_…) goes in the apikey header
// ONLY — sent as a Bearer token it is rejected ("Invalid JWT"). The legacy
// service_role key is a JWT and also needs Authorization (works to end-2026).
const bearer = (key) => (/^eyJ/.test(key) ? { authorization: `Bearer ${key}` } : {});
const configured = () => Boolean(env("SUPABASE_URL") && env("SUPABASE_SERVICE_KEY"));
// Keep only the project origin: the dashboard's "Data API" page shows the URL
// with /rest/v1 on the end, and a pasted path would double every request
// (PostgREST answers 404 PGRST125). https://x.supabase.co/rest/v1/ → https://x.supabase.co
const sb = () => { const u = env("SUPABASE_URL").trim(); try { return new URL(u).origin; } catch { return u.replace(/\/+$/, ""); } };

async function supa(path, { method = "GET", body, prefer, raw, headers = {}, timeout = 8000 } = {}) {
  const key = env("SUPABASE_SERVICE_KEY");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(sb() + path, {
      method,
      headers: { apikey: key, ...bearer(key), "content-type": "application/json", ...(prefer ? { prefer } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
    });
    if (raw) return res;
    const text = await res.text();
    if (!res.ok) {
      // Status and PostgREST code only — never the response body, which can echo values.
      let code = "";
      try { code = String(JSON.parse(text).code || JSON.parse(text).error || "").replace(/[^\w.-]/g, "").slice(0, 40); } catch {}
      console.error("supabase", method, path.split("?")[0].replace(/\/[^/]*\.(pdf|docx?|odt|rtf)$/, "/…"), res.status, code);
      const err = new Error("supabase " + res.status);
      err.upstream = res.status; err.code = code;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}
const rpc = (fn, args) => supa(`/rest/v1/rpc/${fn}`, { method: "POST", body: args, timeout: 3000 });
// Shared, atomic limiter (Postgres) with a per-instance memory fallback.
const limiter = S.makeLimiter((fn, args) => (configured() ? rpc(fn, args) : Promise.reject(new Error("no db"))));
const getLimiter = () => limiter;
// Until migration 0004 runs, the limiter falls back to memory; the original
// per-table row count (global across instances) stays as a second guard.
async function legacyLimited(table, ip, max) {
  const since = new Date(Date.now() - 3600e3).toISOString();
  const rows = await supa(`/rest/v1/${table}?select=id&ip_hash=eq.${ip}&created_at=gte.${encodeURIComponent(since)}&limit=${max + 1}`);
  return rows.length >= max;
}
const insertEvents = (rows) => supa("/rest/v1/security_events", { method: "POST", body: rows, prefer: "return=minimal", timeout: 1500 });

// ---------- risk signals
// Trailing-hour signals for this network key: from security_events when the
// database is reachable, from this instance's memory otherwise. Monitoring
// unavailable ⇒ score from what this instance saw (rate limits still apply).
const recent = new Map();
function remember(ctx) {
  const now = Date.now(), list = (recent.get(ctx.ip) || []).filter((e) => now - e.t < 3600e3);
  for (const e of ctx.events) list.push({ t: now, kind: e.kind });
  if (recent.size > 10000) recent.clear();
  recent.set(ctx.ip, list.slice(-300));
}
async function signals(ctx) {
  const counts = {};
  const add = (k) => (counts[k] = (counts[k] || 0) + 1);
  let fromDb = false;
  if (configured()) {
    try {
      const since = new Date(Date.now() - 3600e3).toISOString();
      const rows = await supa(`/rest/v1/security_events?select=kind&ip_key=eq.${ctx.ip}&at=gte.${encodeURIComponent(since)}&limit=300`, { timeout: 1500 });
      rows.forEach((r) => add(r.kind)); fromDb = true;
    } catch { /* table missing (0004 not run) or DB down: fall through to memory */ }
  }
  if (!fromDb) (recent.get(ctx.ip) || []).filter((e) => Date.now() - e.t < 3600e3).forEach((e) => add(e.kind));
  return counts;
}

// ---------- validation schemas (parameter allow-lists)
const T = (max, required = false, multiline = false) => ({ type: "text", max, required, multiline });
const COMMON = { kind: { type: "ignore" }, website: { type: "ignore" }, pow: { type: "ignore" }, consent: { type: "true" } };
const CONTACT = { ...COMMON, name: T(120, true), email: { type: "email", required: true }, phone: T(40), country: T(80), subject: T(200), message: T(4000, true, true), type: { type: "enum", values: ["manuscript", "services", "partnership", "order", "other"], default: "other" } };
const MANUSCRIPT = { ...COMMON, name: T(120, true), email: { type: "email", required: true }, phone: T(40), country: T(80, true), title: T(200, true), genre: T(80, true), language: T(60, true), summary: T(3000, true, true), length: T(60), message: T(3000, false, true), ai_consent: { type: "bool", default: true }, file: { type: "ignore" } };

function fileMeta(f, errors) {
  f = f && typeof f === "object" ? f : {};
  const ext = String(f.name || "").toLowerCase().split(".").pop();
  if (typeof f.name !== "string" || !FILE_TYPES[ext]) errors.file = "type";
  return { ext, name: S.safeDisplayName(f.name, 200) };
}

function makeRef(prefix) {
  const d = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  return `${prefix}-${d}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

// The house mailbox (founder decision 2026-11-28). NOTIFY_TO overrides it.
const HOUSE_MAIL = "leselitespublishinghouse@gmail.com";
async function notify(subject, text, extra = {}) {
  // E-mail to the house via Resend. Without a key the row is still stored and
  // visible in Supabase; nothing is lost.
  if (!env("RESEND_API_KEY")) return false;
  try {
    const r = await fetch(env("RESEND_API_BASE", "https://api.resend.com") + "/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env("RESEND_API_KEY")}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: env("NOTIFY_FROM", "LES ÉLITES <onboarding@resend.dev>"),
        to: env("NOTIFY_TO", HOUSE_MAIL).split(",").map((s) => s.trim()).filter(Boolean),
        subject: String(subject).replace(/[\r\n]+/g, " ").slice(0, 200), text, ...extra,
      }),
    });
    if (!r.ok) console.error("notify", r.status);
    return r.ok;
  } catch (e) { console.error("notify failed", e.message); return false; }
}
const WARN_FR = { legacy_format: "format ancien (.doc/.rtf) : ouvrir en mode protégé", embedded_objects: "objets incorporés présents : ouvrir en mode protégé", pdf_object_streams_not_inspected: "PDF compressé : inspection partielle" };

// Manuscript e-mail: the file itself when it fits (≤ 15 MB), always a 7-day
// private download link, and Reply goes straight to the author. The
// attachment is named by our reference, never by the visitor's file name.
async function notifyManuscript(row, ref, agents, buf, warnings = []) {
  const ext = row.file_path.split(".").pop();
  const display = S.safeDisplayName(row.file_name || "");
  let link = "", attachments;
  try { link = await signedUrl(BUCKET, row.file_path, 7 * 24 * 3600); } catch (e) { console.error("sign", e.message); }
  if (buf && buf.length <= 15 * 1024 * 1024) attachments = [{ filename: `${ref}.${ext}`, content: buf.toString("base64") }];
  const ai = { started: "lancés — leur travail arrivera dans un second e-mail", not_requested: "non demandés par l'auteur", disabled: "désactivés", deferred: "reportés (plafond quotidien atteint)", error: "erreur au lancement — voir les journaux Netlify" }[agents] || agents;
  const text = [
    `Nouveau manuscrit reçu — réf. ${ref}`, "",
    `Titre : ${row.title}`, `Auteur : ${row.name} <${row.email}>`, `Pays : ${row.country || "—"}`,
    `Genre : ${row.genre || "—"} · Langue : ${row.language || "—"} · Longueur : ${row.length || "—"}`, "",
    row.summary ? `Résumé :\n${row.summary}\n` : "",
    `Fichier : ${display}${attachments ? ` (en pièce jointe : ${ref}.${ext})` : ""}`,
    `Inspection de sécurité : type vérifié, sans macro ni script${warnings.length ? " — " + warnings.map((w) => WARN_FR[w] || w).join(" ; ") : ""}.`,
    link ? `Télécharger (lien privé, 7 jours) : ${link}` : "",
    "", `Agents IA : ${ai}`, "", "Répondre à cet e-mail écrit directement à l'auteur.",
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  return notify(`[Les Élites] Manuscrit ${ref} — ${row.title}`, text, { reply_to: row.email, ...(attachments ? { attachments } : {}) });
}

// ---------- handlers
async function contact(ctx, body) {
  const { out, errors, unexpected } = S.validate(body, CONTACT);
  if (unexpected) S.event(ctx, "unexpected_fields", 0, { n: unexpected });
  if (Object.keys(errors).length) { S.event(ctx, "validation_failed", 1, { fields: Object.keys(errors) }); return S.respond(ctx, 422, { error: "invalid", fields: errors }); }
  const ref = makeRef("MSG");
  const { type, ...fields } = out;
  await supa("/rest/v1/contact_messages", { method: "POST", prefer: "return=minimal", body: { ref, ...fields, request_type: type, ip_hash: ctx.ip } });
  S.event(ctx, "contact_stored", 0);
  await notify(`[Les Élites] ${type} ${ref} — ${fields.subject || fields.name}`, `${fields.name} <${fields.email}> (${fields.country || "—"})\n\n${fields.message}`, { reply_to: fields.email });
  return S.respond(ctx, 200, { ok: true, ref });
}

async function manuscript(ctx, body) {
  const { out, errors, unexpected } = S.validate(body, MANUSCRIPT);
  if (unexpected) S.event(ctx, "unexpected_fields", 0, { n: unexpected });
  const f = body.file && typeof body.file === "object" ? body.file : {};
  const meta = fileMeta(f, errors);
  if (!errors.file && (!Number.isInteger(f.size) || f.size <= 0 || f.size > MAX_FILE)) errors.file = "size";
  if (Object.keys(errors).length) { S.event(ctx, "validation_failed", 1, { fields: Object.keys(errors) }); return S.respond(ctx, 422, { error: "invalid", fields: errors }); }

  const ref = makeRef("MS");
  const claim = randomBytes(24).toString("base64url");
  // Path is ours, never the visitor's filename: no traversal, no collisions.
  const path = `${new Date().toISOString().slice(0, 7)}/${ref}.${meta.ext}`;
  const sign = await supa(`/storage/v1/object/upload/sign/${BUCKET}/${path}`, { method: "POST", body: {} });
  if (!sign || !sign.url) throw new Error("no signed url");
  const { ai_consent, ...fields } = out;
  await supa("/rest/v1/manuscript_submissions", {
    method: "POST", prefer: "return=minimal",
    body: {
      ref, status: "pending_upload", ...fields, file_path: path, file_name: meta.name,
      file_size: f.size, file_type: FILE_TYPES[meta.ext], claim_hash: S.sha256Hex(claim), ip_hash: ctx.ip,
      // AI processing is on by default and disclosed in the privacy notice
      // (founder decision 2026-11-28); an explicit false is still respected.
      ai_consent: ai_consent !== false,
    },
  });
  S.event(ctx, "manuscript_registered", 0);
  return S.respond(ctx, 200, { ok: true, ref, claim, upload: { url: sb() + "/storage/v1" + sign.url, type: FILE_TYPES[meta.ext] } });
}

// Safety net: when the private-storage route fails (Supabase down or
// misconfigured), the browser sends the manuscript here and it is e-mailed
// straight to the house. Same validation and the same file inspection; no AI
// agents (they need the stored file) — the e-mail says so.
async function manuscriptMail(ctx, body) {
  if (!env("RESEND_API_KEY")) return S.respond(ctx, 501, { error: "not_configured" });
  const { out, errors, unexpected } = S.validate(body, MANUSCRIPT);
  if (unexpected) S.event(ctx, "unexpected_fields", 0, { n: unexpected });
  const f = body.file && typeof body.file === "object" ? body.file : {};
  const meta = fileMeta(f, errors);
  const data = typeof f.data === "string" ? f.data : "";
  let buf = null;
  if (!errors.file) {
    if (!data) errors.file = "type";
    else if (data.length > Math.ceil(MAX_MAIL_FILE / 3) * 4 + 4) errors.file = "size";
    else if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) errors.file = "type";
    else buf = Buffer.from(data, "base64");
  }
  if (buf) {
    const check = S.inspectFile(buf, meta.ext, { max: MAX_MAIL_FILE });
    if (!check.ok) { errors.file = check.reason === "size" ? "size" : "type"; S.event(ctx, "file_rejected", 4, { reason: check.reason, ext: meta.ext, via: "mail" }); }
    else meta.warnings = check.warnings;
  }
  if (Object.keys(errors).length) { if (!errors.file || Object.keys(errors).length > 1) S.event(ctx, "validation_failed", 1, { fields: Object.keys(errors) }); return S.respond(ctx, 422, { error: "invalid", fields: errors }); }

  const ref = makeRef("MS");
  const text = [
    `Nouveau manuscrit reçu — réf. ${ref} (envoi direct par e-mail)`, "",
    `Titre : ${out.title}`, `Auteur : ${out.name} <${out.email}>`, `Pays : ${out.country || "—"}`,
    out.phone ? `Téléphone : ${out.phone}` : "",
    `Genre : ${out.genre || "—"} · Langue : ${out.language || "—"} · Longueur : ${out.length || "—"}`, "",
    `Résumé :\n${out.summary}`, out.message ? `\nMessage :\n${out.message}` : "", "",
    `Fichier : ${meta.name} (en pièce jointe : ${ref}.${meta.ext})`,
    `Inspection de sécurité : type vérifié, sans macro ni script${meta.warnings.length ? " — " + meta.warnings.map((w) => WARN_FR[w] || w).join(" ; ") : ""}.`, "",
    "Note : le stockage privé (Supabase) n'a pas répondu ; ce manuscrit n'a donc pas été enregistré en base et les agents IA ne l'ont pas traité. Vérifiez la configuration Supabase.",
    "", "Répondre à cet e-mail écrit directement à l'auteur.",
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  const sent = await notify(`[Les Élites] Manuscrit ${ref} — ${out.title}`, text, { reply_to: out.email, attachments: [{ filename: `${ref}.${meta.ext}`, content: data }] });
  if (!sent) return S.respond(ctx, 502, { error: "mail_failed", rid: ctx.id.slice(0, 8) });
  S.event(ctx, "manuscript_mailed", 0);
  return S.respond(ctx, 200, { ok: true, ref, via: "mail" });
}

async function download(path) {
  const res = await supa(`/storage/v1/object/${BUCKET}/${path}`, { raw: true, timeout: 30000 });
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) { const e = new Error("download " + res.status); e.upstream = res.status; throw e; }
  const buf = Buffer.from(await res.arrayBuffer());
  return buf;
}

async function quarantine(ctx, row, reason) {
  // Move the object out of the normal path; mark the row. Both best-effort:
  // the submission is refused either way and the agents never see the file.
  try { await supa("/storage/v1/object/move", { method: "POST", body: { bucketId: BUCKET, sourceKey: row.file_path, destinationKey: `quarantine/${row.file_path}` } }); } catch (e) { console.error("quarantine move", e.message); }
  try {
    await supa(`/rest/v1/manuscript_submissions?id=eq.${row.id}&status=eq.pending_upload`, { method: "PATCH", prefer: "return=minimal", body: { status: "quarantined", claim_hash: null, file_path: `quarantine/${row.file_path}`, team_notes: `Refusé à l'inspection automatique : ${reason}` } });
  } catch (e) { console.error("quarantine mark", e.message); } // 0004 not run: the row stays pending_upload and is purged after 24 h
  const alert = await getLimiter().hit("alert:quarantine", 6, 3600);
  if (alert.allowed) await notify(`[Les Élites] Sécurité : fichier refusé (${row.ref})`, `Le fichier envoyé pour la soumission ${row.ref} a été refusé par l'inspection automatique (${reason}) et placé en quarantaine. Il n'a été ni transmis ni traité par les agents IA.\n\nAuteur déclaré : ${row.name} <${row.email}>\nRéférence de requête : ${ctx.id}\n\nSi l'auteur est légitime, demandez-lui un PDF ou un DOCX sans macro.`);
}

async function manuscriptDone(ctx, body) {
  const ref = typeof body.ref === "string" && /^MS-\d{6}-[0-9A-F]{6}$/.test(body.ref) ? body.ref : null;
  const claim = typeof body.claim === "string" && body.claim.length <= 64 ? body.claim : "";
  if (!ref || !claim) { S.event(ctx, "validation_failed", 1, { fields: ["ref|claim"] }); return S.respond(ctx, 400, { error: "invalid" }); }
  const rows = await supa(`/rest/v1/manuscript_submissions?ref=eq.${ref}&select=id,ref,status,claim_hash,file_path,file_name,file_size,name,email,title,genre,language,length,summary,country,ai_consent&limit=1`);
  const row = rows[0];
  if (!row || !S.safeEqual(S.sha256Hex(claim), row.claim_hash || "-")) { S.event(ctx, "claim_failed", 2); return S.respond(ctx, 404, { error: "not_found" }); }
  if (row.status !== "pending_upload") return S.respond(ctx, 200, { ok: true, ref, status: row.status });

  // The object must really be there (the signed URL may have been abandoned),
  // and must really be what it claims to be.
  const buf = await download(row.file_path);
  if (!buf) return S.respond(ctx, 409, { error: "file_missing" });
  const ext = row.file_path.split(".").pop();
  const check = S.inspectFile(buf, ext, { max: MAX_FILE });
  if (!check.ok) {
    S.event(ctx, "file_rejected", 4, { reason: check.reason, ext, ref });
    await quarantine(ctx, row, check.reason);
    return S.respond(ctx, 422, { error: "invalid", fields: { file: "type" } });
  }

  // Exactly-once: only the request whose conditional PATCH returns the row
  // continues; a concurrent duplicate gets the idempotent answer.
  // Exactly-once: only the request whose conditional PATCH flips the status
  // proceeds. The claim hash is kept (it is burned only on quarantine) so a
  // browser retry after a lost response still gets "received", not 404.
  const claimed = await supa(`/rest/v1/manuscript_submissions?id=eq.${row.id}&status=eq.pending_upload`, { method: "PATCH", prefer: "return=representation", body: { status: "received", received_at: new Date().toISOString() } });
  if (!Array.isArray(claimed) || !claimed.length) return S.respond(ctx, 200, { ok: true, ref, status: "received" });
  await supa("/rest/v1/submission_events", { method: "POST", prefer: "return=minimal", body: { submission_id: row.id, status: "received", actor: "system" } });
  S.event(ctx, "manuscript_received", 0, check.warnings.length ? { warnings: check.warnings } : undefined);
  const agents = await startAgents(row, ref);
  await notifyManuscript(row, ref, agents, buf, check.warnings);
  await notifyMake(row, ref);
  return S.respond(ctx, 200, { ok: true, ref, status: "received", agents });
}

// Optional: hand every received manuscript to a Make (make.com) scenario.
// Off unless MAKE_WEBHOOK_URL is set. The file travels as a 7-day signed URL,
// never publicly; MAKE_WEBHOOK_SECRET (if set) is sent so the scenario can
// reject anything that did not come from this site.
async function notifyMake(row, ref) {
  const hook = env("MAKE_WEBHOOK_URL");
  if (!/^https:\/\/hook\.[a-z0-9.-]+\.make\.com\//.test(hook)) return false;
  try {
    const file_url = await signedUrl(BUCKET, row.file_path, 7 * 24 * 3600);
    const r = await fetch(hook, {
      method: "POST",
      headers: { "content-type": "application/json", ...(env("MAKE_WEBHOOK_SECRET") ? { "x-les-elites-secret": env("MAKE_WEBHOOK_SECRET") } : {}) },
      body: JSON.stringify({
        ref, title: row.title, author: row.name, email: row.email, country: row.country || "",
        genre: row.genre || "", language: row.language || "", length: row.length || "", summary: row.summary || "",
        file_name: S.safeDisplayName(row.file_name), file_size: row.file_size || 0, file_url,
        ai_consent: !!row.ai_consent, received_at: new Date().toISOString(),
      }),
    });
    if (!r.ok) console.error("make webhook", r.status);
    return r.ok;
  } catch (e) { console.error("make webhook failed", e.message); return false; }
}

// Start the two AI agents for a consenting author. Never fails the
// submission itself: the manuscript is already safely received.
async function startAgents(row, ref) {
  if (!row.ai_consent) return "not_requested";
  if (env("AGENTS_ENABLED") === "false" || !env("AGENTS_SECRET")) return "disabled";
  try {
    // Cost guard: at most AGENTS_DAILY_MAX AI runs per 24 h — an atomic token
    // bucket when the database has it, the row count otherwise.
    const max = Number(env("AGENTS_DAILY_MAX", "10"));
    const gate = await getLimiter().hit("agents:daily", max, 86400);
    let over = !gate.allowed;
    if (gate.store === "memory") {
      const since = new Date(Date.now() - 24 * 3600e3).toISOString();
      const recentJobs = await supa(`/rest/v1/ai_jobs?select=id&created_at=gte.${since}&limit=${max + 1}`);
      over = recentJobs.length >= max;
    }
    if (over) { await notify(`[Les Élites] Agents IA : plafond quotidien atteint (${ref})`, `Le manuscrit ${ref} est reçu mais les agents IA n'ont pas été lancés (plafond ${max}/24 h).`); return "deferred"; }
    const [job] = await supa("/rest/v1/ai_jobs", { method: "POST", prefer: "return=representation", body: { submission_id: row.id, ref } });
    await kickAgents(job.id);
    return "started";
  } catch (e) {
    console.error("agents start", ref, e.message);
    return "error";
  }
}

function allowedOrigin(req) {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin navigations in some browsers omit it; not an auth control
  const allow = env("ALLOWED_ORIGINS").split(",").map((s) => s.trim()).filter(Boolean);
  try { return new URL(origin).host === req.headers.get("host") || allow.includes(origin); } catch { return false; }
}

// ---------- orchestration
async function critical(ctx, counts) {
  const once = await getLimiter().hit("alert:" + ctx.ip, 1, 86400);
  if (!once.allowed) return;
  await notify("[Les Élites] Sécurité : activité critique bloquée", [
    `Un réseau (pseudonyme ${ctx.ip.slice(0, 12)}…) a atteint un score de risque ${ctx.risk.score}/100 et ses requêtes sensibles sont refusées pendant une heure.`,
    "", "Signaux de la dernière heure :", ...Object.entries(counts).map(([k, n]) => `  · ${k} : ${n}`),
    "", `Référence de requête : ${ctx.id}`, "Aucune action n'est requise : la restriction est temporaire et automatique. Détails dans Supabase › security_ops.incidents.",
  ].join("\n"));
}

async function handle(req, ctx) {
  if (req.method !== "POST") return S.respond(ctx, 405, { error: "method" });
  if (!S.contentTypeOk(req)) { S.event(ctx, "bad_content_type", 1); return S.respond(ctx, 415, { error: "content_type" }); }
  if (!allowedOrigin(req)) { S.event(ctx, "origin_rejected", 2, { origin: String(req.headers.get("origin")).slice(0, 100) }); return S.respond(ctx, 403, { error: "origin" }); }
  const parsed = await S.readJson(req, MAX_MAIL_BODY);
  if (parsed.err === 413) { S.event(ctx, "body_too_large", 2); return S.respond(ctx, 413, { error: "too_large" }); }
  if (parsed.err) { S.event(ctx, "bad_json", 1); return S.respond(ctx, 400, { error: "bad_json" }); }
  const body = parsed.body;
  const kind = typeof body.kind === "string" && ROUTES[body.kind] ? body.kind : null;
  if (!kind) { S.event(ctx, "validation_failed", 1, { fields: ["kind"] }); return S.respond(ctx, 400, { error: "kind" }); }
  ctx.route = kind;
  // Only the direct e-mail route may carry a file; everything else stays small.
  if (kind !== "manuscript-mail" && parsed.bytes > MAX_BODY) { S.event(ctx, "body_too_large", 2); return S.respond(ctx, 413, { error: "too_large" }); }
  if (kind !== "manuscript-mail" && !configured()) return S.respond(ctx, 501, { error: "not_configured" });

  const lim = getLimiter();
  const g = await lim.hit("ip:" + ctx.ip, ...GLOBAL_LIMIT);
  if (!g.allowed) { S.event(ctx, "rate_limited", 2, { scope: "global" }); return S.respond(ctx, 429, { error: "rate_limited", retry_after: g.retryAfter }); }

  // Honeypot: bots fill every field. Answer like a success, store nothing.
  if (body.website) { S.event(ctx, "honeypot", 2); return S.respond(ctx, 200, { ok: true, ref: makeRef(kind === "contact" ? "MSG" : "MS") }); }

  // Adaptive risk: trailing-hour signals for this network key.
  if (ROUTES[kind].sensitive) {
    const counts = await signals(ctx);
    ctx.risk.score = S.riskScore(counts); ctx.risk.tier = S.riskTier(ctx.risk.score);
    if (ctx.risk.tier === "critical") { S.event(ctx, "risk_blocked", 4, { score: ctx.risk.score, tier: "critical" }); await critical(ctx, counts); return S.respond(ctx, 429, { error: "restricted", retry_after: 3600 }); }
    if (ctx.risk.tier === "high") { S.event(ctx, "risk_blocked", 3, { score: ctx.risk.score, tier: "high" }); return S.respond(ctx, 429, { error: "restricted", retry_after: 3600 }); }
    if (ctx.risk.tier === "elevated") {
      const p = body.pow && typeof body.pow === "object" ? body.pow : null;
      const v = p ? S.pow.verify(p.token, p.solution, ctx.ip) : { ok: false, reason: "missing" };
      const fresh = v.ok ? (await lim.hit("pow:" + v.nonceId, 1, 3600)).allowed : false;
      if (!v.ok || !fresh) {
        if (p) S.event(ctx, "challenge_failed", 2, { reason: v.ok ? "replayed" : v.reason });
        S.event(ctx, "challenge_issued", 1, { score: ctx.risk.score });
        return S.respond(ctx, 428, { error: "challenge", challenge: S.pow.issue(ctx.ip) });
      }
      S.event(ctx, "challenge_passed", 1, { score: ctx.risk.score });
    } else if (ctx.risk.tier === "moderate") S.event(ctx, "risk_moderate", 1, { score: ctx.risk.score, signals: counts });
  }

  const [cap, win] = ROUTES[kind].limit;
  const r = await lim.hit(`${kind}:${ctx.ip}`, cap, win);
  const legacyTable = { contact: "contact_messages", manuscript: "manuscript_submissions" }[kind];
  const blocked = !r.allowed || (r.store === "memory" && legacyTable && configured() && (await legacyLimited(legacyTable, ctx.ip, cap)));
  if (blocked) { S.event(ctx, "rate_limited", 2, { scope: kind }); return S.respond(ctx, 429, { error: "rate_limited", retry_after: r.retryAfter || 3600 }); }

  if (kind === "manuscript-mail") return manuscriptMail(ctx, body);
  if (kind === "contact") return contact(ctx, body);
  if (kind === "manuscript") return manuscript(ctx, body);
  return manuscriptDone(ctx, body);
}

export default async (req) => {
  const ctx = S.context(req, "submit");
  let res;
  try { res = await handle(req, ctx); }
  catch (e) {
    console.error("submit failed", ctx.id, e.message);
    S.event(ctx, "upstream_error", 2, { status: e.upstream || 0, code: e.code || "" });
    // Upstream status only (401 = wrong key, 404 = wrong URL or table) plus the
    // request id that finds the full record in the logs. Nothing secret.
    res = S.respond(ctx, 502, { error: ctx.route === "manuscript-mail" ? "mail_failed" : "upstream", upstream: e.upstream || 0, rid: ctx.id.slice(0, 8) });
  }
  remember(ctx);
  await S.flush(ctx, configured() ? insertEvents : null);
  return res;
};

export const config = { path: "/api/submit" };
