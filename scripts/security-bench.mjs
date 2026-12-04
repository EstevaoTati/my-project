#!/usr/bin/env node
// CPU cost of the security engine's steps (no network). Round trips to
// Postgres are counted separately in docs/security.md §performance.
//   node scripts/security-bench.mjs
process.env.SECURITY_SECRET ||= "bench-secret-0123456789abcdef0123456789";
const S = await import("../netlify/functions/_security.mjs");
const W = await import("../netlify/functions/security-watch.mjs");
const time = (label, n, fn) => { fn(); const t = process.hrtime.bigint(); for (let i = 0; i < n; i++) fn(); const us = Number(process.hrtime.bigint() - t) / 1e3 / n; console.log(`${label.padEnd(46)} ${us < 1000 ? us.toFixed(1) + " µs" : (us / 1000).toFixed(1) + " ms"}`); };
const body = { kind: "contact", name: "Visiteur", email: "v@example.org", message: "Bonjour ".repeat(400), consent: true, extra: 1 };
const schema = { kind: { type: "ignore" }, name: { max: 120, required: true }, email: { type: "email", required: true }, message: { max: 4000, required: true, multiline: true }, consent: { type: "true" } };
const req = new Request("https://x", { headers: { "x-nf-client-connection-ip": "203.0.113.4" } });
time("ipKey (HMAC pseudonym)", 20000, () => S.ipKey(req));
time("validate contact form (3.2 KB message)", 20000, () => S.validate(body, schema));
time("riskScore + tier", 200000, () => S.riskTier(S.riskScore({ validation_failed: 3, rate_limited: 2 })));
time("pow.issue", 20000, () => S.pow.issue("a".repeat(40)));
const ch = S.pow.issue("a".repeat(40), 8), sol = S.solvePow(ch.token, 8);
time("pow.verify", 20000, () => S.pow.verify(ch.token, sol, "a".repeat(40)));
const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(20 * 1024 * 1024 - 20, 0x41), Buffer.from("\n%%EOF")]);
time("inspectFile 20 MB PDF (full active-content scan)", 5, () => S.inspectFile(pdf, "pdf"));
const n = 400, parts = [], cds = []; let off = 0;
for (let i = 0; i < n; i++) { const name = Buffer.from(i === 0 ? "[Content_Types].xml" : i === 1 ? "word/document.xml" : `word/media/i${i}.png`); const d = Buffer.alloc(50000, i); const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(name.length, 26); const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42); parts.push(lh, name, d); cds.push(c, name); off += 30 + name.length + d.length; }
const cd = Buffer.concat(cds), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(n, 8); e.writeUInt16LE(n, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
const docx = Buffer.concat([...parts, cd, e]);
time(`inspectFile ${(docx.length / 1048576).toFixed(0)} MB DOCX, ${n} entries`, 50, () => S.inspectFile(docx, "docx"));
time("flagInjection on 10 KB of prose", 2000, () => S.flagInjection("La foi éclaire l'intelligence. ".repeat(330)));
const rows = []; const h0 = Math.floor(Date.now() / 3600e3) * 3600e3;
for (let h = 1; h <= 168; h++) for (const m of ["manuscripts", "contacts", "event:validation_failed", "event:rate_limited", "event:file_rejected"]) rows.push({ hour: new Date(h0 - h * 3600e3).toISOString(), metric: m, n: h % 7 });
time("detectAnomalies (5 metrics × 168 h)", 500, () => W.detectAnomalies(rows));
