#!/usr/bin/env node
// Keeps the Content-Security-Policy in netlify.toml free of 'unsafe-inline'
// for scripts: every inline <script> in a served page is allowed by its exact
// SHA-256 hash, nothing else is. Inline event handlers (onclick=…) are refused.
//   node scripts/csp.mjs --check   (security gate; exit 1 on drift)
//   node scripts/csp.mjs --write   (after changing an inline script)
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = /^(scripts|docs|dist|node_modules|supabase|netlify|\.github|raw)(\/|$)/;
function pages(dir = ROOT, acc = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n), rel = relative(ROOT, p);
    if (SKIP.test(rel) || n.startsWith(".")) continue;
    if (statSync(p).isDirectory()) pages(p, acc); else if (n.endsWith(".html")) acc.push(p);
  }
  return acc;
}
export function inlineHashes() {
  const hashes = new Set(), handlers = [];
  for (const f of pages()) {
    const html = readFileSync(f, "utf8");
    for (const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
      if (/\ssrc\s*=/.test(m[0].slice(0, m[0].indexOf(">")))) continue;
      hashes.add("'sha256-" + createHash("sha256").update(m[1], "utf8").digest("base64") + "'");
    }
    for (const m of html.matchAll(/\son[a-z]+\s*=\s*["']/gi)) handlers.push(`${relative(ROOT, f)}: ${m[0].trim()}`);
    if (/href\s*=\s*["']\s*javascript:/i.test(html)) handlers.push(`${relative(ROOT, f)}: javascript: URL`);
  }
  return { hashes: [...hashes].sort(), handlers };
}
export function expectedScriptSrc() { return ["'self'", ...inlineHashes().hashes].join(" "); }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const toml = join(ROOT, "netlify.toml");
  const src = readFileSync(toml, "utf8");
  const { handlers } = inlineHashes();
  const want = expectedScriptSrc();
  const m = /script-src ([^;]+);/.exec(src);
  if (!m) { console.error("csp: no script-src in netlify.toml"); process.exit(1); }
  if (process.argv.includes("--write")) {
    writeFileSync(toml, src.replace(m[0], `script-src ${want};`));
    console.log("csp: script-src updated");
  } else {
    let bad = 0;
    if (m[1].trim() !== want) { console.error(`csp: script-src out of date\n  have: ${m[1].trim()}\n  want: ${want}\n  run: node scripts/csp.mjs --write`); bad++; }
    if (/unsafe-inline|unsafe-eval/.test(m[1])) { console.error("csp: script-src allows unsafe-inline/unsafe-eval"); bad++; }
    if (handlers.length) { console.error("csp: inline event handlers are not allowed:\n  " + handlers.join("\n  ")); bad++; }
    if (bad) process.exit(1);
    console.log(`csp: ok (${want.split(" ").length - 1} inline script hash(es), no inline handler)`);
  }
}
