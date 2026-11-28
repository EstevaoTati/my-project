# LES ÉLITES — blue & white, administrative type, no progress rail, house inbox

**Date:** 2026-11-28 · founder decisions

## Decisions

1. **Colours: blue and white, no gold.**
   - The palette tokens in `styles.css` keep their old names (`--gold*` now hold the blues), so every rule follows.
   - Hard-coded gold `rgba()` values were converted to blue.
   - The client's logo stays as supplied: it is their mark.
2. **Administrative typography:** Public Sans (the U.S. government's typeface), one family, upright only.
   - It loads from Google Fonts.
   - `theme.css`, loaded last, re-tunes sizes for a sans-serif.
3. **No scroll-progress rail.** The camera still follows the visitor's own scrolling up and down, but nothing on screen shows progress.
   - `experience.js` marks the active scene on `<html data-scene>` for the test only.
4. **Every manuscript is e-mailed to leselitespublishinghouse@gmail.com** on receipt.
   - The file is attached when it is 15 MB or less; there is always a 7-day private link.
   - Reply goes to the author.
   - `NOTIFY_TO` overrides the address, but no longer has to be set.
   - On a static host the mailto fallback uses the same address.
   - The address is shown on the manuscript page.
5. **The AI box is hidden from the form.** The agents run on every manuscript.

## Pushback recorded

Sending unpublished manuscripts to third-party AI services without telling
authors anywhere is a privacy-law (GDPR) and trust risk. So the disclosure
stays in the privacy notice, which the required consent box links to, and an
author can opt out by writing to the house. The server still honours an
explicit `ai_consent: false`.

## Bug found

`submit.mjs`'s `env()` ignored defaults, so without `NOTIFY_TO` the
submission e-mail went nowhere. Fixed, and covered by `scripts/agents-test.mjs`.
