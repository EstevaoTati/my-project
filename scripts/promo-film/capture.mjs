#!/usr/bin/env node
// Records the REAL site for the film's "experience" segment:
//   dist/site-desktop.mp4  — the 7-chapter journey, scrolled (1440×900)
//   dist/site-phone.mp4    — the 6-step submission on a phone (390×844 @2x)
// LANG_FILM=en records the site in English → dist/site-*-en.mp4
// Frame-stepped like render.mjs (scroll position = f(time)), so the motion is
// smooth and repeatable. Nothing is mocked: it is the site as deployed.
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { chromium, devices } = createRequire(import.meta.url)("playwright");
const OUT = join(ROOT, "dist"); mkdirSync(OUT, { recursive: true });
const FPS = 25;
const LANG = process.env.LANG_FILM === "en" ? "en" : "fr", SFX = LANG === "en" ? "-en" : "";
const EN = LANG === "en";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".jpg": "image/jpeg", ".png": "image/png", ".mp4": "video/mp4", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/api/")) { res.writeHead(404); return res.end("{}"); }
  const p = join(ROOT, decodeURIComponent(u.pathname));
  if (!p.startsWith(ROOT) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  const buf = readFileSync(p);
  const range = req.headers.range && /bytes=(\d+)-(\d*)/.exec(req.headers.range);
  if (range) { const a = +range[1], b = range[2] ? +range[2] : buf.length - 1; res.writeHead(206, { "content-type": TYPES[extname(p)] || "application/octet-stream", "content-range": `bytes ${a}-${b}/${buf.length}`, "accept-ranges": "bytes", "content-length": b - a + 1 }); return res.end(buf.subarray(a, b + 1)); }
  res.writeHead(200, { "content-type": TYPES[extname(p)] || "application/octet-stream" }); res.end(buf);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const enc = (file, w, h) => spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-i", "-", "-vf", `scale=${w}:${h}:flags=lanczos`, "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(OUT, file)], { stdio: ["pipe", "inherit", "inherit"] });
const push = async (ff, buf) => { if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r)); };
const done = (ff) => new Promise((r) => { ff.on("close", r); ff.stdin.end(); });
const smooth = (x) => x * x * (3 - 2 * x);

// ---------- desktop: the journey, scrolled at a steady, cinematic pace
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((l) => { try { localStorage.setItem("le.lang", l); } catch (e) {} }, LANG);
  const p = await ctx.newPage();
  await p.goto(BASE + "/index.html"); await p.waitForTimeout(1500);
  // Waypoints (chapter, progress): the moments worth showing, in order.
  const way = [["eveil", 0.02], ["eveil", 0.55], ["maison", 0.3], ["maison", 0.85], ["piliers", 0.15], ["piliers", 0.6], ["lectorat", 0.7], ["bibliotheque", 0.3], ["bibliotheque", 0.85], ["atelier", 0.2], ["atelier", 0.55], ["atelier", 0.97], ["recit", 0.6]];
  const ys = await p.evaluate((way) => way.map(([id, f]) => { const c = document.getElementById(id); return c.getBoundingClientRect().top + scrollY + (c.offsetHeight - innerHeight) * f; }), way);
  const SECS = 16, N = SECS * FPS, ff = enc(`site-desktop${SFX}.mp4`, 1440, 900);
  for (let i = 0; i < N; i++) {
    const x = i / N * (ys.length - 1), k = Math.floor(x), y = ys[k] + (ys[Math.min(k + 1, ys.length - 1)] - ys[k]) * smooth(x - k);
    await p.evaluate((y) => scrollTo(0, y), y);
    await p.waitForTimeout(45);
    await push(ff, await p.screenshot({ type: "jpeg", quality: 92 }));
  }
  await done(ff); await ctx.close(); console.log(`✓ site-desktop${SFX}.mp4`);
}

// ---------- phone: the 6-step submission, filled in step by step
{
  const ctx = await browser.newContext({ ...devices["iPhone 13"] });
  await ctx.addInitScript((l) => { try { localStorage.setItem("le.lang", l); } catch (e) {} }, LANG);
  const p = await ctx.newPage();
  await p.goto(BASE + "/manuscrit.html"); await p.waitForTimeout(1200);
  const formTop = await p.evaluate(() => document.getElementById("msForm").getBoundingClientRect().top + scrollY - 70);
  await p.evaluate((y) => scrollTo(0, y), formTop);
  const docx = Buffer.from("PK demo");
  // Each action fires at its time (s); between actions the frames simply run.
  const T = [
    [0.6, () => p.fill("#msForm [name=name]", EN ? "Author" : "Auteur")], [1.0, () => p.fill("#msForm [name=email]", EN ? "author@example.com" : "auteur@exemple.com")], [1.4, () => p.fill("#msForm [name=country]", "France")], [1.6, () => p.selectOption("#msForm [name=comm_lang]", LANG)],
    [2.0, () => p.click("#msForm [data-next]")],
    [2.6, () => p.fill("#msForm [name=title]", EN ? "My First Book" : "Mon premier livre")], [3.0, () => p.fill("#msForm [name=genre]", EN ? "Essay" : "Essai")], [3.3, () => p.fill("#msForm [name=language]", EN ? "English" : "Français")], [3.6, () => p.fill("#msForm [name=summary]", EN ? "An essay on faith and intelligence." : "Un essai sur la foi et l’intelligence.")],
    [4.2, () => p.click("#msForm [data-next]")],
    [4.8, () => p.check('#msForm [name=services][value="correction"]')], [5.1, () => p.check('#msForm [name=services][value="couverture"]')],
    [5.6, () => p.click("#msForm [data-next]")],
    [6.2, () => p.setInputFiles("#msForm [name=file]", { name: EN ? "my-manuscript.docx" : "mon-manuscrit.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx })],
    [6.9, () => p.click("#msForm [data-next]")],
    [7.6, () => p.check("#msForm [name=authorized]")], [7.9, () => p.check("#msForm [name=consent]")],
  ];
  const SECS = 9.5, N = Math.round(SECS * FPS), ff = enc(`site-phone${SFX}.mp4`, 780, 1688);
  let next = 0;
  for (let i = 0; i < N; i++) {
    const t = i / FPS;
    while (next < T.length && T[next][0] <= t) { await T[next][1](); next++; await p.evaluate((y) => scrollTo(0, y), formTop); }
    await p.waitForTimeout(30);
    await push(ff, await p.screenshot({ type: "jpeg", quality: 92 }));
  }
  await done(ff); await ctx.close(); console.log(`✓ site-phone${SFX}.mp4`);
}
await browser.close(); server.close();
