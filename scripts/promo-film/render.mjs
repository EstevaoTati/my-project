#!/usr/bin/env node
// Renders scripts/promo-film/film.html to MP4, frame by frame (deterministic).
//   node scripts/promo-film/render.mjs                 → fr, 16:9
//   LANG_FILM=en FMT=9x16 node scripts/promo-film/render.mjs
//   FPS=25 OUT=/path/film.mp4 PREVIEW=1 (renders every 10th second only)
// Needs ffmpeg and Playwright (Chromium). Uses the site's own media/, assets/,
// content.js and data/catalog.js — run from anywhere.
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { chromium } = createRequire(import.meta.url)("playwright");
const LANG = process.env.LANG_FILM === "en" ? "en" : "fr";
const FMT = process.env.FMT === "9x16" ? "9x16" : "16x9";
const FPS = +(process.env.FPS || 25);
const OUTDIR = join(ROOT, "dist");
mkdirSync(OUTDIR, { recursive: true });
const OUT = process.env.OUT || join(OUTDIR, `les-elites-journey-${LANG}-${FMT}.mp4`);

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".jpg": "image/jpeg", ".png": "image/png", ".mp4": "video/mp4", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const p = join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(ROOT) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  const buf = readFileSync(p);
  const range = req.headers.range && /bytes=(\d+)-(\d*)/.exec(req.headers.range);
  if (range) { const a = +range[1], b = range[2] ? +range[2] : buf.length - 1; res.writeHead(206, { "content-type": TYPES[extname(p)] || "application/octet-stream", "content-range": `bytes ${a}-${b}/${buf.length}`, "accept-ranges": "bytes", "content-length": b - a + 1 }); return res.end(buf.subarray(a, b + 1)); }
  res.writeHead(200, { "content-type": TYPES[extname(p)] || "application/octet-stream", "accept-ranges": "bytes" }); res.end(buf);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const [W, H] = FMT === "9x16" ? [1080, 1920] : [1920, 1080];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const errs = []; page.on("pageerror", (e) => errs.push(e.message));
await page.goto(`${base}/scripts/promo-film/film.html?lang=${LANG}&fmt=${FMT}`);
await page.evaluate(() => window.READY);
if (errs.length) { console.error(errs); process.exit(1); }
const TOTAL = await page.evaluate(() => window.TOTAL);

if (process.env.PREVIEW) {
  for (const s of (process.env.PREVIEW_AT || "1.5,4,6,8.4,10.6,13.4,17,20.2,27.6,33,37,40,44,48.5,52,55.2,57,60").split(",").map(Number)) {
    await page.evaluate((t) => window.renderAt(t), s);
    await page.screenshot({ path: join(OUTDIR, `preview-${LANG}-${FMT}-${String(s).padStart(2, "0")}.jpg`), type: "jpeg", quality: 80 });
  }
  console.log("previews in", OUTDIR); await browser.close(); server.close(); process.exit(0);
}

// Soundtrack: synthesized here, royalty-free, locked to the picture —
// a pad (A minor add9), a soft pulse on the 100 bpm beat from the book scene
// on, a riser into every cut, a low hit on every cut and a final hit on the
// logo. Swap for a licensed track with AUDIO=/path/to/track.mp3.
const BOUNDS = await page.evaluate(() => window.BOUNDS);
function score(file) {
  const SR = 48000, n = Math.ceil(TOTAL * SR), L = new Float32Array(n), R = new Float32Array(n);
  const chord = [110, 164.81, 220, 261.63, 329.63, 493.88];
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let pad = 0; chord.forEach((f, k) => { pad += Math.sin(2 * Math.PI * f * t + k) * (0.5 + 0.5 * Math.sin(2 * Math.PI * (0.05 + k * 0.013) * t + k)) / (1 + k * 0.4); });
    pad *= 0.05 * Math.min(1, t / 3);
    // pulse: a soft sine kick on every beat once the book opens, out before the final card
    let kick = 0;
    if (t > 7.2 && t < 58.6) { const bt = (t - 7.2) % 0.6, f = 48 + 90 * Math.exp(-bt * 40); kick = Math.sin(2 * Math.PI * f * bt) * Math.exp(-bt * 9) * 0.32 * (t > 46 && t < 54.4 ? 1.15 : 1); }
    // risers + hits on cuts
    let rise = 0, hit = 0;
    for (const b of BOUNDS) {
      const d = b - t;
      if (d > 0 && d < 1.2) { lp += (rnd() - lp) * (0.02 + 0.25 * (1 - d / 1.2)); rise += lp * Math.pow(1 - d / 1.2, 2) * 0.22; }
      const h = t - b; if (h >= 0 && h < 2) hit += Math.sin(2 * Math.PI * (38 + 40 * Math.exp(-h * 12)) * h) * Math.exp(-h * 3) * 0.42 + rnd() * Math.exp(-h * 30) * 0.08;
    }
    const fh = t - 58.6; if (fh >= 0) hit += (Math.sin(2 * Math.PI * 55 * fh) * 0.4 + Math.sin(2 * Math.PI * 440 * fh) * 0.07 + Math.sin(2 * Math.PI * 659.25 * fh) * 0.05) * Math.exp(-fh * 0.9);
    const out = Math.min(1, (TOTAL - t) / 3.5);
    const m = (kick + hit) * out, sp = Math.sin(t * 0.7) * 0.3;
    L[i] = Math.tanh((pad * (1 + sp) + rise * (1 - sp) + m) * 1.1) * 0.85;
    R[i] = Math.tanh((pad * (1 - sp) + rise * (1 + sp) + m) * 1.1) * 0.85;
  }
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { buf.writeInt16LE(Math.round(L[i] * 32767), 44 + i * 4); buf.writeInt16LE(Math.round(R[i] * 32767), 46 + i * 4); }
  writeFileSync(file, buf);
}
const WAV = join(OUTDIR, `_score-${LANG}-${FMT}.wav`);
if (!process.env.AUDIO) score(WAV);
const ff = spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-i", "-", "-i", process.env.AUDIO || WAV,
  "-filter_complex", `[1:a]aecho=0.8:0.6:120|240:0.22|0.12,afade=t=in:d=1.5,afade=t=out:st=${TOTAL - 3}:d=3,alimiter=limit=0.95[a]`,
  "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p", "-r", String(FPS),
  "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", OUT], { stdio: ["pipe", "inherit", "inherit"] });

const N = Math.round(TOTAL * FPS);
const t0 = Date.now();
for (let f = 0; f < N; f++) {
  await page.evaluate((t) => window.renderAt(t), f / FPS);
  const jpg = await page.screenshot({ type: "jpeg", quality: 92 });
  if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once("drain", r));
  if (f % (FPS * 5) === 0) process.stdout.write(`\r${Math.round(f / N * 100)}%  `);
}
ff.stdin.end();
await new Promise((r) => ff.on("close", r));
await browser.close(); server.close();
console.log(`\n✓ ${OUT}  (${N} frames, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
if (errs.length) { console.error("page errors:", errs); process.exit(1); }
