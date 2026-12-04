// LES ÉLITES — background worker for the two AI agents (15-minute ceiling).
// Invoked by submit.mjs (and by itself / the poller to resume) with the
// shared AGENTS_SECRET. Idempotent: it reads the ai_jobs row and only does
// what is still pending, so a duplicate or resumed call never redoes work.
//
// 1. Design agent: starts the Manus task (the poller collects its files).
// 2. Editing agent: extracts the text, edits it chunk by chunk with Claude,
//    checkpointing every chunk to storage. Near the time limit it re-invokes
//    itself and the next run continues where this one stopped.
// 3. Delivers the email if both agents are already finished.
import {
  env, db, download, out, signedUrl, secretOk, kick, extractText, chunkText, wordCount,
  editChunk, editorialReport, buildDocx, startDesign, deliverIfReady, MAX_WORDS, EDIT_CONCURRENCY,
} from "./_agents.mjs";
import { flagInjection } from "./_security.mjs";

const BUDGET_MS = Number(env("AGENTS_BUDGET_MS", String(11 * 60 * 1000))); // headroom under Netlify's 15 min
const MAX_PASSES = 10;

export default async (req) => {
  const t0 = Date.now();
  if (req.method !== "POST" || !secretOk(req.headers.get("x-agents-secret"))) return new Response("forbidden", { status: 403 });
  if (env("AGENTS_ENABLED", "true") === "false") return new Response("disabled", { status: 200 });
  let jobId;
  try { jobId = (await req.json()).job; } catch { return new Response("bad", { status: 400 }); }
  if (!/^[0-9a-f-]{36}$/.test(String(jobId))) return new Response("bad", { status: 400 });

  const [job] = await db.get("ai_jobs", `id=eq.${jobId}&select=*`);
  if (!job) return new Response("no job", { status: 404 });
  const [sub] = await db.get("manuscript_submissions", `id=eq.${job.submission_id}&select=*`);
  const ext = sub.file_path.split(".").pop().toLowerCase();
  const meta = { title: sub.title, author: sub.name, genre: sub.genre, language: sub.language, summary: sub.summary || "", fileName: sub.file_name };
  const set = (row) => db.patch("ai_jobs", `id=eq.${jobId}`, row);

  // ---- 1. design agent (Manus) -------------------------------------------
  if (job.design_status === "pending") {
    if (!env("MANUS_API_KEY")) await set({ design_status: "skipped", design_error: "MANUS_API_KEY non configurée." });
    else {
      try {
        const url = await signedUrl("manuscripts", sub.file_path, 6 * 3600);
        const pages = Math.max(48, Math.round((Number(String(sub.length || "").match(/\d[\d\s]*/)?.[0]?.replace(/\s/g, "")) || 60000) / 280));
        const { taskId, taskUrl } = await startDesign(meta, url, pages);
        await set({ design_status: "running", manus_task_id: taskId, manus_task_url: taskUrl });
      } catch (e) { await set({ design_status: "failed", design_error: e.message.slice(0, 500) }); }
    }
  }

  // ---- 2. editing agent (Claude) -----------------------------------------
  try {
    let state = (await db.get("ai_jobs", `id=eq.${jobId}&select=edit_status,edit_outputs`))[0];
    const work = (n) => `${sub.ref}/work/${n}`;
    if (state.edit_status === "pending") {
      if (!env("ANTHROPIC_API_KEY")) { await set({ edit_status: "skipped", edit_error: "ANTHROPIC_API_KEY non configurée." }); }
      else {
        const text = await extractText(await download("manuscripts", sub.file_path), ext);
        if (text == null) await set({ edit_status: "skipped", edit_error: `Format .${ext} non lisible automatiquement : seuls DOCX et PDF sont corrigés par l'agent. Demandez un DOCX à l'auteur.` });
        else if (!text.trim()) await set({ edit_status: "failed", edit_error: "Aucun texte extrait (PDF scanné ?). Demandez un DOCX à l'auteur." });
        else if (wordCount(text) > MAX_WORDS) await set({ edit_status: "skipped", edit_error: `Manuscrit de ${wordCount(text)} mots, au-delà de la limite automatique (${MAX_WORDS}).` });
        else {
          const chunks = chunkText(text);
          await out.upload(work("source.json"), Buffer.from(JSON.stringify(chunks)), "application/json");
          await set({ edit_status: "running", edit_total: chunks.length, edit_done: 0, edit_outputs: { done: [], passes: 0, words: wordCount(text), injection: flagInjection(text).flagged } });
        }
      }
      state = (await db.get("ai_jobs", `id=eq.${jobId}&select=edit_status,edit_outputs`))[0];
    }

    if (state.edit_status === "running") {
      const chunks = JSON.parse((await out.download(work("source.json"))).toString("utf8"));
      const prog = { ...state.edit_outputs, passes: (state.edit_outputs.passes || 0) + 1 };
      const done = new Set(prog.done || []);
      const todo = chunks.map((_, i) => i).filter((i) => !done.has(i));
      // Count the pass before any work, so a run that makes no progress still
      // moves toward MAX_PASSES instead of re-kicking itself forever.
      await set({ edit_outputs: { ...prog, done: [...done] } });
      // Bounded-concurrency pool; stop starting new chunks near the budget,
      // but every run edits at least one chunk per worker (guaranteed progress).
      let next = 0;
      const worker = async () => {
        let mine = 0;
        while (next < todo.length && (mine++ === 0 || Date.now() - t0 < BUDGET_MS)) {
          const i = todo[next++];
          let r;
          try { r = await editChunk(chunks[i], meta, i, chunks.length); }
          catch (e) { r = { edited_text: chunks[i], changes: [], notes: `Extrait ${i + 1} non corrigé (${e.message.slice(0, 160)}) — original conservé, à relire.`, failed: true }; }
          await out.upload(work(`chunk-${i}.json`), Buffer.from(JSON.stringify(r)), "application/json");
          done.add(i);
          await set({ edit_done: done.size, edit_outputs: { ...prog, done: [...done] } });
        }
      };
      await Promise.all(Array.from({ length: Math.min(EDIT_CONCURRENCY, todo.length) }, worker));

      if (done.size < chunks.length) {
        if (prog.passes >= MAX_PASSES) await set({ edit_status: "failed", edit_error: `Correction interrompue après ${MAX_PASSES} passes (${done.size}/${chunks.length} extraits).` });
        else { await kick(jobId); return new Response("continuing", { status: 202 }); }
      } else {
        // Assemble the edited manuscript and the editorial report.
        const results = [];
        for (let i = 0; i < chunks.length; i++) results.push(JSON.parse((await out.download(work(`chunk-${i}.json`))).toString("utf8")));
        const edited = results.map((r) => r.edited_text).join("\n\n");
        const changes = results.flatMap((r, i) => r.changes.map((c) => ({ ...c, part: i + 1 })));
        const flagged = results.filter((r) => r.failed || r.refused || r.shortened).length;
        const stats = { words: prog.words, chunks: chunks.length, changes: changes.length, flagged, injection: !!prog.injection };
        const report = await editorialReport(meta, results.map((r) => r.notes), chunks[0].slice(0, 12000), stats);
        const changeLines = changes.slice(0, 400).map((c) => `[Extrait ${c.part} · ${c.kind}] « ${c.before} » → « ${c.after} » — ${c.reason}`).join("\n\n");
        const docx = await buildDocx({ title: sub.title, subtitle: `${sub.name} — version corrigée par l'agent éditorial (à relire)`, sections: [{ text: edited }] });
        const rep = await buildDocx({ title: `Rapport éditorial — ${sub.title}`, subtitle: `${sub.name} · réf. ${sub.ref} · ${stats.words} mots · ${stats.changes} corrections significatives`, sections: [{ text: report }, { heading: "Corrections significatives (extrait)", text: changeLines || "Aucune." }] });
        const base = sub.ref + "/edition";
        await out.upload(`${base}/manuscrit-corrige.docx`, docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        await out.upload(`${base}/rapport-editorial.docx`, rep, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        await set({ edit_status: "done", edit_outputs: { docx: `${base}/manuscrit-corrige.docx`, report: `${base}/rapport-editorial.docx`, stats } });
      }
    }
  } catch (e) {
    console.error("edit agent", jobId, e.message);
    await set({ edit_status: "failed", edit_error: e.message.slice(0, 500) });
  }

  // ---- 3. deliver if both are finished -----------------------------------
  try { await deliverIfReady(jobId); } catch (e) { console.error("deliver", jobId, e.message); }
  return new Response("ok", { status: 200 });
};
