# 2026-12-31 — A simple, editorial site; every service written out in full

## Objective

The founder asked for a site as simple and professional as the best AI
companies' sites, with every service developed in detail, **no icons**, and
open to everyone.

## Decisions

1. **Editorial design system** (`site.css`): ivory paper, near-black ink, a
   serif for headlines (Source Serif 4), Inter for text, JetBrains Mono for
   labels, gold kept as the brand accent. No video background, no HUD
   effects, no icons, no third-party scripts. Inspired by the genre, not a
   copy of anyone: our own words, logo and structure.
2. **A page per service** (`/services/<slug>`): what we do, deliverables,
   method, use cases, technologies, security, FAQ — in French and English.
   The home page also writes every service out (description and six
   capabilities), plus training and incubation, an "About" section and the
   method in detail.
3. **A generator, not copy-paste** (`scripts/site/build.mjs`): header, footer,
   service pages, legal pages, `security.txt` and `sitemap.xml` are generated
   from `scripts/site/content.mjs` and `legal.mjs` and committed as static
   files. The site stays buildless for Netlify; `--check` fails CI on drift.
4. **Retired:** `script.js`, `styles.css` (no page loads them) and GSAP from
   jsDelivr, which also removed the last third-party origin from the CSP.

## Not done in this change

`os.html` keeps its earlier dark style: its private console is injected after
the founder key is verified and shares that page's styles, so restyling it is
a separate change with its own test of the private view.

## Verification

`scripts/bi-harness/site-check.mjs`: every page at phone and desktop size,
every same-origin link and anchor, menus, language switch, service CTAs,
contact form → lead → WhatsApp, "accounts only for AI BI".
