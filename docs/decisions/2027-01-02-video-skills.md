# Video and motion skills in `.claude/skills/`

**Decision:** keep 18 video and motion skills in the repo, because cloud containers are wiped and `~/.claude` does not survive.

**Sources**

- 17 skills from `vibe-motion/skills`. The download contains no overall license file. `printed-curtain-render` is CC BY-SA 4.0 (bundled p5.js is LGPL 2.1).
- `opus-video-prompts`: our own search wrapper around the prompt data in `yihui-dev/awesome-opus5-5-videos` (MIT).

**Changes from upstream**

- Removed the demo GIFs (37 MB); they are previews only, and one is licensed for non-commercial use.
- Skills now look for their scripts in this project first.
- `pixel2motion` and `remotion-vinyl-player`: fixed invalid YAML headers.
- `perspective-illusion`: removed paths and a helper script that exist only on the author's computer.

**Risk:** several skills clone and run code from third-party GitHub repositories at render time. `claude-typer` renders a page hosted on `www.laosunwendao.com`, so prompt text is passed to that page.
