// LES ÉLITES — scheduled every 10 minutes. Moves the two agents forward:
//  * design agent: polls the Manus task; when finished, copies its files to
//    private storage; nudges a task that stopped to ask a question (max 3);
//    gives up after 6 hours.
//  * editing agent: resumes a run that stalled (worker crashed mid-pass).
//  * delivery: sends the email once both are final, retrying a failed send.
// Scheduled functions cannot be called over HTTP in production.
import { env, db, out, kick, pollDesign, nudgeDesign, deliverIfReady } from "./_agents.mjs";

const HOUR = 3600 * 1000;

async function fetchCapped(url, max = 100 * 1024 * 1024) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 120000);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`download ${res.status}`);
    const len = Number(res.headers.get("content-length") || 0);
    if (len > max) throw new Error(`file too large (${len} bytes)`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > max) throw new Error("file too large");
    return { buf, type: res.headers.get("content-type") || "application/octet-stream" };
  } finally { clearTimeout(t); }
}

export default async () => {
  if (env("AGENTS_ENABLED", "true") === "false") return new Response("disabled");
  const since = new Date(Date.now() - 72 * HOUR).toISOString();
  const jobs = await db.get("ai_jobs", `email_sent_at=is.null&created_at=gte.${since}&select=*&order=created_at.asc&limit=20`);
  for (const job of jobs) {
    const set = (row) => db.patch("ai_jobs", `id=eq.${job.id}`, row);
    try {
      // ---- design agent
      if (job.design_status === "running" && job.manus_task_id) {
        const age = Date.now() - new Date(job.created_at).getTime();
        const r = await pollDesign(job.manus_task_id);
        if (r.state === "done") {
          const saved = [];
          for (const f of r.files) {
            const safe = f.name.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 100);
            try { const { buf, type } = await fetchCapped(f.url); await out.upload(`${job.ref}/couverture/${safe}`, buf, type); saved.push({ file: `${job.ref}/couverture/${safe}`, name: f.name, bytes: buf.length }); }
            catch (e) { console.error("design file", f.name, e.message); }
          }
          await set({ design_status: saved.length ? "done" : "failed", design_outputs: saved, design_message: r.message || null, design_error: saved.length ? null : "La tâche Manus s'est terminée sans fichier téléchargeable." });
        } else if (r.state === "waiting") {
          if (job.design_nudges < 3) { await nudgeDesign(job.manus_task_id); await set({ design_nudges: job.design_nudges + 1 }); }
          else await set({ design_status: "failed", design_error: "La tâche Manus attend une réponse : ouvrez-la dans Manus pour la terminer." });
        } else if (r.state === "failed") await set({ design_status: "failed", design_error: r.error });
        else if (age > 6 * HOUR) await set({ design_status: "failed", design_error: "Délai de 6 h dépassé pour la couverture : ouvrez la tâche dans Manus." });
      }
      // ---- editing agent: resume a stalled run (no progress for 20 minutes)
      if ((job.edit_status === "running" || job.edit_status === "pending") && Date.now() - new Date(job.updated_at).getTime() > 20 * 60 * 1000) {
        await kick(job.id);
      }
      // ---- delivery
      await deliverIfReady(job.id);
    } catch (e) { console.error("poll job", job.id, e.message); }
  }
  return new Response("ok");
};

export const config = { schedule: "*/10 * * * *" };
