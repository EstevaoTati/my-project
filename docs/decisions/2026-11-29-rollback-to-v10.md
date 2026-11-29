# Live site rolled back to v10

Date: 2026-11-29 · Decision: founder

The founder asked to redeploy package "les-elites-netlify-v10": the complete,
corrected site from before the "Journey of an Idea" redesign.

- Site files restored from `d1d8693` = v10 (`c7b96ab`) plus one server fix:
  a SUPABASE_URL pasted with `/rest/v1` no longer makes submissions 404.
  Kept because it is invisible to visitors and prevents lost manuscripts.
- Removed from the deployed tree: `journey.css`, the `/editorial` dashboard
  (page, JS, CSS, function, test) and `data/overrides.*`.
- Kept, not served: `CLAUDE.md`, the live-check workflow, `scripts/promo-film/`
  (it renders the Journey content and needs those `j.*` keys back to run),
  migration `0003` and the Journey decision record (history).
- Supabase is untouched: migration 0003 objects, if applied, are unused and harmless.
- To bring the Journey back: restore the tree of `b065108`.
