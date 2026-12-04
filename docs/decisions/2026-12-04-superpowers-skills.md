# Install Superpowers skills as project skills

**Date:** 2026-12-04
**Status:** Accepted

## Decision
Vendor the 15 skills from obra/superpowers v7.0.2 (MIT) into `.claude/skills/`.
Do not install the plugin's SessionStart hook.

## Rationale
- Cloud containers are ephemeral; `~/.claude/skills` is lost per session.
  Project skills in the repo load in every session automatically.
- The hook force-injects the `using-superpowers` skill into every session
  ("EXTREMELY_IMPORTANT"), demanding a skill check before any response. That
  adds tokens and friction to quick tasks and competes with CLAUDE.md. The
  skills still trigger from their descriptions without it.

## Trade-offs
- Vendored copy does not auto-update. To upgrade: replace `.claude/skills/<name>`
  from a newer release.
- Several skills (TDD, worktrees, subagent-driven development) target larger
  codebases than this static site; they become useful as Mwinda builds products.

## Revisit if
Skills feel under-used → add the SessionStart hook via `.claude/settings.json`.
