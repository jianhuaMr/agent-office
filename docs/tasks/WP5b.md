You are the implementer of work package **WP5b — Final integration, precise-mode hardening, README screenshots, packaging** for "Agent Office", an Electron desktop app that visualizes local Claude Code agent sessions as a living pixel-art office and lets the user dispatch tasks to Claude agents. WP0–WP5a are done and accepted. I am the architect and will review strictly. Work autonomously until done and verified.

## Read first
- `docs/DESIGN.md`, `docs/AGENTS.md` (rules), `docs/tasks/FOLLOWUPS.md` (items **14–25** are yours), `README.md` (written by WP5a — you add the screenshots section and the precise-mode details).
- Contracts: `src/shared/*.ts`, `src/main/contracts.ts`, `src/renderer/src/engine/api.ts`. Architect additions for you: `Settings.hooks.transport` (`'auto' | 'http' | 'command'`) and `HooksStatus.transport` — see `src/shared/types.ts` / `src/shared/settings.ts`.
- Existing helpers you should reuse: `tests/e2e/helpers.ts` (`launchApp()`), `scripts/replay.mjs`, `scripts/shot-playground.mjs`, `scripts/run-e2e.mjs`.

## You own
The whole repository for this package, including `src/renderer/src/engine/**` for integration fixes (WP2 is done). Keep changes minimal and in the style of the existing code; don't rewrite modules that work.

## Safety rules (non-negotiable)
- Never start a real Claude dispatch, never run `claude` (the CLI) yourself, never use this machine's Claude credentials. All app runs use E2E mode (`AGENT_OFFICE_E2E=1`, fake SDK) with a temp `CLAUDE_CONFIG_DIR` and temp userData.
- Never read or modify the real `~/.claude` (tests and screenshots use temp config dirs only). Never write API keys/tokens to logs.
- No network access from the app; don't add dependencies.

## Tasks
1. **FOLLOWUPS 14–17 (precise-mode hooks)**: the async `command` transport (exact entry shape in item 14), `auto` resolution (macOS/Linux + `curl` on PATH → command; otherwise http), validation of token/port before building the command, migration between transports, `HooksStatus.transport`, the settings-page control (switching while installed → preview → reinstall), the CLI version gate (`CLI_TOO_OLD:2.1.75`, UI message in zh-CN and en), `200 {}` for authenticated oversized bodies, unit tests, and the **real POSIX shell test** of the command (server up → event received; server down → exit 0 with empty stdout/stderr). Extend the E2E `hooks` spec to cover the command transport too (in E2E the hook POST comes from running the installed command through `/bin/sh -c`, so the whole chain is exercised).
2. **FOLLOWUPS 18–20 (hardening)** with unit tests; **21–22** (widget night lighting, DPR-change resize) with a re-shot `widget-night` for review; **24** (keep settings.json indentation/final newline on install/uninstall) and **25** (scripted-E2E CLI = version unknown).
3. **FOLLOWUPS 23 — office auto-fit (most visible issue)**: today a 1440×900 window renders the office at 1× with large empty margins. Implement the fit policy exactly as written in item 23 / the updated `api.ts` comments (whole device pixels when they fill ≥85% of the fit, otherwise a fractional nearest-neighbour fill; `getScale()` = K/dpr; UI zoom steps by one device pixel). Unit-test the K selection; verify with screenshots at 1440×900 for DPR 1 and `--force-device-scale-factor=2`, and at 1920×1080 DPR 1.
4. **Real-engine integration check** in the real app (E2E mode, demo on, plus a transcript replay): selection both ways (list ↔ canvas), hover, double-click → activate, context menu, zoom in/out/fit (uses `getScale()`), follow-selected if present, widget island scene + click-through (`pointerOverContent` → `shell:widgetInteractive`), day/night following the theme setting, reduced motion, hidden-window idle. Fix what's broken. Add an E2E spec `engine.spec.ts`: the main canvas is not blank (pixel variance), selecting an agent in the list makes the engine's selection follow (via the engine `select`/highlight state you can observe, e.g. a debug hook exposed only in E2E mode), the widget canvas has transparent corners.
5. **README screenshots** → `docs/images/` (PNG, `--force-device-scale-factor=2`, window 1440×900 unless noted), produced by a script `scripts/shot-readme.mjs` (Playwright `_electron`, E2E mode, demo on, fixed seed/clock so the result is reproducible):
   - `office-day.png` — the main window, ~8 agents with varied states (working/thinking/waiting "!"/done/resting, one subagent intern), detail panel open on a working agent with todos.
   - `office-night.png` — the same at night.
   - `dispatch.png` — the dispatch dialog filled in.
   - `approval.png` — an approval card visible (fake SDK `[tool]` prompt).
   - `widget.png` — the desktop widget composited over a neutral wallpaper-like gradient (capture the transparent window and composite it; don't fake the widget).
   - `settings-hooks.png` — settings with the precise-mode section.
   Review every image yourself at full size; no clipped text, no placeholder art, no debug overlays. Use a daytime fixed clock for `office-day` and the others (except `office-night`). Then replace README's `<!-- screenshots -->` placeholder with the images + short captions, and update README's precise-mode section for the two transports (item 17).
6. **Packaging**: `npm run package:linux` → AppImage + deb. Smoke-test the AppImage (`--appimage-extract-and-run --no-sandbox`, E2E mode, temp dirs: window appears, `window.office` works, quit cleanly). Check the asar contents: no tests/fixtures/artifacts, no `claude-agent-sdk-*` platform binaries. Try a Windows build on Linux (`npx electron-builder --win zip --x64 --publish never`); if it needs wine or fails, record the exact reason (CI's release workflow covers it). Record artifact sizes.
7. **Source bundle**: `git archive --format=zip -o release/agent-office-src-<version>.zip HEAD` after your last commit.
8. **Gates**: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e` (3× green, zero flakes), packaging as above.

## Commit
Commit in logical steps with `[WP5b]` prefix (explicit `git add` of the paths you changed; never `git add -A`, never stash/reset), each message ending with:
```

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01DaUuZFnAXZJFEf42jqLDKB
```

## Report
Per `docs/AGENTS.md` §9: each FOLLOWUPS item → done/how; integration issues found and fixed; E2E list + 3-run results; screenshot list; package artifacts with sizes and the smoke-test result; the Windows-build outcome; anything left. Usage limits are tight: work efficiently (don't re-read large files you already know; reuse existing helpers), commit early.
