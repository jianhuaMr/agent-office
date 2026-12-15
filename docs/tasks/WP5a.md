You are the implementer of work package **WP5a — Integration fixes, end-to-end tests, CI** for "Agent Office", an Electron desktop app that visualizes local Claude Code agent sessions as a living pixel-art office and lets the user dispatch tasks to Claude agents. WP0–WP4 are done (except WP2, the pixel engine, which is still being finished in parallel by another implementer in `src/renderer/src/engine/**` — do not touch that directory). I am the architect and will review strictly. Work autonomously until done and verified.

## Read first
- `docs/DESIGN.md`, `docs/AGENTS.md` (rules), `docs/tasks/FOLLOWUPS.md` (**your main to-do list**), `README.md` (dev commands).
- The existing code you'll touch: `src/main/**` (core = data/registry, linkage = SDK runner/hooks, shell = windows/tray/notifications), `src/renderer/src/ui/**` + `store/**` + `i18n/**` (React UI), `tests/e2e/**`, `scripts/**`.
- Contracts: `src/shared/*.ts`, `src/main/contracts.ts`, `src/renderer/src/engine/api.ts`. Recent architect additions: `OfficeEngine.getScale()` and optional `AgentSnapshot.lastError`.

## You own (for this package)
Everything except `src/renderer/src/engine/**` and `src/renderer/src/playground.ts|html` (WP2's). Keep changes minimal and in the style of the existing code; don't rewrite modules that work.

## Tasks
1. **FOLLOWUPS.md items 1–13** — implement every item except those that are purely WP2's (the engine implements `getScale()` itself; you adapt the UI to use it). For item 2 (E2E isolation): with `AGENT_OFFICE_E2E=1`, core must watch only `$CLAUDE_CONFIG_DIR` (+ extra dirs), not the real `~/.claude`, unless `AGENT_OFFICE_E2E_REAL_HOME=1`. Item 6/11 go into `src/main/core/model/registry.ts` with unit tests. Item 4 into `src/main/shell/notifications.ts` with a test. Item 3: add `--disable-component-update` (and any other switch needed so the app makes no background network requests of its own) in `src/main/index.ts` before `app.whenReady()`.
2. **E2E suite** (`tests/e2e/*.spec.ts`, Playwright `_electron`, run via `npm run test:e2e`; use `tests/e2e/helpers.ts` `launchApp()`; keep each spec independent with its own temp userData + temp `CLAUDE_CONFIG_DIR`; never touch the real `~/.claude`). Required specs:
   a. **boot**: window + `window.office`, no console errors, clean quit (fix the stale `dispatch is not implemented yet` assertion → expect `CWD_INVALID:` for a missing cwd).
   b. **transcript-live**: start the app, then use `scripts/replay.mjs` (or equivalent in-test code) to stream `fixtures/transcripts/basic-cli.jsonl` and `fixtures/transcripts/todo-and-subagent/**` into the temp config dir with fresh timestamps; assert the agents appear (`onAgents` / `getInitialState`), the main agent goes working → done, todos appear, the subagent appears with `parentId` and later goes offline, and the UI agent list shows them (DOM assertions). Screenshot `artifacts/screenshots/wp5/e2e-transcript.png`.
   c. **hooks**: `hooksPreview()` → `hooksInstall()` writes the temp settings.json; POST `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `Notification` (permission prompt) to the hook server; the agent shows as waiting (certain) in the UI with "!"; `hooksUninstall()` restores the original file byte-for-byte.
   d. **dispatch via the UI** (fake SDK, E2E mode): click 派活 in the top bar, fill the prompt (include `[tool]` so the fake SDK asks for a Bash approval), choose the directory (set `AGENT_OFFICE_E2E_PICK_DIR` to a temp dir and click 选择…, or pick from recent), submit; the new agent is selected; the approval card appears; click 批准; the agent reaches done; then send a follow-up message from the composer and see a second turn. Screenshot `e2e-dispatch-approval.png` while the approval card is visible.
   e. **widget**: toggle the widget from the top bar → a second window with `windowKind === 'widget'` exists and renders; toggle off → closed.
   f. **persistence**: change a few settings (locale → en, demoMode → on), quit, relaunch with the same userData → settings kept and UI in English.
   g. **demo**: demoMode on → ≥5 demo agents appear within 10s; screenshot `e2e-demo.png`.
   Make the suite reliable: run it 3 times in a row; zero flakes. Use generous but bounded waits (`expect.poll`), no fixed sleeps longer than needed.
3. **Screenshot script**: item 9 (`bypassCSP: true` in `scripts/shot-playground.mjs`), keep its CLI compatible.
4. **Performance check** (report numbers, fix obvious problems in non-engine code): built app in E2E mode with demo on, 8+ agents, measure for 15s via `app.getAppMetrics()` (CPU % per process, memory) with the main window visible, then hidden (minimized/hidden) — the renderer should drop to near-idle when hidden. Also check IPC volume (updates/s) is within the ≤10Hz budget.
5. **CI**: `.github/workflows/ci.yml` (on push/PR: ubuntu, `npm ci`, `node node_modules/electron/install.js`, typecheck, unit tests, `xvfb-run` E2E; upload screenshots as artifacts) and `.github/workflows/release.yml` (on tag `v*` + manual: matrix macos-latest / windows-latest / ubuntu-latest → `npm ci`, build, `electron-builder --publish never` for each OS's targets from `electron-builder.yml`, upload `release/*` artifacts; a final job creates a draft GitHub Release with all artifacts). Unsigned builds are fine (document it). Validate YAML syntax locally (e.g. parse with node).
6. **README.md** (Chinese, complete — replace WP0's short one): what it is (1 paragraph + feature bullets), the three linkage modes (自动感知 / 精准模式 Hooks / 派活) with exactly what each does and does NOT do (privacy: all local; hooks edit `~/.claude/settings.json` only on explicit install, with backup & preview, uninstall restores), install & first run per OS (macOS unsigned app: right-click → Open or `xattr -cr`; Windows SmartScreen "More info → Run anyway"; Linux AppImage `chmod +x`), requirements (Claude Code installed & logged in for dispatch; reading sessions needs nothing), usage guide (office legend: what each animation/icon means — use the DESIGN §4.3 table; desktop widget; tray; shortcuts), settings reference, FAQ & known limitations (FOLLOWUPS item 8 + anything you find), development (scripts, architecture overview with a link to `docs/DESIGN.md`, testing, packaging, CI). Leave an `<!-- screenshots -->` placeholder section; WP5b will add the final images.
7. Run the full gate: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e` (3× green). Note any failure caused by WP2's in-progress engine separately (don't fix engine code; report it).

## Commit
Commit in logical steps with `[WP5a]` prefix (explicit `git add` of the paths you changed — WP2 is committing in parallel; never `git add -A`, never stash/reset), each message ending with:
```

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01DaUuZFnAXZJFEf42jqLDKB
```

## Report
Per `docs/AGENTS.md` §9: each FOLLOWUPS item → done/how; E2E spec list with what each asserts + 3-run results; performance numbers; CI files; README outline; screenshots; anything left. Usage limits are tight: work efficiently (don't re-read large files you already know; reuse existing helpers).
