// LES ÉLITES — security watch, scheduled hourly (docs/security.md §A06, §08).
//
//  1. Anomaly detection: for each metric (submissions, contacts, every
//     security event kind) the last complete hour is compared with the
//     previous 7 days by a robust z-score (median/MAD with a Poisson floor —
//     the data are sparse; no machine learning until there is enough of it).
//  2. Configuration drift: buckets still private with their limits, RLS on,
//     no policy, nothing in `public` callable with the anon key, required
//     secrets present and long enough.
//  3. Retention: security events > 30 days, stale rate buckets, abandoned
//     uploads > 24 h (once a day, 03:xx UTC).
//  4. Weekly digest to the house (Monday 07:xx UTC) — the founder's dashboard
//     in their inbox; the detailed one is security_ops.* in Supabase Studio.
// Every alert is deduplicated (one per finding per day). The watch never
// changes configuration itself: it reports; humans decide.
import * as S from "./_security.mjs";

const env = S.env;
const bearer = (key) => (/^eyJ/.test(key) ? { authorization: `Bearer ${key}` } : {});
const sb = () => { const u = env("SUPABASE_URL").trim(); try { return new URL(u).origin; } catch { return u.replace(/\/+$/, ""); } };
async function rpc(fn, args = {}) {
  const key = env("SUPABASE_SERVICE_KEY");
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(`${sb()}/rest/v1/rpc/${fn}`, { method: "POST", signal: ctl.signal, headers: { apikey: key, ...bearer(key), "content-type": "application/json" }, body: JSON.stringify(args) });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(`${fn} ${res.status}`), { status: res.status });
    return text ? JSON.parse(text) : null;
  } finally { clearTimeout(t); }
}

export const MANUSCRIPT_MIME = ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/msword", "application/vnd.oasis.opendocument.text", "application/rtf"];
// Minimum absolute count before a metric may alarm, whatever its z-score.
const MIN_COUNT = { manuscripts: 6, contacts: 10, default: 8 };
const Z_ALERT = 4;

/** Pure: hourly rows → anomalies for the last complete hour. */
export function detectAnomalies(rows, now = Date.now(), hours = 168) {
  const hourMs = 3600e3, last = Math.floor(now / hourMs) * hourMs - hourMs; // last complete hour
  const series = new Map();
  for (const r of rows || []) {
    const h = Math.floor(new Date(r.hour).getTime() / hourMs) * hourMs;
    const idx = Math.round((last - h) / hourMs);
    if (idx < 0 || idx >= hours) continue;
    if (!series.has(r.metric)) series.set(r.metric, new Array(hours).fill(0));
    series.get(r.metric)[idx] += Number(r.n) || 0;
  }
  const out = [];
  for (const [metric, s] of series) {
    if (/^event:(egress|manuscript_|contact_|challenge_passed|unexpected_fields)/.test(metric)) continue; // normal-traffic markers
    const x = s[0], base = s.slice(1);
    const z = S.robustZ(x, base);
    const min = MIN_COUNT[metric] || MIN_COUNT.default;
    if (x >= min && z >= Z_ALERT) out.push({ metric, count: x, median: S.median(base), z: Math.round(z * 10) / 10 });
  }
  return out.sort((a, b) => b.z - a.z);
}

/** Pure: posture snapshot + environment → drift findings. */
export function detectDrift(posture, e = process.env) {
  const f = [];
  if (posture) {
    for (const t of posture.tables || []) {
      if (!t.rls) f.push(`RLS désactivée sur public.${t.name}`);
      if (t.policies > 0) f.push(`${t.policies} politique(s) RLS sur public.${t.name} (attendu : aucune)`);
      if (t.anon_select && !t.rls) f.push(`public.${t.name} lisible avec la clé anon`);
    }
    if ((posture.views_public || []).length) f.push(`vue(s) exposée(s) par l'API : ${posture.views_public.join(", ")}`);
    if ((posture.anon_callable_functions || []).length) f.push(`fonction(s) appelable(s) avec la clé anon : ${posture.anon_callable_functions.join(", ")}`);
    const b = Object.fromEntries((posture.buckets || []).map((x) => [x.id, x]));
    if (!b.manuscripts) f.push("bucket « manuscripts » introuvable");
    else {
      if (b.manuscripts.public) f.push("bucket « manuscripts » PUBLIC");
      if (!(b.manuscripts.file_size_limit > 0 && b.manuscripts.file_size_limit <= 20971520)) f.push("bucket « manuscripts » : limite de taille absente ou > 20 Mo");
      const mime = b.manuscripts.allowed_mime_types || [];
      if (!mime.length || mime.some((m) => !MANUSCRIPT_MIME.includes(m))) f.push("bucket « manuscripts » : liste de types MIME élargie ou absente");
    }
    if (b["ai-deliverables"] && b["ai-deliverables"].public) f.push("bucket « ai-deliverables » PUBLIC");
    if (posture.storage_policies > 0) f.push(`${posture.storage_policies} politique(s) sur storage.objects (attendu : aucune)`);
  }
  if (!e.SECURITY_SECRET || e.SECURITY_SECRET.length < 32) f.push("SECURITY_SECRET absente ou < 32 caractères (clé maîtresse des pseudonymes et des défis)");
  if (e.AGENTS_SECRET && e.AGENTS_SECRET.length < 24) f.push("AGENTS_SECRET < 24 caractères : agents IA bloqués");
  if (e.ALLOWED_ORIGINS && e.ALLOWED_ORIGINS.split(",").some((o) => !/^https:\/\/[a-z0-9.-]+$/i.test(o.trim()))) f.push("ALLOWED_ORIGINS contient une origine non https");
  return f;
}

async function notify(subject, text) {
  if (!env("RESEND_API_KEY")) { console.log("security-watch (no mail):", subject, text); return false; }
  const r = await fetch(env("RESEND_API_BASE", "https://api.resend.com") + "/emails", {
    method: "POST", headers: { authorization: `Bearer ${env("RESEND_API_KEY")}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env("NOTIFY_FROM", "LES ÉLITES <onboarding@resend.dev>"), to: env("SECURITY_NOTIFY_TO", env("NOTIFY_TO", "leselitespublishinghouse@gmail.com")).split(",").map((s) => s.trim()), subject, text }),
  });
  if (!r.ok) console.error("security-watch notify", r.status);
  return r.ok;
}
const limiter = S.makeLimiter((fn, args) => rpc(fn, args));
const onceToday = async (key) => (await limiter.hit("watch:" + key, 1, 86400)).allowed;

export default async () => {
  if (!env("SUPABASE_URL") || !env("SUPABASE_SERVICE_KEY")) return new Response("not configured");
  const report = { anomalies: [], drift: [], purge: null, errors: [] };
  const now = new Date();

  try { report.anomalies = detectAnomalies(await rpc("le_security_hourly", { p_hours: 168 }), now.getTime()); }
  catch (e) { report.errors.push(e.status === 404 ? "migration 0004 non appliquée (détection d'anomalies inactive)" : "anomalies: " + e.message); }
  let posture = null;
  try { posture = await rpc("le_security_posture"); } catch (e) { if (e.status !== 404) report.errors.push("posture: " + e.message); }
  report.drift = detectDrift(posture);
  if (now.getUTCHours() === 3) { try { report.purge = await rpc("le_purge_security_data", { p_event_days: 30 }); } catch (e) { report.errors.push("rétention: " + e.message); } }

  const fresh = [];
  for (const a of report.anomalies) if (await onceToday("anomaly:" + a.metric)) fresh.push(`· ${a.metric} : ${a.count} sur la dernière heure (médiane ${a.median}, z = ${a.z})`);
  for (const d of report.drift) if (await onceToday("drift:" + S.sha256Hex(d).slice(0, 16))) fresh.push(`· Configuration : ${d}`);
  for (const er of report.errors) if (await onceToday("err:" + S.sha256Hex(er).slice(0, 16))) fresh.push(`· Surveillance : ${er}`);
  if (fresh.length) await notify("[Les Élites] Sécurité : point(s) à vérifier", ["La surveillance automatique a relevé :", "", ...fresh, "", "Une anomalie est un signal, pas une preuve d'attaque. Détails : Supabase › SQL › security_ops.overview_24h et security_ops.incidents."].join("\n"));

  // Weekly digest (Monday, 07:xx UTC): verified counts only.
  if (now.getUTCDay() === 1 && now.getUTCHours() === 7 && (await onceToday("digest"))) {
    try {
      const rows = await rpc("le_security_hourly", { p_hours: 168 });
      const tot = {}; for (const r of rows || []) tot[r.metric] = (tot[r.metric] || 0) + Number(r.n);
      const lines = Object.entries(tot).sort((a, b) => b[1] - a[1]).map(([m, n]) => `· ${m} : ${n}`);
      await notify("[Les Élites] Sécurité : bilan de la semaine", ["Bilan des 7 derniers jours (comptes réels, table security_events) :", "", ...(lines.length ? lines : ["· aucun événement"]), "", `Configuration : ${report.drift.length ? report.drift.length + " point(s) — voir l'alerte dédiée" : "conforme"}.`].join("\n"));
    } catch (e) { console.error("digest", e.message); }
  }
  console.log(JSON.stringify({ sec: 1, route: "security-watch", anomalies: report.anomalies.length, drift: report.drift.length, errors: report.errors.length, purge: report.purge }));
  return new Response("ok");
};

export const config = { schedule: "7 * * * *" };
