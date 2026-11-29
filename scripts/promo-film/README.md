# Promo film — "Le Voyage d'une Idée" / "The Journey of an Idea"

A 63 s motion-design film of the site, rendered from code: no stock footage,
no AI-generated text, no paid credits. Every word comes from `content.js`,
every book from `data/catalog.js`, every scene from `media/`, and the
"devices" segment is a recording of the real site.

| Time | Scene |
|---|---|
| 0–7.6 | Emblem, LES ÉLITES letter by letter, the title |
| 7.2–13.6 | The book opens: Former. Éveiller. Transformer. |
| 13.2–19.6 | The house (scene-01) |
| 19.2–26.8 | The four pillars (scene-02) |
| 26.4–31.6 | The readers (scene-05) |
| 31.2–38.8 | The library: real covers, the featured book (scene-03) |
| 38.4–46.4 | The forge: nine services, the sheet becomes a book (scene-04) |
| 46–54.4 | The real site on a laptop (7 chapters) and a phone (6-step form) |
| 54–63 | The sheet unfolds: call to action, URL, emblem |

The cuts fall on a 100 bpm grid (0.6 s); a light sweep and a flash mark each one.
The score is synthesized in `render.mjs` and locked to the same cuts (pad, beat
pulse, a riser into every cut, a hit on every cut, a final hit on the logo).

## Render

Needs Node, Playwright (Chromium) and ffmpeg. From the repo root:

```bash
node scripts/promo-film/capture.mjs                       # 1. record the real site → dist/site-*.mp4
LANG_FILM=en node scripts/promo-film/capture.mjs          #    …and in English → dist/site-*-en.mp4
node scripts/promo-film/render.mjs                        # 2. FR 16:9
LANG_FILM=en node scripts/promo-film/render.mjs           #    EN 16:9
FMT=9x16 node scripts/promo-film/render.mjs               #    FR 9:16 (Reels, Stories, TikTok)
PREVIEW=1 node scripts/promo-film/render.mjs              # stills only, for review
AUDIO=/path/track.mp3 node scripts/promo-film/render.mjs  # licensed music instead of the score
```

Output: `dist/les-elites-journey-<lang>-<fmt>.mp4` (1920×1080 or 1080×1920, 25 fps, H.264 + AAC).
`dist/` is not committed. Re-run `capture.mjs` after any change to the site so
the device segment shows the current version.

`fonts/` holds Public Sans (SIL Open Font License, see `fonts/OFL.txt`).
