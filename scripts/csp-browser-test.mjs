#!/usr/bin/env node
// Real-browser check of the production security headers:
//  1. every served page loads under the EXACT Content-Security-Policy of
//     netlify.toml (no 'unsafe-inline' for scripts) with zero violations;
//  2. the contact form completes the HTTP 428 proof-of-work challenge issued
//     by the real server code (forms.js solver ↔ _security.mjs verifier).
//   node scripts/csp-browser-test.mjs
import http from "node:http";
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { join, dirname, extname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = await import("playwright")); }

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
process.env.SECURITY_SECRET ||= "csp-browser-test-secret-0123456789abcdef";
const S = await import(join(ROOT, "netlify/functions/_security.mjs"));
let failed = 0;
const ok = (c, m) => { console.log((c ? "  ✓ " : "  ✗ ") + m); if (!c) failed++; };

// Headers for "/*" from netlify.toml, verbatim — except upgrade-insecure-requests,
// which would rewrite this plain-http localhost server's own URLs.
const toml = readFileSync(join(ROOT, "netlify.toml"), "utf8");
const block = /for = "\/\*"\s*\[headers\.values\]([\s\S]*?)(?=\[\[|$)/.exec(toml)[1];
const HEADERS = Object.fromEntries([...block.matchAll(/^\s*([A-Za-z-]+)\s*=\s*"(.*)"\s*$/gm)].map((m) => [m[1], m[2]]));
HEADERS["Content-Security-Policy"] = HEADERS["Content-Security-Policy"].replace(/;\s*upgrade-insecure-requests/, "");
delete HEADERS["Strict-Transport-Security"];
ok(!/script-src[^;]*unsafe-inline/.test(HEADERS["Content-Security-Policy"]), "production script-src has no 'unsafe-inline'");

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".mp4": "video/mp4", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  let f = join(ROOT, p);
  if (!existsSync(f) && existsSync(f + ".html")) f += ".html";
  if (!f.startsWith(ROOT) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404, HEADERS); return res.end(); }
  res.writeHead(200, { ...HEADERS, "content-type": TYPES[extname(f)] || "application/octet-stream" });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const SKIP = /^(scripts|docs|dist|node_modules|supabase|netlify|\.github|raw)(\/|$)/;
const pages = [];
(function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n), rel = relative(ROOT, p); if (SKIP.test(rel) || n.startsWith(".")) continue; if (statSync(p).isDirectory()) walk(p); else if (n.endsWith(".html")) pages.push("/" + rel); } })(ROOT);

const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort()); // offline: fonts etc.
await ctx.addInitScript(() => { window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || "inline"} ${e.sourceFile || ""}:${e.lineNumber}`)); });

console.log(`CSP enforced on ${pages.length} pages`);
let total = 0;
for (const path of pages) {
  const page = await ctx.newPage();
  const errs = []; page.on("pageerror", (e) => errs.push(e.message));
  await page.goto(BASE + path, { waitUntil: "load" });
  await page.waitForTimeout(150);
  const v = await page.evaluate(() => window.__csp);
  total += v.length;
  if (v.length || errs.length) ok(false, `${path}: ${[...v, ...errs].slice(0, 3).join(" | ")}`);
  await page.close();
}
ok(total === 0, `zero CSP violations and zero script errors across ${pages.length} pages`);
const inj = await ctx.newPage();
await inj.goto(BASE + "/contact.html");
const ran = await inj.evaluate(() => { const s = document.createElement("script"); s.textContent = "window.__pwned = 1"; document.body.appendChild(s); const i = document.createElement("img"); i.setAttribute("onerror", "window.__pwned2 = 1"); i.src = "x:"; document.body.appendChild(i); return new Promise((r) => setTimeout(() => r([window.__pwned, window.__pwned2]), 200)); });
ok(!ran[0] && !ran[1], "an injected inline script and an inline event handler are both blocked (XSS payloads inert)");
await inj.close();

console.log("contact form ↔ proof-of-work challenge");
const IPK = "browser-test-network-key-000000000000000";
const BITS = Number(process.env.SECURITY_POW_BITS || 14);
const seen = [];
const page = await ctx.newPage();
await page.route("**/api/submit", async (route) => {
  const body = JSON.parse(route.request().postData() || "{}");
  seen.push(body);
  if (!body.pow) return route.fulfill({ status: 428, contentType: "application/json", body: JSON.stringify({ error: "challenge", challenge: S.pow.issue(IPK, BITS) }) });
  const v = S.pow.verify(body.pow.token, body.pow.solution, IPK);
  return route.fulfill({ status: v.ok ? 200 : 428, contentType: "application/json", body: JSON.stringify(v.ok ? { ok: true, ref: "MSG-261204-ABCDEF" } : { error: "challenge", reason: v.reason }) });
});
await page.goto(BASE + "/contact.html");
await page.evaluate(() => {
  const f = document.getElementById("contactForm");
  f.querySelectorAll("input, textarea, select").forEach((el) => {
    if (el.name === "website" || el.type === "hidden" || el.type === "submit") return;
    if (el.type === "checkbox") el.checked = true;
    else if (el.type === "email") el.value = "visiteur@example.org";
    else if (el.tagName === "SELECT") { if (el.options.length > 1) el.selectedIndex = 1; }
    else el.value = el.name === "phone" ? "+242 06 000 0000" : "Test sécurité navigateur";
  });
});
const t0 = Date.now();
await page.locator("#contactForm [type=submit]").click();
// Poll from Node (no page-side eval): the solver may take seconds on a slow runner.
for (let i = 0; i < 240 && !/MSG-261204-ABCDEF/.test((await page.locator("#contactForm .form-status").textContent()) || ""); i++) await page.waitForTimeout(250);
const status = await page.locator("#contactForm .form-status").textContent();
ok(seen.length === 2 && !seen[0].pow && seen[1].pow?.solution, `browser solved the challenge and resent once (${seen.length} requests, ${Date.now() - t0} ms at ${BITS} bits)`);
ok(/MSG-261204-ABCDEF/.test(status || ""), `visitor sees the success message with the reference ("${(status || "").trim().slice(0, 80)}")`);

await browser.close(); server.close();
console.log(failed ? `\n${failed} check(s) FAILED` : "\nall browser security checks passed");
process.exit(failed ? 1 : 0);
