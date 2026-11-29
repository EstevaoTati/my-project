// LES ÉLITES — contact messages and manuscript submissions.
//
// POST /api/submit  (JSON, ≤ 32 KB)
//   { kind: "contact", name, email, country?, subject?, message, consent, website }
//   { kind: "manuscript", name, email, phone?, country, title, genre, language,
//     summary, length?, message?, consent, website, file: { name, size, type } }
//   { kind: "manuscript-done", ref, claim }
//
// Why manuscripts take two calls: a synchronous Netlify function accepts a
// ~6 MB body, a manuscript can be 20 MB. So this function never touches the
// file. It validates the form, stores the row, and returns a single-use signed
// upload URL for ONE private object path; the browser PUTs the file straight
// to Supabase Storage; the second call proves the object exists (with a claim
// secret only that browser holds) before the submission becomes REÇU.
// The browser never holds a Supabase key. The bucket is private, with a size
// cap and a MIME allow-list enforced by Storage itself (see the migration).
//
// Degrades to 501 when Supabase is not configured — the form then tells the
// visitor plainly that it is not switched on, instead of pretending.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { kick as kickAgents, download, signedUrl } from "./_agents.mjs";

const MAX_BODY = 32 * 1024;
// Direct e-mail route (no Supabase): the file travels in the request, so it is
// limited by Netlify's 6 MB request cap — 4 MB of file once base64-encoded.
const MAX_MAIL_FILE = 4 * 1024 * 1024;
const MAX_MAIL_BODY = 5_900_000;
const MAX_FILE = 20 * 1024 * 1024;
const FILE_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  odt: "application/vnd.oasis.opendocument.text",
  rtf: "application/rtf",
};
const BUCKET = "manuscripts";
const PER_HOUR = 5; // submissions per IP hash per hour, per kind

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const env = (k, d = "") => process.env[k] || d;
// Supabase keys: the new secret key (sb_secret_…) goes in the apikey header
// ONLY — sent as a Bearer token it is rejected ("Invalid JWT"). The legacy
// service_role key is a JWT and also needs Authorization (works to end-2026).
const bearer = (key) => (/^eyJ/.test(key) ? { authorization: `Bearer ${key}` } : {});
const configured = () => Boolean(env("SUPABASE_URL") && env("SUPABASE_SERVICE_KEY"));
// Keep only the project origin: the dashboard's "Data API" page shows the URL
// with /rest/v1 on the end, and a pasted path would double every request
// (PostgREST answers 404 PGRST125). https://x.supabase.co/rest/v1/ → https://x.supabase.co
const sb = () => { const u = env("SUPABASE_URL").trim(); try { return new URL(u).origin; } catch { return u.replace(/\/+$/, ""); } };
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");

async function supa(path, { method = "GET", body, prefer, raw } = {}) {
  const key = env("SUPABASE_SERVICE_KEY");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(sb() + path, {
      method,
      headers: { apikey: key, ...bearer(key), "content-type": "application/json", ...(prefer ? { prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
    });
    const text = await res.text();
    if (raw) return { ok: res.ok, status: res.status, text };
    if (!res.ok) {
      console.error("supabase", method, path.split("?")[0], res.status, text.slice(0, 300));
      let code = "";
      try { code = String(JSON.parse(text).code || JSON.parse(text).error || "").slice(0, 40); } catch {}
      const err = new Error("supabase " + res.status);
      err.upstream = res.status; err.code = code;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- validation ----------
const str = (v, max, req = false) => {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim() : "";
  if (req && !s) return { err: "required" };
  if (s.length > max) return { err: "too_long" };
  return { v: s || null };
};
const EMAIL = /^[^\s@<>()[\],;:"]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;

function validate(input, spec) {
  const out = {}, errors = {};
  for (const [k, [max, req]] of Object.entries(spec)) {
    const r = str(input[k], max, req);
    if (r.err) errors[k] = r.err; else out[k] = r.v;
  }
  if (out.email && !EMAIL.test(out.email)) errors.email = "invalid";
  if (input.consent !== true) errors.consent = "required";
  return { out, errors };
}

// The 6-step submission adds structured answers. They are stored in their own
// columns when migration 0003 is applied; until then they are folded into the
// message so nothing the author wrote is lost.
const SERVICE_IDS = ["accompagnement", "evaluation", "correction", "couverture", "mise-en-page", "isbn", "impression", "distribution", "promotion", "unsure"];
const MS_STATUS = ["idea", "draft", "first-draft", "revised", "ready"];
function extras(body) {
  const list = (v, max) => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []).map((x) => String(x).replace(/[\u0000-\u001F\u007F]/g, "").trim()).filter(Boolean).slice(0, max);
  const services = list(body.services, 10).filter((x) => SERVICE_IDS.includes(x));
  const readership = list(body.readership, 12).map((x) => x.slice(0, 80)).join("; ").slice(0, 600) || null;
  const comm_lang = typeof body.comm_lang === "string" ? body.comm_lang.trim().slice(0, 20) || null : null;
  const ms_status = MS_STATUS.includes(body.ms_status) ? body.ms_status : null;
  return { services, readership, comm_lang, ms_status, authorized: body.authorized === true };
}
const extrasText = (x) => [
  x.comm_lang && `Langue de communication : ${x.comm_lang}`,
  x.ms_status && `État du manuscrit : ${x.ms_status}`,
  x.readership && `Lectorat visé : ${x.readership}`,
  x.services.length && `Services souhaités : ${x.services.join(", ")}`,
  `Autorisé à soumettre : ${x.authorized ? "oui" : "non"}`,
].filter(Boolean).join("\n");

function allowedOrigin(req) {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin navigations in some browsers omit it
  const allow = (env("ALLOWED_ORIGINS") || "").split(",").map((s) => s.trim()).filter(Boolean);
  try {
    const host = new URL(origin).host;
    return host === req.headers.get("host") || allow.includes(origin);
  } catch { return false; }
}

const ipHash = (req) => sha((req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "").split(",")[0] + env("IP_SALT"));

async function rateLimited(table, ip) {
  const since = new Date(Date.now() - 3600e3).toISOString();
  const rows = await supa(`/rest/v1/${table}?select=id&ip_hash=eq.${ip}&created_at=gte.${since}&limit=${PER_HOUR + 1}`);
  return rows.length >= PER_HOUR;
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
        subject, text, ...extra,
      }),
    });
    if (!r.ok) console.error("notify", r.status, (await r.text()).slice(0, 300));
    return r.ok;
  } catch (e) { console.error("notify failed", e.message); return false; }
}

// Confirmation to the author. Resend only delivers to outside addresses once
// a domain is verified (NOTIFY_FROM on that domain); before that this fails
// quietly and the page simply doesn't promise an e-mail.
async function notifyAuthor(row, ref) {
  if (env("AUTHOR_CONFIRMATION", "true") === "false" || !row.email) return false;
  const en = /^en/i.test(row.comm_lang || "") || /^english|anglais/i.test(row.language || "");
  const subject = en ? `LES ÉLITES — your manuscript has been received (${ref})` : `LES ÉLITES — votre manuscrit a bien été reçu (${ref})`;
  const text = en
    ? [`Dear ${row.name},`, "", `Thank you for entrusting us with "${row.title}". Your manuscript has been received.`, `Submission reference: ${ref}`, "", "Our editorial team will reply within 5 business days.", "", "LES ÉLITES PUBLISHING HOUSE", "Shape. Enlighten. Transform."].join("\n")
    : [`Bonjour ${row.name},`, "", `Merci de nous avoir confié « ${row.title} ». Votre manuscrit a bien été reçu.`, `Référence de soumission : ${ref}`, "", "Notre équipe éditoriale vous répondra dans les 5 jours ouvrables.", "", "LES ÉLITES PUBLISHING HOUSE", "Former. Éveiller. Transformer."].join("\n");
  return notify(subject, text, { to: [row.email], reply_to: env("NOTIFY_TO", HOUSE_MAIL).split(",")[0].trim() });
}

// Manuscript e-mail: the file itself when it fits (≤ 15 MB), always a 7-day
// private download link, and Reply goes straight to the author.
async function notifyManuscript(row, ref, agents) {
  const name = row.file_name || row.file_path.split("/").pop();
  let link = "", attachments;
  try { link = await signedUrl(BUCKET, row.file_path, 7 * 24 * 3600); } catch (e) { console.error("sign", e.message); }
  if ((row.file_size || 0) <= 15 * 1024 * 1024) {
    try { attachments = [{ filename: name, content: (await download(BUCKET, row.file_path)).toString("base64") }]; }
    catch (e) { console.error("attach", e.message); }
  }
  const ai = { started: "lancés — leur travail arrivera dans un second e-mail", not_requested: "non demandés par l'auteur", disabled: "désactivés", deferred: "reportés (plafond quotidien atteint)", error: "erreur au lancement — voir les journaux Netlify" }[agents] || agents;
  const text = [
    `Nouveau manuscrit reçu — réf. ${ref}`, "",
    `Titre : ${row.title}`, `Auteur : ${row.name} <${row.email}>`, `Pays : ${row.country || "—"}`,
    `Genre : ${row.genre || "—"} · Langue : ${row.language || "—"} · Longueur : ${row.length || "—"}`, "",
    row.summary ? `Résumé :\n${row.summary}\n` : "",
    row.comm_lang ? `Langue de communication : ${row.comm_lang}` : "",
    row.ms_status ? `État du manuscrit : ${row.ms_status}` : "",
    row.readership ? `Lectorat visé : ${row.readership}` : "",
    Array.isArray(row.services) && row.services.length ? `Services souhaités : ${row.services.join(", ")}` : "",
    row.message ? `Message :\n${row.message}\n` : "",
    `Fichier : ${name}${attachments ? " (en pièce jointe)" : ""}`,
    link ? `Télécharger (lien privé, 7 jours) : ${link}` : "",
    "", `Agents IA : ${ai}`, "", "Répondre à cet e-mail écrit directement à l'auteur.",
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  return notify(`[Les Élites] Manuscrit ${ref} — ${row.title}`, text, { reply_to: row.email, ...(attachments ? { attachments } : {}) });
}

// ---------- handlers ----------
async function contact(body, ip) {
  const { out, errors } = validate(body, { name: [120, true], email: [200, true], phone: [40], country: [80], subject: [200], message: [4000, true] });
  const TYPES = ["manuscript", "services", "partnership", "order", "other"];
  out.request_type = TYPES.includes(body.type) ? body.type : "other";
  if (Object.keys(errors).length) return json(422, { error: "invalid", fields: errors });
  if (await rateLimited("contact_messages", ip)) return json(429, { error: "rate_limited" });
  const ref = makeRef("MSG");
  await supa("/rest/v1/contact_messages", { method: "POST", prefer: "return=minimal", body: { ref, ...out, ip_hash: ip } });
  await notify(`[Les Élites] ${out.request_type} ${ref} — ${out.subject || out.name}`, `${out.name} <${out.email}> (${out.country || "—"})\n\n${out.message}`, { reply_to: out.email });
  return json(200, { ok: true, ref });
}

async function manuscript(body, ip) {
  const { out, errors } = validate(body, {
    name: [120, true], email: [200, true], phone: [40], country: [80, true], title: [200, true],
    genre: [80, true], language: [60, true], summary: [3000, true], length: [60], message: [3000],
  });
  const f = body.file || {};
  const ext = String(f.name || "").toLowerCase().split(".").pop();
  if (!FILE_TYPES[ext]) errors.file = "type";
  else if (!Number.isInteger(f.size) || f.size <= 0 || f.size > MAX_FILE) errors.file = "size";
  const x = extras(body);
  if (!x.authorized) errors.authorized = "required";
  if (Object.keys(errors).length) return json(422, { error: "invalid", fields: errors });
  if (await rateLimited("manuscript_submissions", ip)) return json(429, { error: "rate_limited" });

  const ref = makeRef("MS");
  const claim = randomBytes(24).toString("base64url");
  // Path is ours, never the visitor's filename: no traversal, no collisions.
  const path = `${new Date().toISOString().slice(0, 7)}/${ref}.${ext}`;
  const sign = await supa(`/storage/v1/object/upload/sign/${BUCKET}/${path}`, { method: "POST", body: {} });
  if (!sign || !sign.url) throw new Error("no signed url");

  const row = {
    ref, status: "pending_upload", ...out, file_path: path, file_name: String(f.name).slice(0, 200),
    file_size: f.size, file_type: FILE_TYPES[ext], claim_hash: sha(claim), ip_hash: ip,
    // AI processing is on by default and disclosed in the privacy notice
    // (founder decision 2026-11-28); an explicit false is still respected.
    ai_consent: body.ai_consent !== false,
  };
  try {
    await supa("/rest/v1/manuscript_submissions", { method: "POST", prefer: "return=minimal", body: { ...row, ...x } });
  } catch (e) {
    // Columns of migration 0003 missing (PGRST204 / 42703): keep the answers in the message.
    if (!(e.upstream === 400 && /PGRST204|42703/.test(e.code))) throw e;
    const message = [out.message, extrasText(x)].filter(Boolean).join("\n\n").slice(0, 3000);
    await supa("/rest/v1/manuscript_submissions", { method: "POST", prefer: "return=minimal", body: { ...row, message } });
  }
  return json(200, { ok: true, ref, claim, upload: { url: sb() + "/storage/v1" + sign.url, type: FILE_TYPES[ext] } });
}

// Safety net: when the private-storage route fails (Supabase down or
// misconfigured), the browser sends the manuscript here and it is e-mailed
// straight to the house. Same validation; per-instance rate limit; no AI agents
// (they need the stored file) — the e-mail says so.
const mailHits = new Map();
async function manuscriptMail(body, req) {
  if (!allowedOrigin(req)) return json(403, { error: "origin" });
  if (!env("RESEND_API_KEY")) return json(501, { error: "not_configured" });
  const { out, errors } = validate(body, {
    name: [120, true], email: [200, true], phone: [40], country: [80, true], title: [200, true],
    genre: [80, true], language: [60, true], summary: [3000, true], length: [60], message: [3000],
  });
  const f = body.file || {};
  const ext = String(f.name || "").toLowerCase().split(".").pop();
  const data = typeof f.data === "string" ? f.data : "";
  const bytes = Math.floor(data.length * 3 / 4);
  if (!FILE_TYPES[ext] || !/^[A-Za-z0-9+/=]+$/.test(data)) errors.file = "type";
  else if (!bytes || bytes > MAX_MAIL_FILE) errors.file = "size";
  const x = extras(body);
  if (!x.authorized) errors.authorized = "required";
  if (Object.keys(errors).length) return json(422, { error: "invalid", fields: errors });
  const ip = ipHash(req), now = Date.now();
  const hits = (mailHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= 3) return json(429, { error: "rate_limited" });
  mailHits.set(ip, [...hits, now]);

  const ref = makeRef("MS");
  const name = String(f.name).replace(/[^\w.\- ]+/g, "_").slice(0, 120);
  const text = [
    `Nouveau manuscrit reçu — réf. ${ref} (envoi direct par e-mail)`, "",
    `Titre : ${out.title}`, `Auteur : ${out.name} <${out.email}>`, `Pays : ${out.country || "—"}`,
    out.phone ? `Téléphone : ${out.phone}` : "",
    `Genre : ${out.genre || "—"} · Langue : ${out.language || "—"} · Longueur : ${out.length || "—"}`, "",
    `Résumé :\n${out.summary}`, out.message ? `\nMessage :\n${out.message}` : "", "", extrasText(x), "",
    `Fichier : ${name} (en pièce jointe)`, "",
    "Note : le stockage privé (Supabase) n'a pas répondu ; ce manuscrit n'a donc pas été enregistré en base et les agents IA ne l'ont pas traité. Vérifiez la configuration Supabase.",
    "", "Répondre à cet e-mail écrit directement à l'auteur.",
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  const sent = await notify(`[Les Élites] Manuscrit ${ref} — ${out.title}`, text, { reply_to: out.email, attachments: [{ filename: name, content: data }] });
  if (!sent) return json(502, { error: "mail_failed" });
  return json(200, { ok: true, ref, via: "mail" });
}

async function manuscriptDone(body) {
  const ref = typeof body.ref === "string" && /^MS-\d{6}-[0-9A-F]{6}$/.test(body.ref) ? body.ref : null;
  const claim = typeof body.claim === "string" ? body.claim : "";
  if (!ref || !claim) return json(400, { error: "invalid" });
  const rows = await supa(`/rest/v1/manuscript_submissions?ref=eq.${ref}&select=*&limit=1`);
  const row = rows[0];
  const a = Buffer.from(sha(claim)), b = Buffer.from(row ? row.claim_hash : "0".repeat(64));
  if (!row || a.length !== b.length || !timingSafeEqual(a, b)) return json(404, { error: "not_found" });
  if (row.status !== "pending_upload") return json(200, { ok: true, ref, status: row.status });

  // The object must really be there (the signed URL may have been abandoned).
  const dir = row.file_path.split("/")[0], file = row.file_path.split("/")[1];
  const listed = await supa(`/storage/v1/object/list/${BUCKET}`, { method: "POST", body: { prefix: dir + "/", search: file, limit: 1 } });
  if (!Array.isArray(listed) || !listed.some((o) => o.name === file)) return json(409, { error: "file_missing" });

  await supa(`/rest/v1/manuscript_submissions?id=eq.${row.id}`, { method: "PATCH", prefer: "return=minimal", body: { status: "received", claim_hash: null, received_at: new Date().toISOString() } });
  await supa("/rest/v1/submission_events", { method: "POST", prefer: "return=minimal", body: { submission_id: row.id, status: "received", actor: "system" } });
  const agents = await startAgents(row, ref);
  await notifyManuscript(row, ref, agents);
  await notifyMake(row, ref);
  const author_mailed = await notifyAuthor(row, ref);
  return json(200, { ok: true, ref, status: "received", agents, author_mailed });
}

// Start the two AI agents for a consenting author. Never fails the
// submission itself: the manuscript is already safely received.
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
        file_name: row.file_name || row.file_path.split("/").pop(), file_size: row.file_size || 0, file_url,
        ai_consent: !!row.ai_consent, received_at: new Date().toISOString(),
      }),
    });
    if (!r.ok) console.error("make webhook", r.status);
    return r.ok;
  } catch (e) { console.error("make webhook failed", e.message); return false; }
}

async function startAgents(row, ref) {
  if (!row.ai_consent) return "not_requested";
  if (process.env.AGENTS_ENABLED === "false" || !process.env.AGENTS_SECRET) return "disabled";
  try {
    // Cost guard: at most AGENTS_DAILY_MAX AI runs per 24 h.
    const since = new Date(Date.now() - 24 * 3600e3).toISOString();
    const max = Number(process.env.AGENTS_DAILY_MAX || 10);
    const recent = await supa(`/rest/v1/ai_jobs?select=id&created_at=gte.${since}&limit=${max + 1}`);
    if (recent.length >= max) { await notify(`[Les Élites] Agents IA : plafond quotidien atteint (${ref})`, `Le manuscrit ${ref} est reçu mais les agents IA n'ont pas été lancés (plafond ${max}/24 h).`); return "deferred"; }
    const [job] = await supa("/rest/v1/ai_jobs", { method: "POST", prefer: "return=representation", body: { submission_id: row.id, ref } });
    await kickAgents(job.id);
    return "started";
  } catch (e) {
    console.error("agents start", ref, e.message);
    return "error";
  }
}

export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "method" });
  if (!allowedOrigin(req)) return json(403, { error: "origin" });
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_MAIL_BODY) return json(413, { error: "too_large" });
  let body;
  try {
    const text = await req.text();
    if (text.length > MAX_MAIL_BODY) return json(413, { error: "too_large" });
    body = JSON.parse(text);
    // Only the direct e-mail route may carry a file; everything else stays small.
    if (body?.kind !== "manuscript-mail" && text.length > MAX_BODY) return json(413, { error: "too_large" });
  } catch { return json(400, { error: "bad_json" }); }
  if (body?.kind === "manuscript-mail" && !body.website) {
    try { return await manuscriptMail(body, req); }
    catch (e) { console.error("manuscript-mail failed", e.message); return json(502, { error: "mail_failed" }); }
  }
  if (!configured()) return json(501, { error: "not_configured" });
  if (!body || typeof body !== "object") return json(400, { error: "bad_json" });
  // Honeypot: bots fill every field. Answer like a success, store nothing.
  if (body.website) return json(200, { ok: true, ref: makeRef(body.kind === "contact" ? "MSG" : "MS") });

  try {
    const ip = ipHash(req);
    if (body.kind === "contact") return await contact(body, ip);
    if (body.kind === "manuscript") return await manuscript(body, ip);
    if (body.kind === "manuscript-done") return await manuscriptDone(body);
    return json(400, { error: "kind" });
  } catch (e) {
    console.error("submit failed", e.message);
    // Status + code only (e.g. 401 = wrong key, 404 = wrong URL or table,
    // 42703 = a migration was not run): enough to diagnose, nothing secret.
    return json(502, { error: "upstream", upstream: e.upstream || 0, code: e.code || "" });
  }
};

export const config = { path: "/api/submit" };
