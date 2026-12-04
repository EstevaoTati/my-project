#!/usr/bin/env node
// Security gate — the Netlify build command (netlify.toml [build] command), so
// a deploy cannot go out when a critical security requirement fails. Offline,
// dependency-free, ~1 s. Also run by CI (.github/workflows/les-elites-security.yml).
//   1. secret scan of every tracked text file
//   2. security unit + adversarial suite (scripts/security-test.mjs)
//   3. CSP: script-src hashes match the served inline scripts, no unsafe-inline
//   4. generated pages are up to date (no hand edit bypassing the build)
//   5. configuration posture of netlify.toml / _redirects
// Never bypassed silently: there is no skip flag. To ship despite a finding,
// fix it or change this file in a reviewed commit.
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const results = [];
const step = (name, fn) => { const t = Date.now(); let problems; try { problems = fn() || []; } catch (e) { problems = [String(e.stderr || e.stdout || e.message).trim().split("\n").slice(-8).join("\n")]; } results.push({ name, problems, ms: Date.now() - t }); };

// ---- 1. secrets
const SECRET_PATTERNS = [
  ["Supabase secret key", /\bsb_secret_[A-Za-z0-9_-]{20,}/],
  ["Supabase JWT (service_role/anon)", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/],
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["OpenAI-style key", /\bsk-(proj-)?[A-Za-z0-9]{32,}/],
  ["Resend API key", /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["GitHub token", /\b(ghp|gho|ghs|ghu)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ["Slack token", /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["private key", /-----BEGIN (RSA |EC |OPENSSH |DSA |)PRIVATE KEY-----/],
  ["hard-coded credential", /\b(password|passwd|api[_-]?key|secret|token)\s*[:=]\s*["'][A-Za-z0-9+/_\-]{24,}["']/i],
];
const TEXT = /\.(m?js|cjs|json|toml|html|css|md|txt|sql|sh|ya?ml|py|env|example|svg|xml)$|^(_headers|_redirects|\.gitignore)$/i;
step("secret scan", () => {
  let files;
  try { files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean); }
  catch { files = []; (function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n); if (/node_modules|\.git$/.test(p)) continue; statSync(p).isDirectory() ? walk(p) : files.push(relative(ROOT, p)); } })(ROOT); }
  const found = [];
  for (const f of files) {
    if (!TEXT.test(f.split("/").pop()) || /package-lock\.json$/.test(f) || !existsSync(join(ROOT, f))) continue;
    const s = readFileSync(join(ROOT, f), "utf8");
    if (s.length > 5e6) continue;
    for (const [what, re] of SECRET_PATTERNS) { const m = re.exec(s); if (m) found.push(`${f}:${s.slice(0, m.index).split("\n").length} ${what} (${m[0].slice(0, 6)}…)`); }
    if (/(^|\/)\.env(\.|$)/.test(f) && !/\.example$/.test(f)) found.push(`${f}: .env file is tracked`);
  }
  return found;
});

// ---- 2-4. suites
const node = (args) => execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SECURITY_SECRET: "gate-ephemeral-" + Date.now() + "-0123456789abcdef" } });
step("security unit + adversarial tests", () => { node(["scripts/security-test.mjs"]); });
step("CSP hashes / no inline handlers", () => { node(["scripts/csp.mjs", "--check"]); });
step("generated pages up to date", () => { const o = node(["scripts/build-pages.mjs", "--check"]); return /up to date/.test(o) ? [] : [o.trim()]; });

// ---- 5. configuration posture
step("configuration posture", () => {
  const p = [];
  const toml = readFileSync(join(ROOT, "netlify.toml"), "utf8");
  const csp = (/Content-Security-Policy = "([^"]+)"/.exec(toml) || [])[1] || "";
  const need = { "default-src": "'self'", "object-src": "'none'", "frame-ancestors": "'none'", "base-uri": "'self'", "form-action": "'self'" };
  for (const [d, v] of Object.entries(need)) if (!new RegExp(`(^|; )${d} [^;]*${v.replace(/'/g, "'")}`).test(csp)) p.push(`CSP: ${d} must include ${v}`);
  if (/unsafe-eval/.test(csp)) p.push("CSP allows unsafe-eval");
  if (/script-src[^;]*(\*|https?:)(?=[ ;])/.test(csp)) p.push("CSP script-src allows a whole scheme or wildcard");
  for (const h of ["Strict-Transport-Security", "X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Permissions-Policy"]) if (!new RegExp(`\\b${h} = `).test(toml)) p.push(`missing header ${h}`);
  if (!/command = "node scripts\/security-gate\.mjs"/.test(toml)) p.push("the Netlify build command no longer runs this gate");
  const redirects = existsSync(join(ROOT, "_redirects")) ? readFileSync(join(ROOT, "_redirects"), "utf8") : "";
  for (const path of ["/supabase/*", "/scripts/*", "/docs/*", "/netlify/*"]) if (!toml.includes(`from = "${path}"`) && !redirects.includes(path)) p.push(`${path} is not blocked from being served`);
  const fnDir = join(ROOT, "netlify/functions");
  for (const f of readdirSync(fnDir).filter((n) => /\.mjs$/.test(n) && !n.startsWith("_"))) {
    const s = readFileSync(join(fnDir, f), "utf8");
    if (/process\.env\.[A-Z_]+\s*\|\|\s*["'][A-Za-z0-9_-]{20,}["']/.test(s)) p.push(`${f}: secret-looking default value`);
    if (/\beval\(|new Function\(/.test(s)) p.push(`${f}: dynamic code execution`);
    if (/Access-Control-Allow-Origin["']?\s*:\s*["']\*/.test(s)) p.push(`${f}: wildcard CORS`);
  }
  return p;
});

let bad = 0;
for (const r of results) {
  console.log(`${r.problems.length ? "✗" : "✓"} ${r.name} (${r.ms} ms)`);
  for (const x of r.problems) console.log("    " + x.replace(/\n/g, "\n    "));
  bad += r.problems.length ? 1 : 0;
}
console.log(bad ? `\nsecurity gate FAILED (${bad} step(s)) — deploy blocked` : "\nsecurity gate passed");
process.exit(bad ? 1 : 0);
