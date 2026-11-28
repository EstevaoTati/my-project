# LES ÉLITES — art direction back to contemporary (série A)

**Date:** 2026-11-28 · **Supersedes:** `2026-10-31-les-elites-warm-classic-direction.md`

## Decision

The founder chose the **contemporary** footage (série A, generated on
2026-10-31 at 16:40) over the warm classic library (série B):

- 01: a dark stone and glass headquarters, a reflecting pool, a dolly-in to the glass doors.
- 02: a double-height hall with a bronze open-book sculpture.
- 03: a library with an exhibition gallery.
- 04: a manuscript that becomes a book on a dark editorial desk.
- 05: an observatory with a glass wall over the city at sunrise.

Nothing else changes: the same pages, copy, catalogue and agents, and the same
boomerang loops with a scroll-driven camera.

## How

- `scripts/prepare-media.sh` points at the série A jobs.
- The catalogue's portrait loop is a 9:16 centre crop of scene 03, because
  série A has no vertical clip and this avoids a new generation.
- Page stills (`assets/scenes/*.jpg`) are re-cut from the série A keyframes.
- The painted CSS fallbacks are repainted in stone, glass and bronze.
- Encoding runs on GitHub's runners (manual `les-elites-media` workflow), because
  the Higgsfield CDN is blocked from the sandbox.

Série B stays in git history, and its job ids remain in
`docs/higgsfield-production.md`.
