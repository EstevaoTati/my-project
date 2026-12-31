// MWINDA DIGITAL — AI Business Intelligence project storage, per account.
//
// Business plans are confidential. Every action except the founder's `stats`
// requires a signed-in, verified user, and every query carries
// `user_id=eq.<that user>` — taken from the session the server verified, never
// from the request body. A project id that belongs to someone else answers
// exactly like one that does not exist (404), so ids cannot be probed.
//
// Without Supabase configured the endpoint answers 501, and BI says accounts
// are not available yet.
import {
  json, clientIp, SlidingWindow, originRejected, readJson, audit,
  secretMatches, founderKeyUsable,
  authLockedOut, recordAuthFailure, recordAuthSuccess,
} from "./_security.mjs";
import { configured, select, insert, update, remove, logEvent, isUuid } from "./_db.mjs";
import { authConfigured, currentUser, withCookies } from "./_auth.mjs";

const MAX_BODY_BYTES = 512 * 1024;   // a finished dossier is ~40-80 KB of JSON
const RATE = new SlidingWindow({ windowMs: 60_000, max: 60 });
const EVENT_RATE = new SlidingWindow({ windowMs: 60_000, max: 12 });
const CREATE_RATE = new SlidingWindow({ windowMs: 60_000, max: 6 });
// Ceiling per jsonb column. A finished dossier is 40-80 KB across all of them.
const MAX_JSON_FIELD = 96 * 1024;
// Storage per account: generous for a founder, a wall for a script.
const MAX_PROJECTS = 200;

/** Map the client's project shape onto table columns, dropping anything else (no mass assignment). */
function toRow(p = {}) {
  const clamp = (v, n) => (typeof v === "string" ? v.slice(0, n) : null);
  // Oversized jsonb is dropped, not truncated: half a JSON blob is worse than none.
  const jsonb = (v) => {
    if (!v || typeof v !== "object") return {};
    try {
      return JSON.stringify(v).length > MAX_JSON_FIELD ? {} : v;
    } catch { return {}; }
  };
  return {
    intent: clamp(p.intent, 80),
    country: clamp(p.country, 80),
    region: clamp(p.region, 80),
    city: clamp(p.city, 80),
    sector: clamp(p.sector, 80),
    business_type: clamp(p.businessType, 80),
    budget: clamp(p.budget, 60),
    idea: clamp(p.idea, 4000),
    answers: jsonb(p.answers),
    stages: jsonb(p.stages),
    tasks_done: jsonb(p.tasksDone),
    checked: jsonb(p.checked),
    progress: Math.max(0, Math.min(100, Number(p.progress) || 0)),
  };
}

/** Map a row back to the client's shape. user_id and token_hash never leave. */
function toProject(row) {
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    intent: row.intent || "", country: row.country || "", region: row.region || "",
    city: row.city || "", sector: row.sector || "", businessType: row.business_type || "",
    budget: row.budget || "", idea: row.idea || "",
    answers: row.answers || {}, stages: row.stages || {},
    tasksDone: row.tasks_done || {}, checked: row.checked || {},
    progress: row.progress || 0,
  };
}

const own = (userId, id) => `id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`;

export default async (req) => {
  const ip = clientIp(req);

  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  if (originRejected(req)) {
    audit("project.origin_rejected", { ip });
    return json(403, { error: "forbidden" });
  }
  if (!configured() || !authConfigured()) {
    return json(501, { error: "accounts are not available yet", code: "unavailable" });
  }

  const wait = RATE.check(ip);
  if (wait) return json(429, { error: "too many requests" }, { "retry-after": String(wait) });

  const parsed = await readJson(req, MAX_BODY_BYTES);
  if (parsed.tooLarge) return json(413, { error: "project too large" });
  if (parsed.invalid || !parsed.value || typeof parsed.value !== "object") return json(400, { error: "invalid JSON body" });
  const { action, id, project } = parsed.value;

  // Founder KPI board: key-gated, no account involved.
  if (action === "stats") {
    const lock = authLockedOut(ip);
    if (lock) {
      audit("project.auth_locked_out", { ip });
      return json(429, { error: "too many attempts — try again later" }, { "retry-after": String(lock) });
    }
    if (!founderKeyUsable() || !secretMatches(parsed.value.key, process.env.FOUNDER_KEY)) {
      recordAuthFailure(ip);
      audit("project.stats_denied", { ip });
      return json(403, { error: "forbidden" });
    }
    recordAuthSuccess(ip);
    try {
      const rows = await select("kpi_overview", "limit=1");
      audit("project.stats_ok", { ip });
      return json(200, { stats: Array.isArray(rows) ? rows[0] : rows });
    } catch {
      return json(503, { error: "storage temporarily unavailable" });
    }
  }

  const { user, cookies } = await currentUser(req);
  if (!user) return withCookies(json(401, { error: "sign in to use your projects", code: "signed_out" }), cookies);
  const reply = (status, body) => withCookies(json(status, body), cookies);
  const actor = { ip, user: user.id };

  try {
    switch (action) {
      case "list": {
        const rows = await select("projects",
          `user_id=eq.${encodeURIComponent(user.id)}&select=id,idea,country,sector,progress,updated_at&order=updated_at.desc&limit=${MAX_PROJECTS}`);
        return reply(200, {
          projects: (Array.isArray(rows) ? rows : []).map((r) => ({
            id: r.id, name: (r.idea || "").slice(0, 70), country: r.country || "",
            sector: r.sector || "", progress: r.progress || 0, updatedAt: r.updated_at,
          })),
        });
      }

      case "load": {
        if (!isUuid(id)) return reply(404, { error: "project not found" });
        const rows = await select("projects", own(user.id, id) + "&limit=1");
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row) { audit("project.load_denied", actor); return reply(404, { error: "project not found" }); }
        audit("project.loaded", actor);
        return reply(200, { project: toProject(row) });
      }

      case "save": {
        const patch = toRow(project);
        if (id) {
          if (!isUuid(id)) return reply(404, { error: "project not found" });
          const saved = await update("projects", own(user.id, id), patch);
          const out = Array.isArray(saved) ? saved[0] : saved;
          if (!out) { audit("project.save_denied", actor); return reply(404, { error: "project not found" }); }
          if (patch.progress >= 100) await logEvent("project_completed", id, {});
          return reply(200, { id, updatedAt: out.updated_at });
        }
        const createWait = CREATE_RATE.check(user.id);
        if (createWait) return reply(429, { error: "too many new projects" });
        const existing = await select("projects", `user_id=eq.${encodeURIComponent(user.id)}&select=id&limit=${MAX_PROJECTS}`);
        if (Array.isArray(existing) && existing.length >= MAX_PROJECTS) {
          return reply(409, { error: "project limit reached — delete an old project first", code: "project_limit" });
        }
        const rows = await insert("projects", { ...patch, user_id: user.id });
        const row = Array.isArray(rows) ? rows[0] : rows;
        await logEvent("project_created", row.id, { country: row.country, sector: row.sector });
        audit("project.created", actor);
        return reply(200, { id: row.id, updatedAt: row.updated_at });
      }

      case "delete": {
        if (!isUuid(id)) return reply(404, { error: "project not found" });
        const gone = await remove("projects", own(user.id, id));
        if (!Array.isArray(gone) || !gone.length) return reply(404, { error: "project not found" });
        audit("project.deleted", actor);
        return reply(200, { ok: true });
      }

      case "event": {
        if (EVENT_RATE.check(user.id)) return reply(429, { error: "too many events" });
        const ALLOWED = new Set(["dossier_exported", "stage_generated", "project_opened"]);
        const name = typeof parsed.value.event === "string" ? parsed.value.event : "";
        if (!ALLOWED.has(name)) return reply(400, { error: "unknown event" });
        let linked = null;
        if (isUuid(id)) {
          const rows = await select("projects", own(user.id, id) + "&select=id&limit=1");
          linked = Array.isArray(rows) && rows.length ? id : null;
        }
        await logEvent(name, linked, {});
        return reply(200, { ok: true });
      }

      default:
        return reply(400, { error: "unknown action" });
    }
  } catch (error) {
    console.error("project function error", error?.message);
    audit("project.failed", { ...actor, action: String(action).slice(0, 20) });
    return reply(503, { error: "storage temporarily unavailable", code: "unavailable" });
  }
};
