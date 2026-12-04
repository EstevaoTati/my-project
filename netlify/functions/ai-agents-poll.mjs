// LES ÉLITES — scheduled every 10 minutes. Moves the two agents forward:
//  * design agent: polls the Manus task; when finished, copies its files to
//    private storage; nudges a task that stopped to ask a question (max 3);
//    gives up after 6 hours.
//  * editing agent: resumes a run that stalled (worker crashed mid-pass).
//  * delivery: sends the email once both are final, retrying a failed send.
// Scheduled functions cannot be called over HTTP in production.
import { env, db, out, kick, pollDesign, nudgeDesign, deliverIfReady } from "./_agents.mjs";
import { safeFetch, acceptDeliverable } from "./_security.mjs";

const HOUR = 3600 * 1000;

// Manus returns file URLs. They are untrusted: a manuscript can carry a prompt
// injection that makes the design agent "attach" http://169.254.169.254/… or
// an internal address. safeFetch enforces https, public DNS answers only,
// re-validated redirects, a size cap and a timeout; MANUS_FILE_HOSTS (comma
// list) narrows it to Manus's own file hosts once they are known — every host
// actually used is recorded as an `egress` security event to make that easy.
// Test seam: the suite injects a DNS resolver here. Module state, not an env
// variable or a request field, so nothing outside the process can set it.
export const egressIO = {};
const fileHosts = () => env("MANUS_FILE_HOSTS").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
async function secEvent(kind, severity, detail) {
  console.log(JSON.stringify({ sec: 1, at: new Date().toISOString(), route: "ai-agents-poll", kind, severity, detail }));
  try { await db.insert("security_events", { route: "ai-agents-poll", kind, severity, detail }); } catch { /* 0004 not run */ }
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
            try {
              const { buf, host } = await safeFetch(f.url, { maxBytes: 100 * 1024 * 1024, allowHosts: fileHosts(), ...egressIO, onEgress: (h) => secEvent("egress", 0, { host: h, job: job.ref }) });
              const ok = acceptDeliverable(safe, buf);
              if (!ok.ok) { await secEvent("deliverable_rejected", 3, { reason: ok.reason, name: safe, host, job: job.ref }); continue; }
              await out.upload(`${job.ref}/couverture/${safe}`, buf, ok.type);
              saved.push({ file: `${job.ref}/couverture/${safe}`, name: safe, bytes: buf.length });
            } catch (e) {
              console.error("design file", safe, e.message);
              if (e.reason) await secEvent("egress_blocked", 3, { reason: e.reason, job: job.ref });
            }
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
