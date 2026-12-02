/**
 * Does the published build run under its own security headers?
 *
 * Serves 242konnect-web with every header its netlify.toml sets for "/*" — the
 * Content-Security-Policy above all — and drives the app through its first
 * screens. Any CSP violation fails: a policy that blocks something the bundle
 * needs breaks the deployed site without failing anything else here, and the
 * browser reports it only in the console.
 *
 *   npm run build:web -- --output-dir ../242konnect-web
 *   node tools/verify-strict-csp.js
 *
 * Added with finding F-18 (2026-12-01), when script-src lost 'unsafe-inline'.
 */
const { chromium } = require("playwright");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(process.env.WEB_DIR || path.join(__dirname, "..", "..", "242konnect-web"));
const PORT = Number(process.env.PORT || 8973);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".ttf": "font/ttf", ".ico": "image/x-icon", ".svg": "image/svg+xml" };

// Every header of the "/*" block, read from the file Netlify reads.
const toml = fs.readFileSync(path.join(ROOT, "netlify.toml"), "utf8");
const block = toml.split(/\[\[headers\]\]/).slice(1).find((b) => /for\s*=\s*"\/\*"/.test(b)) || "";
const HEADERS = Object.fromEntries(
  [...block.matchAll(/^\s*([A-Za-z-]+)\s*=\s*"([^"]*)"\s*$/gm)].filter(([, k]) => k !== "for").map(([, k, v]) => [k, v])
);

let pass = 0;
const fails = [];
const check = async (label, fn) => {
  try {
    if (!(await fn())) throw new Error("assertion returned falsy");
    console.log("  ✓ " + label);
    pass++;
  } catch (e) {
    console.log("  ✗ " + label + " — " + String(e.message).split("\n")[0]);
    fails.push(label);
  }
};

const site = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ROOT, p === "/" ? "/index.html" : p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, HEADERS);
    return res.end();
  }
  res.writeHead(200, { ...HEADERS, "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((r) => site.listen(PORT, r));
  console.log(`serving ${ROOT} with:\n  Content-Security-Policy: ${HEADERS["Content-Security-Policy"]}\n`);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "fr-FR" });
  const violations = [];
  const errors = [];
  await page.exposeFunction("__reportViolation", (v) => violations.push(v));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) =>
      window.__reportViolation(`${e.violatedDirective} blocked ${e.blockedURI || "(inline)"}`)
    );
  });
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));

  await check("the policy is the strict one: scripts from the site only", async () =>
    /script-src 'self';/.test(HEADERS["Content-Security-Policy"] || ""));
  await check("the app renders under it", async () => {
    await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle" });
    await page.waitForSelector('[aria-label="Créer un compte"]', { timeout: 30000 });
    return true;
  });
  await check("sign-up screens render under it", async () => {
    await page.click('[aria-label="Créer un compte"]');
    await page.waitForSelector('[aria-label="Continuer"]', { timeout: 15000 });
    await page.click('[aria-label="Continuer"]');
    await page.waitForSelector('[aria-label="Nom complet"]', { timeout: 15000 });
    return true;
  });
  await check("an injected inline script does not run", async () => {
    const before = violations.length;
    const ran = await page.evaluate(async () => {
      window.__injected = false;
      const s = document.createElement("script");
      s.textContent = "window.__injected = true";
      document.body.appendChild(s);
      await new Promise((r) => setTimeout(r, 200));
      return window.__injected;
    });
    // Blocking it is the point: the reports it caused (the event and the
    // console line) are expected, and set aside. Nothing else may be blocked.
    const caused = violations.splice(before);
    return ran === false && caused.length > 0 && caused.every((v) => /script-src/.test(v));
  });
  await check("no other CSP violation", async () => {
    violations.forEach((v) => console.log("      " + v));
    return violations.length === 0;
  });
  await check("no page errors", async () => {
    errors.forEach((e) => console.log("      " + e));
    return errors.length === 0;
  });

  console.log(`\n${pass} passed, ${fails.length} failed`);
  await browser.close();
  site.close();
  process.exit(fails.length ? 1 : 0);
})();
