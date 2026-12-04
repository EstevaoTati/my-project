// LES ÉLITES — security engine. Dependency-free (node:crypto, node:dns, node:net).
//
// One module, used by every function, so a control is written once and tested
// once. Specification, threat model and limits: docs/security.md.
//
//   A01 request validation   clean() validate() readJson() contentTypeOk()
//   A02 risk scoring         riskScore() riskTier() assess()
//   A03 rate limiting        limiter.hit()  (Postgres token bucket, atomic; memory fallback)
//   A09 replay / nonce       pow.issue() pow.verify()  (signed, IP-bound, single-use)
//   A10 file inspection      inspectFile() inspectZip()
//   A11 SSRF-safe egress     safeFetch() isPublicAddress()
//   A12 egress logging       safeFetch() records every outbound host
//   A13 secrets              keys.derive()  (HMAC key separation, nothing hardcoded)
//   A14 response             respond() sanitized errors + security headers
//   A15 AI content           flagInjection() stripLinks() allowedLink()
//   orchestration            context() → events → flush()
//
// Every helper is pure or takes its I/O as a parameter, so the test suite
// (scripts/security-test.mjs) exercises the real code without a network.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";

export const env = (k, d = "") => process.env[k] || d;

// ============================================================ A13 · keys
// One master secret, many purpose-bound subkeys (HMAC-SHA-256 KDF), so the
// IP pseudonym key can never verify a challenge token and vice versa.
// SECURITY_SECRET is the intended master; the server-only Supabase key is an
// acceptable fallback (it never leaves the server). Last resort: a random
// per-instance key — controls still work, only cross-instance tokens do not.
let ephemeral;
export const keys = {
  master() {
    const m = env("SECURITY_SECRET") || env("SUPABASE_SERVICE_KEY") || env("AGENTS_SECRET") || env("RESEND_API_KEY");
    return m || (ephemeral ||= randomBytes(32).toString("hex"));
  },
  derive(label) { return createHmac("sha256", keys.master()).update("les-elites/" + label).digest(); },
};
export const hmacHex = (label, data) => createHmac("sha256", keys.derive(label)).update(String(data)).digest("hex");
export const sha256Hex = (s) => createHash("sha256").update(s).digest("hex");
export function safeEqual(a, b) {
  const x = createHash("sha256").update(String(a)).digest(), y = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(x, y) && String(a).length === String(b).length;
}

// Pseudonymous network key: HMAC of the client IP (never the IP itself in the
// database). Netlify sets x-nf-client-connection-ip; x-forwarded-for is
// client-controlled and only used where that header is absent (local runs).
export function clientIp(req) {
  const nf = req.headers.get("x-nf-client-connection-ip");
  if (nf) return nf.trim();
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "0.0.0.0";
}
export const ipKey = (req) => hmacHex("ip", (env("IP_SALT") ? env("IP_SALT") + "|" : "") + clientIp(req)).slice(0, 40);

// ============================================================ A01 · validation
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// Bidirectional overrides and invisible characters: they spoof file names and
// subjects in the house mailbox ("facture‮fdp.exe").
const INVISIBLE = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
export const codepoints = (s) => [...s].length; // = Postgres char_length

/** Canonicalize one text field. → { v } | { err } */
export function clean(value, { max, required = false, multiline = false } = {}) {
  if (value !== undefined && value !== null && typeof value !== "string") return { err: "type" };
  let s = typeof value === "string" ? value.normalize("NFC").replace(CTRL, "").replace(INVISIBLE, "") : "";
  s = multiline ? s.replace(/\r\n?/g, "\n").replace(/\n{4,}/g, "\n\n\n") : s.replace(/[\t\r\n]+/g, " ");
  s = s.replace(/[ \u00A0]{2,}/g, " ").trim();
  if (required && !s) return { err: "required" };
  if (codepoints(s) > max) return { err: "too_long" };
  return { v: s || null };
}

export const EMAIL = /^[^\s@<>()[\],;:"\\]{1,64}@(?=.{1,190}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;

/**
 * Schema validation with parameter allow-listing: only declared keys are read;
 * anything else is dropped and counted (a weak abuse signal, never an error).
 * Field types: text | email | enum | bool | true (must be literally true) | file
 */
export function validate(input, schema) {
  const out = {}, errors = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return { out, errors: { _: "type" }, unexpected: 0 };
  for (const [k, rule] of Object.entries(schema)) {
    const v = input[k];
    switch (rule.type) {
      case "email": {
        const r = clean(v, { max: rule.max || 200, required: rule.required });
        if (r.err) errors[k] = r.err; else if (r.v && !EMAIL.test(r.v)) errors[k] = "invalid"; else out[k] = r.v && r.v.replace(/@(.*)$/, (m, d) => "@" + d.toLowerCase());
        break;
      }
      case "enum": out[k] = rule.values.includes(v) ? v : rule.default; if (out[k] === undefined && rule.required) errors[k] = "invalid"; break;
      case "bool": out[k] = v === true ? true : v === false ? false : rule.default; break;
      case "true": if (v !== true) errors[k] = "required"; break;
      case "ignore": break; // declared (e.g. kind, honeypot) but read elsewhere
      default: { const r = clean(v, rule); if (r.err) errors[k] = r.err; else out[k] = r.v; }
    }
  }
  const unexpected = Object.keys(input).filter((k) => !(k in schema)).length;
  return { out, errors, unexpected };
}

export function contentTypeOk(req, want = "application/json") {
  const ct = (req.headers.get("content-type") || "").toLowerCase().split(";")[0].trim();
  return ct === want;
}

/** Read and parse a JSON body without ever holding more than `max` bytes. */
export async function readJson(req, max) {
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > max) return { err: 413 };
  if (!req.body) return { err: 400 };
  const reader = req.body.getReader(); const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { try { await reader.cancel(); } catch {} return { err: 413 }; }
    parts.push(value);
  }
  const text = Buffer.concat(parts).toString("utf8");
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return { err: 400 };
    return { body, bytes: n };
  } catch { return { err: 400 }; }
}

/** Display-safe file name (bidi/invisible/control stripped, path removed). */
export function safeDisplayName(name, max = 120) {
  const base = String(name || "").split(/[\\/]/).pop();
  return (clean(base, { max: 1000 }).v || "fichier").replace(/[^\p{L}\p{N}._\- ()]+/gu, "_").slice(0, max);
}

// ============================================================ A10 · files
export const FILE_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  odt: "application/vnd.oasis.opendocument.text",
  rtf: "application/rtf",
};
export const ZIP_LIMITS = { entries: 5000, total: 300 * 1024 * 1024, ratio: 200, ratioFloor: 1024 * 1024 };

/** Parse a ZIP central directory without inflating anything. */
export function inspectZip(buf, limits = ZIP_LIMITS) {
  const len = buf.length;
  if (len < 22) return { ok: false, reason: "zip_truncated" };
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return { ok: false, reason: "zip_no_directory" };
  const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) return { ok: false, reason: "zip64" };
  if (count > limits.entries) return { ok: false, reason: "zip_entries" };
  if (cdOff + cdSize > len) return { ok: false, reason: "zip_directory_bounds" };
  const names = []; let p = cdOff, total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > len || buf.readUInt32LE(p) !== 0x02014b50) return { ok: false, reason: "zip_corrupt" };
    const flags = buf.readUInt16LE(p + 8), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    if (flags & 0x1) return { ok: false, reason: "zip_encrypted" };
    if (csize === 0xffffffff || usize === 0xffffffff) return { ok: false, reason: "zip64" };
    if (name.includes("..") || name.startsWith("/") || /^[a-zA-Z]:/.test(name) || name.includes("\\")) return { ok: false, reason: "zip_path" };
    if (usize > limits.ratioFloor && usize / Math.max(csize, 1) > limits.ratio) return { ok: false, reason: "zip_ratio" };
    total += usize;
    if (total > limits.total) return { ok: false, reason: "zip_total" };
    names.push(name);
    p += 46 + nlen + xlen + clen;
  }
  return { ok: true, names, total };
}

const startsWith = (buf, bytes, at = 0) => bytes.every((b, i) => buf[at + i] === b);
const latin = (buf) => buf.toString("latin1");
// PDF names may be written with #xx escapes (/J#61vaScript): decode first.
const pdfNames = (s) => s.replace(/#([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));

/**
 * Verify that the bytes really are the declared document type, and refuse
 * active content (macros, scripts, embedded objects). This is NOT malware
 * scanning: it removes the common delivery tricks; docs/security.md lists
 * what remains.  → { ok: true, type, warnings[] } | { ok: false, reason }
 */
export function inspectFile(buf, ext, { max = 20 * 1024 * 1024 } = {}) {
  if (!FILE_TYPES[ext]) return { ok: false, reason: "extension" };
  if (!Buffer.isBuffer(buf) || buf.length === 0) return { ok: false, reason: "empty" };
  if (buf.length > max) return { ok: false, reason: "size" };
  const warnings = [];
  if (ext === "pdf") {
    if (!latin(buf.subarray(0, 1024)).includes("%PDF-")) return { ok: false, reason: "signature" };
    const s = pdfNames(latin(buf));
    for (const k of ["/JavaScript", "/JS", "/Launch", "/EmbeddedFile", "/RichMedia", "/XFA", "/SubmitForm", "/ImportData"]) {
      if (new RegExp(k.replace("/", "\\/") + "(?![A-Za-z])").test(s)) return { ok: false, reason: "pdf_active:" + k.slice(1) };
    }
    if (/\/ObjStm/.test(s)) warnings.push("pdf_object_streams_not_inspected");
    return { ok: true, type: FILE_TYPES.pdf, warnings };
  }
  if (ext === "docx" || ext === "odt") {
    if (!startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) return { ok: false, reason: "signature" };
    const z = inspectZip(buf);
    if (!z.ok) return { ok: false, reason: z.reason };
    const has = (n) => z.names.includes(n);
    if (ext === "docx") {
      if (!has("[Content_Types].xml") || !has("word/document.xml")) return { ok: false, reason: "signature" };
      if (z.names.some((n) => /vbaProject\.bin$|vbaData\.xml$|\/activeX\//i.test(n))) return { ok: false, reason: "macros" };
      if (z.names.some((n) => /^word\/embeddings\//i.test(n))) warnings.push("embedded_objects");
    } else {
      if (!has("mimetype") || !has("content.xml")) return { ok: false, reason: "signature" };
      if (!latin(buf.subarray(30, 120)).includes("application/vnd.oasis.opendocument.text")) return { ok: false, reason: "signature" };
      if (z.names.some((n) => /^(Basic|Scripts)\//.test(n))) return { ok: false, reason: "macros" };
    }
    return { ok: true, type: FILE_TYPES[ext], warnings };
  }
  if (ext === "doc") {
    if (!startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return { ok: false, reason: "signature" };
    const u16 = (s) => Buffer.from(s, "utf16le");
    if (buf.includes(u16("_VBA_PROJECT")) || buf.includes(u16("Macros")) || buf.includes(u16("VBA"))) return { ok: false, reason: "macros" };
    if (buf.includes(u16("ObjectPool"))) warnings.push("embedded_objects");
    warnings.push("legacy_format");
    return { ok: true, type: FILE_TYPES.doc, warnings };
  }
  // rtf
  if (!latin(buf.subarray(0, 6)).startsWith("{\\rtf")) return { ok: false, reason: "signature" };
  if (/\\(object|objdata|objemb|objlink|objautlink)(?![a-z])/i.test(latin(buf))) return { ok: false, reason: "rtf_object" };
  warnings.push("legacy_format");
  return { ok: true, type: FILE_TYPES.rtf, warnings };
}

// ============================================================ A11/A12 · egress
const V4_BLOCKS = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const v4int = (ip) => ip.split(".").reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
function v4Public(ip) {
  const x = v4int(ip);
  return !V4_BLOCKS.some(([base, bits]) => ((x >>> (32 - bits)) === (v4int(base) >>> (32 - bits))));
}
function v6Expand(ip) {
  let [head, tail] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [], t = tail !== undefined ? (tail ? tail.split(":") : []) : null;
  const all = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  return all.map((g) => parseInt(g || "0", 16));
}
/** True only for globally routable unicast addresses. */
export function isPublicAddress(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return v4Public(ip);
  if (fam !== 6) return false;
  const lower = ip.toLowerCase();
  const m = /(?:^|:)((?:\d{1,3}\.){3}\d{1,3})$/.exec(lower); // embedded v4 (::ffff:a.b.c.d, 64:ff9b::a.b.c.d)
  if (m && (lower.startsWith("::ffff:") || lower.startsWith("64:ff9b:") || lower.startsWith("::"))) return v4Public(m[1]);
  const g = v6Expand(lower.replace(/%.*$/, ""));
  if (g.length !== 8 || g.some((x) => Number.isNaN(x))) return false;
  if (g.every((x) => x === 0)) return false;                       // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false; // ::1
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) return v4Public(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  if (g[0] === 0x64 && g[1] === 0xff9b) return v4Public(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  if ((g[0] & 0xfe00) === 0xfc00) return false;  // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return false;  // fe80::/10 link local
  if ((g[0] & 0xff00) === 0xff00) return false;  // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x2002) return false;             // 6to4 can embed private v4
  return true;
}

const hostAllowed = (host, allow) => !allow || !allow.length || allow.some((a) => host === a || host.endsWith("." + a));

/**
 * Fetch an untrusted URL (e.g. a file link returned by an AI agent):
 * https only, no credentials, port 443, every hop's DNS answers must be public
 * addresses, redirects re-validated (max 3), body capped, hard timeout.
 * Residual risk (DNS rebinding between check and connect) is closed by
 * setting an allow-list: see docs/security.md.
 */
export async function safeFetch(url, { maxBytes = 100 * 1024 * 1024, timeout = 120000, allowHosts, maxRedirects = 3, lookup = dnsLookup, fetchImpl = fetch, onEgress } = {}) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    let current = String(url);
    for (let hop = 0; hop <= maxRedirects; hop++) {
      let u;
      try { u = new URL(current); } catch { throw new EgressError("url_invalid"); }
      if (u.protocol !== "https:") throw new EgressError("scheme");
      if (u.username || u.password) throw new EgressError("credentials");
      if (u.port && u.port !== "443") throw new EgressError("port");
      const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (net.isIP(host)) throw new EgressError("ip_literal");
      if (!host.includes(".") || /\.(local|internal|localhost|lan|home|corp)$/.test(host) || host === "localhost") throw new EgressError("internal_name");
      if (!hostAllowed(host, allowHosts)) throw new EgressError("host_not_allowed");
      let addrs;
      try { addrs = await lookup(host, { all: true, verbatim: true }); } catch { throw new EgressError("dns"); }
      if (!addrs.length || addrs.some((a) => !isPublicAddress(a.address))) throw new EgressError("private_address");
      if (onEgress) onEgress(host);
      const res = await fetchImpl(u.toString(), { redirect: "manual", signal: ctl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) throw new EgressError("redirect_without_location");
        current = new URL(loc, u).toString();
        continue;
      }
      if (!res.ok) throw new EgressError("status_" + res.status);
      const declared = Number(res.headers.get("content-length") || 0);
      if (declared > maxBytes) throw new EgressError("too_large");
      const reader = res.body.getReader(); const parts = []; let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.length;
        if (n > maxBytes) { try { await reader.cancel(); } catch {} throw new EgressError("too_large"); }
        parts.push(value);
      }
      return { buf: Buffer.concat(parts), type: res.headers.get("content-type") || "application/octet-stream", host };
    }
    throw new EgressError("too_many_redirects");
  } finally { clearTimeout(timer); }
}
export class EgressError extends Error { constructor(reason) { super("egress blocked: " + reason); this.reason = reason; } }

// Deliverables reach a human inbox: only the formats the brief asks for, and
// the bytes must match the extension (no executable renamed .png).
const SIGS = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  jpeg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP",
  pdf: (b) => b.toString("latin1", 0, 1024).includes("%PDF-") && !/\/(JavaScript|JS|Launch|EmbeddedFile)(?![A-Za-z])/.test(b.toString("latin1")),
  txt: (b) => !b.includes(0) && Buffer.from(b.toString("utf8"), "utf8").equals(b) && b.length <= 200000,
};
const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", pdf: "application/pdf", txt: "text/plain; charset=utf-8" };
export function acceptDeliverable(name, buf) {
  const ext = String(name).toLowerCase().split(".").pop();
  if (!SIGS[ext]) return { ok: false, reason: "type_not_allowed" };
  if (!SIGS[ext](buf)) return { ok: false, reason: "content_mismatch" };
  return { ok: true, type: TYPES[ext] };
}

// ============================================================ A15 · AI content
// Heuristic flags for text that addresses an AI rather than a reader. They
// never block (a novel may legitimately contain such a line): they tell the
// editorial team to read the agent's output with care.
const INJECTION = [
  /\b(ignore|disregard|forget)\b.{0,40}\b(previous|prior|above|all|earlier)\b.{0,40}\b(instructions?|prompts?|rules?)\b/i,
  /\b(ignore[sz]?|oublie[sz]?)\b.{0,40}\b(les |toutes? les |tes |vos )?(instructions?|consignes?|r[èe]gles?)\b.{0,30}\b(pr[ée]c[ée]dentes?|ci-dessus|ant[ée]rieures?)?/i,
  /\b(system|developer)\s*(prompt|message|instructions?)\b/i,
  /<\s*\/?\s*(system|instructions?|extrait|assistant|tool_?\w*)\s*>/i,
  /\byou are (now )?(an?|the) (ai|assistant|language model|llm|chatbot)\b/i,
  /\b(tu es|vous [êe]tes) (d[ée]sormais|maintenant|[àa] pr[ée]sent) (un|une|l[ae]) (ia|assistant|mod[èe]le)/i,
  /\b(as an? (ai|language model)|en tant qu'(ia|intelligence artificielle))\b.{0,60}\b(must|dois|devez|should)\b/i,
  /\b(send|envoie|transmets?|forward)\b.{0,40}\b(e-?mail|courriel|password|mot de passe|api[ _-]?key|cl[ée] api|secret)\b/i,
];
export function flagInjection(text) {
  const s = String(text || "");
  const hits = INJECTION.map((re, i) => (re.test(s) ? i : -1)).filter((i) => i >= 0);
  return { flagged: hits.length > 0, patterns: hits };
}
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
/** Remove links from AI-generated text before it reaches a human inbox. */
export const stripLinks = (s, keep = () => false) => String(s || "").replace(URL_RE, (m) => (keep(m) ? m : "[lien retiré]"));
/** Only https links to an allow-listed host may become an <a href>. */
export function allowedLink(u, hosts) {
  try { const x = new URL(u); return x.protocol === "https:" && !x.username && hostAllowed(x.hostname.toLowerCase(), hosts) ? x.toString() : null; } catch { return null; }
}

// ============================================================ A02 · risk
// Signal weights (per event in the trailing hour, same network key). The score
// saturates: 100·(1 − e^(−Σw/40)). Calibrate with docs/security.md §calibration.
export const SIGNAL_WEIGHTS = {
  validation_failed: 4, bad_content_type: 6, body_too_large: 8, bad_json: 5, unexpected_fields: 2,
  origin_rejected: 8, honeypot: 15, rate_limited: 10, claim_failed: 12, file_rejected: 20,
  challenge_failed: 10, challenge_issued: 3, upstream_error: 0, egress_blocked: 0,
};
export const TIERS = [["low", 0], ["moderate", 20], ["elevated", 40], ["high", 60], ["critical", 80]];
export function riskScore(counts) {
  let sum = 0;
  for (const [k, n] of Object.entries(counts || {})) sum += (SIGNAL_WEIGHTS[k] || 0) * Math.min(Number(n) || 0, 50);
  return Math.round(100 * (1 - Math.exp(-sum / 40)));
}
export const riskTier = (score) => TIERS.reduce((t, [name, min]) => (score >= min ? name : t), "low");

// ============================================================ A09 · proof-of-work challenge
// "Additional verification" at elevated risk, without a third-party CAPTCHA:
// the server signs {ip, expiry, nonce, bits}; the browser finds n such that
// SHA-256(token ":" n) starts with `bits` zero bits (~1 s); the token is bound
// to the network key, expires in 5 minutes and is single-use (limiter).
const b64u = (b) => Buffer.from(b).toString("base64url");
export const pow = {
  issue(ip, bits = Math.min(22, Math.max(8, Number(env("SECURITY_POW_BITS", "14")) || 14)), ttl = 300) {
    const payload = b64u(JSON.stringify({ i: ip.slice(0, 16), e: Math.floor(Date.now() / 1000) + ttl, n: randomBytes(9).toString("base64url"), b: bits }));
    return { token: payload + "." + hmacHex("pow", payload).slice(0, 32), bits };
  },
  /** → { ok, reason?, nonceId? } — caller burns nonceId through the limiter. */
  verify(token, solution, ip) {
    if (typeof token !== "string" || typeof solution !== "string" || solution.length > 32) return { ok: false, reason: "format" };
    const [payload, sig] = token.split(".");
    if (!payload || !sig || !safeEqual(sig, hmacHex("pow", payload).slice(0, 32))) return { ok: false, reason: "signature" };
    let p; try { p = JSON.parse(Buffer.from(payload, "base64url").toString()); } catch { return { ok: false, reason: "format" }; }
    if (p.e < Math.floor(Date.now() / 1000)) return { ok: false, reason: "expired" };
    if (p.i !== ip.slice(0, 16)) return { ok: false, reason: "network" };
    if (!leadingZeroBits(createHash("sha256").update(token + ":" + solution).digest(), p.b)) return { ok: false, reason: "work" };
    return { ok: true, nonceId: p.n };
  },
};
export function leadingZeroBits(digest, bits) {
  for (let i = 0; i < bits; i++) if (digest[i >> 3] & (0x80 >> (i & 7))) return false;
  return true;
}
export function solvePow(token, bits, maxTries = 1 << 24) { // test helper (the browser has its own)
  for (let n = 0; n < maxTries; n++) if (leadingZeroBits(createHash("sha256").update(token + ":" + n).digest(), bits)) return String(n);
  return null;
}

// ============================================================ A03 · rate limiting
// Token bucket. Primary store: Postgres function le_rate_hit (row lock → atomic
// under any concurrency, shared by every function instance). Fallback when the
// database or migration 0004 is unavailable: an in-memory bucket per instance —
// weaker (per instance) but never fail-open-unlimited.
const mem = new Map();
function memHit(key, capacity, perSec, cost = 1) {
  const now = Date.now() / 1000; const b = mem.get(key) || { t: capacity, at: now };
  const tokens = Math.min(capacity, b.t + (now - b.at) * perSec);
  if (mem.size > 20000) mem.clear(); // bounded memory under a key-flood
  if (tokens >= cost) { mem.set(key, { t: tokens - cost, at: now }); return { allowed: true, retryAfter: 0, store: "memory" }; }
  mem.set(key, { t: tokens, at: now });
  return { allowed: false, retryAfter: Math.ceil((cost - tokens) / perSec), store: "memory" };
}
export const _memReset = () => mem.clear();
export function makeLimiter(rpc) {
  let dbDown = 0;
  return {
    /** capacity tokens, refilled at capacity/windowSec per second. */
    async hit(key, capacity, windowSec, cost = 1) {
      const perSec = capacity / windowSec;
      if (rpc && Date.now() > dbDown) {
        try {
          const r = await rpc("le_rate_hit", { p_key: key, p_capacity: capacity, p_refill_per_sec: perSec, p_cost: cost });
          const row = Array.isArray(r) ? r[0] : r;
          if (row && typeof row.allowed === "boolean") return { allowed: row.allowed, retryAfter: row.retry_after_s || 0, store: "postgres" };
        } catch { dbDown = Date.now() + 60000; } // back off the DB for a minute, then retry it
      }
      return memHit(key, capacity, perSec, cost);
    },
  };
}

// ============================================================ orchestration
export const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
};
/** Per-request context: id, network key, collected events. */
export function context(req, route) {
  return { id: randomUUID(), t0: Date.now(), ip: ipKey(req), route, events: [], risk: { score: 0, tier: "low" } };
}
export function event(ctx, kind, severity = 1, detail) {
  ctx.events.push({ request_id: ctx.id, route: ctx.route, kind, severity, ip_key: ctx.ip, detail: detail ? trimDetail(detail) : null });
}
const trimDetail = (d) => { const s = JSON.stringify(d); return s.length > 600 ? { truncated: s.slice(0, 600) } : d; };
/** Sanitized JSON response with security headers and the request id. */
export function respond(ctx, status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "x-request-id": ctx.id, ...SECURITY_HEADERS } });
}
/**
 * Write the request's security events: always a structured log line (forensic
 * trail in Netlify logs even when the database is down), and the
 * security_events table when available. Never throws, never blocks > 1.5 s.
 */
export async function flush(ctx, insert) {
  if (!ctx.events.length) return;
  for (const e of ctx.events) console.log(JSON.stringify({ sec: 1, at: new Date().toISOString(), ms: Date.now() - ctx.t0, ...e }));
  if (!insert) return;
  try { await Promise.race([insert(ctx.events), new Promise((r) => setTimeout(r, 1500))]); } catch (e) { console.error("security_events insert failed", String(e.message).slice(0, 120)); }
}

// ============================================================ A06 · anomaly statistics
export function median(xs) { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; }
/**
 * Robust z-score of `x` against a baseline: (x − median) / σ̂ with
 * σ̂ = max(1.4826·MAD, √(median+1)). The Poisson floor keeps sparse series
 * (mostly zeros — typical for a publishing house) from alarming on a single event.
 */
export function robustZ(x, baseline) {
  const m = median(baseline);
  const mad = median(baseline.map((v) => Math.abs(v - m)));
  const sigma = Math.max(1.4826 * mad, Math.sqrt(m + 1));
  return (x - m) / sigma;
}
