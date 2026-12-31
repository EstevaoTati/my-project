// Whole-site check against the harness server (node --import ./register.mjs server.mjs).
//
// For every public page, on a phone and on a desktop:
//   · no script error, no failed same-origin request, no sideways scroll;
//   · every same-origin link answers 200 and every #anchor exists on its page;
//   · every <button> is wired: menus open and close, the language switch
//     changes the language, the contact form records a lead and hands off.
// Screenshots go to SHOTS=<dir> when set.
//
//   node site-check.mjs            → prints PASS/FAIL lines, exits 1 on any FAIL
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
let pw;
try { pw = await import("playwright-core"); } catch { pw = require("playwright"); }
const { chromium } = pw;

const BASE = "http://127.0.0.1:4700";
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const SERVICES = ["research", "automation", "ai-architecture", "app-security", "ai-agents", "ai-security", "chatbots"];
const PAGES = ["/", ...SERVICES.map((s) => "/services/" + s), "/privacy", "/terms", "/security", "/account/login", "/account/signup", "/account/forgot", "/bi", "/os"];
const SIZES = { phone: { width: 390, height: 844, isMobile: true, hasTouch: true }, desktop: { width: 1440, height: 900 } };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const results = [];
const check = async (name, fn) => {
  try { const note = await fn(); results.push("PASS " + name + (note ? " — " + note : "")); }
  catch (e) { results.push("FAIL " + name + ": " + String(e.message).split("\n")[0]); }
};

async function open(size, path) {
  const vp = SIZES[size];
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch, deviceScaleFactor: 1 });
  // Fonts may be unreachable from a sandbox; that is not a site fault.
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
  const page = await ctx.newPage();
  page.problems = [];
  page.on("pageerror", (e) => page.problems.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.problems.push("console: " + m.text()); });
  page.on("response", (r) => {
    const u = new URL(r.url());
    // 401 from ?action=me is the normal signed-out answer.
    if (u.origin === BASE && r.status() >= 400 && !(r.status() === 401 && u.pathname.endsWith("/auth"))) page.problems.push(r.status() + " " + u.pathname);
  });
  // WhatsApp is outside the site (and outside this sandbox's network): a stub.
  await ctx.route(/^https:\/\/(wa\.me|api\.whatsapp\.com)\//, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<title>WhatsApp stub</title>" }));
  const res = await page.goto(BASE + path, { waitUntil: "load" });
  await settle(page);
  return { ctx, page, status: res.status() };
}

/** Loaded, and the page has decided what it shows (BI: product page or app). */
async function settle(page) {
  if (new URL(page.url()).pathname === "/bi") await page.waitForSelector("#biGate:not([hidden]), #biApp:not([hidden])", { timeout: 15000 });
  await page.waitForTimeout(400);
}

const sideways = (page) => page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));

// ---------------------------------------------------------------- pages --
const links = new Map();    // href -> first page seen on
for (const path of PAGES) {
  for (const size of Object.keys(SIZES)) {
    await check(`${size} ${path}`, async () => {
      const { ctx, page, status } = await open(size, path);
      assert.equal(status, 200, "HTTP " + status);
      const over = await sideways(page);
      assert.ok(over <= 1, "scrolls sideways by " + over + "px");
      // The shared header is laid out the same on every page: a page stylesheet
      // reusing one of its class names (bi.css once squeezed ".bar" to 100px
      // and centred the logo) must not reshape it.
      if (path !== "/os") {
        const hdr = await page.evaluate(() => {
          const bar = document.querySelector(".site-header .bar"), logo = document.querySelector(".site-header .brand");
          return bar && logo && { bar: Math.round(bar.getBoundingClientRect().width), logoX: Math.round(logo.getBoundingClientRect().x), vw: document.documentElement.clientWidth };
        });
        assert.ok(hdr, "no site header");
        const expectX = size === "desktop" ? Math.max(20, Math.round((hdr.vw - 1180) / 2)) : 20;
        assert.ok(hdr.bar >= Math.min(hdr.vw, 1180) - 40 - 2, "header bar is " + hdr.bar + "px wide");
        assert.ok(Math.abs(hdr.logoX - expectX) <= 2, "logo at x=" + hdr.logoX + ", expected " + expectX);
      }
      if (size === "desktop") {
        for (const href of await page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href")))) {
          if (!links.has(href)) links.set(href, path);
        }
      }
      if (path.startsWith("/account")) {
        const views = await page.$$eval("[data-view]", (vs) => vs.filter((v) => v.getClientRects().length).map((v) => v.dataset.view));
        assert.equal(views.length, 1, "account page shows " + views.length + " views: " + views.join(","));
        assert.equal(views[0], path.split("/")[2], "wrong view " + views[0]);
      }
      // Every image that is in the layout actually loaded.
      const broken = await page.$$eval("img", (is) => is.filter((i) => i.complete && i.naturalWidth === 0 && i.getClientRects().length).map((i) => i.getAttribute("src")));
      assert.deepEqual(broken, [], "broken images");
      // Scroll like a reader: every reveal-on-scroll block must end up visible.
      await page.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += Math.round(innerHeight * 0.33)) {
          scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 120));
        }
        scrollTo(0, 0);
      });
      await page.waitForTimeout(700);
      const unseen = await page.$$eval(".reveal", (els) => els.filter((e) => getComputedStyle(e).opacity === "0").length);
      assert.equal(unseen, 0, unseen + " blocks never appeared on scroll");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size}${path.replace(/\//g, "_") || "_home"}.png`, fullPage: true });
      assert.deepEqual(page.problems, [], page.problems.join(" | "));
      await ctx.close();
    });
  }
}

// ---------------------------------------------------------------- links --
await check("every same-origin link and anchor resolves", async () => {
  const bad = [];
  const ids = new Map();
  let n = 0;
  for (const [href, from] of links) {
    if (/^(mailto:|tel:|https?:\/\/(?!127\.0\.0\.1))/.test(href)) continue;
    const u = new URL(href, BASE + from);
    if (u.origin !== BASE) continue;
    n++;
    const r = await fetch(u.origin + u.pathname + u.search, { redirect: "follow" });
    if (r.status !== 200) { bad.push(`${href} (on ${from}) → ${r.status}`); continue; }
    if (u.hash && u.hash.length > 1) {
      if (!ids.has(u.pathname)) {
        const html = await r.text();
        ids.set(u.pathname, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
      }
      if (!ids.get(u.pathname).has(decodeURIComponent(u.hash.slice(1))) && !/^#p=/.test(u.hash)) bad.push(`${href} (on ${from}) → no #${u.hash.slice(1)}`);
    }
  }
  assert.deepEqual(bad, [], bad.join("; "));
  return n + " links";
});

// ------------------------------------------------------------- buttons --
await check("desktop: services menu opens, closes on Escape and outside click", async () => {
  const { ctx, page } = await open("desktop", "/");
  const btn = page.locator(".nav-drop > button");
  await btn.click();
  assert.equal(await btn.getAttribute("aria-expanded"), "true");
  assert.ok(await page.isVisible("#drop-services a[href='/services/ai-agents']"));
  await page.keyboard.press("Escape");
  assert.equal(await btn.getAttribute("aria-expanded"), "false");
  await btn.click();
  await page.mouse.click(5, 600);
  assert.equal(await btn.getAttribute("aria-expanded"), "false");
  await btn.click();
  await page.click("#drop-services a[href='/services/ai-agents']");
  await page.waitForURL(/\/services\/ai-agents$/);
  await ctx.close();
});

await check("phone: menu button opens and closes the menu, links work", async () => {
  const { ctx, page } = await open("phone", "/");
  const btn = page.locator(".menu-btn");
  assert.ok(await btn.isVisible(), "menu button hidden on a phone");
  await btn.click();
  assert.equal(await btn.getAttribute("aria-expanded"), "true");
  assert.ok(await page.isVisible("#mobile-menu"), "menu did not open");
  await page.click("#mobile-menu a[href='/services/chatbots']");
  await page.waitForURL(/\/services\/chatbots$/);
  await page.locator(".menu-btn").click();
  await page.locator(".menu-btn").click();
  assert.ok(!(await page.isVisible("#mobile-menu")), "menu did not close");
  await ctx.close();
});

await check("language switch: FR ⇄ EN on every kind of page, remembered", async () => {
  const { ctx, page } = await open("desktop", "/");
  const pages = ["/", "/services/ai-security", "/privacy", "/account/login", "/bi"];
  for (const p of pages) {
    await page.goto(BASE + p, { waitUntil: "load" }); await settle(page);
    await page.click(".site-header [data-lang=fr]");
    const fr = await page.$eval("h1", (e) => e.textContent.trim());
    assert.equal(await page.getAttribute("html", "lang"), "fr");
    await page.click(".site-header [data-lang=en]");
    const en = await page.$eval("h1", (e) => e.textContent.trim());
    assert.equal(await page.getAttribute("html", "lang"), "en");
    assert.notEqual(fr, en, p + ": h1 did not change language (" + fr + ")");
  }
  await page.reload({ waitUntil: "load" }); await settle(page);
  assert.equal(await page.getAttribute("html", "lang"), "en", "language not remembered");
  assert.deepEqual(page.problems, [], page.problems.join(" | "));
  await ctx.close();
  return pages.length + " pages";
});

await check("every service card and CTA leads somewhere real", async () => {
  const { ctx, page } = await open("desktop", "/");
  const cards = await page.$$eval("#services a[href]", (as) => as.map((a) => a.getAttribute("href")));
  for (const s of SERVICES) assert.ok(cards.includes("/services/" + s), "home has no card for " + s);
  for (const s of SERVICES) {
    await page.goto(BASE + "/services/" + s, { waitUntil: "load" });
    const cta = await page.$$eval("main a.btn", (as) => as.map((a) => a.getAttribute("href")));
    assert.ok(cta.some((h) => /topic=/.test(h)), s + ": no contact CTA carrying its topic");
    const topic = new URL(cta.find((h) => /topic=/.test(h)), BASE).searchParams.get("topic");
    await page.goto(BASE + "/?topic=" + topic + "#contact", { waitUntil: "load" });
    assert.equal(await page.$eval("#topic", (e) => e.value), topic, s + ": contact form did not preselect " + topic);
  }
  await ctx.close();
  return cards.length + " cards";
});

await check("contact form: validates, records the lead, hands off to WhatsApp", async () => {
  const { ctx, page } = await open("desktop", "/#contact");
  await page.click("#contactForm button[type=submit]");
  assert.match(await page.textContent("#formNote"), /\S/, "no message on an empty form");
  await page.waitForTimeout(3100);     // the lead function refuses bot-fast submissions
  await page.fill("#name", "Test Visitor");
  await page.fill("#email", "visitor@example.test");
  await page.selectOption("#topic", "ai-agents");
  await page.fill("#message", "We would like an AI agent for customer support.");
  const [lead, popup] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/functions/lead")),
    ctx.waitForEvent("page"),
    page.click("#contactForm button[type=submit]"),
  ]);
  assert.equal(lead.status(), 200, "lead not recorded: HTTP " + lead.status());
  await popup.waitForLoadState();
  assert.match(popup.url(), /^https:\/\/(wa\.me|api\.whatsapp\.com)\//);
  assert.match(decodeURIComponent(popup.url()), /Test Visitor/, "WhatsApp message lost the visitor's details");
  assert.ok(!(await page.$("#formNote a")), "showed the popup-blocked link although WhatsApp opened");
  await ctx.close();
});

await check("accounts belong to AI Business Intelligence only", async () => {
  const { ctx, page } = await open("desktop", "/");
  // The site itself needs no account: no sign-in in the header, menu or footer.
  const acct = await page.$$eval(".site-header a[href^='/account'], .mobile-menu a[href^='/account'], .site-footer a[href^='/account']", (as) => as.map((a) => a.getAttribute("href")));
  assert.deepEqual(acct, [], "site chrome links to accounts: " + acct.join(", "));
  await page.goto(BASE + "/bi", { waitUntil: "load" }); await settle(page);
  assert.ok(await page.isVisible("#biGate"), "signed-out visitor did not see the product page");
  assert.ok(!(await page.isVisible("#biApp")), "app visible while signed out");
  await page.click("#gateSignup");
  await page.waitForURL(/\/account\/signup\?next=%2Fbi/);
  assert.ok(await page.isVisible("#signupForm"));
  await ctx.close();
});

await browser.close();
for (const r of results) console.log(r);
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} SITE CHECKS PASSED`);
process.exit(failed ? 1 : 0);
