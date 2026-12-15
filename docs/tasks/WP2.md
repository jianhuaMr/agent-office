You are the implementer of work package **WP2 — Pixel office engine** for "Agent Office", an Electron desktop app that visualizes local Claude Code agent sessions as a living pixel-art office. This package is the heart of the product: it must look genuinely charming and polished. I am the architect and will judge it mainly by screenshots. Work autonomously; iterate on the art until it is good.

## Read first
- `/home/user/agent-office/docs/DESIGN.md` — especially §4.2 (scene), §4.3 (status → behaviour table), §4.4 (identity), §4.5 (widget), §5.6 (performance). `docs/AGENTS.md` (rules).
- Contract: `src/renderer/src/engine/api.ts` (your public API — implement it exactly), `src/shared/types.ts` (`AgentSnapshot`, `OfficeStats`, …), `src/shared/tools.ts` (`activityLabel`, `statusLabel`, `classifyTool`).
- WP0 left a placeholder engine in `src/renderer/src/engine/index.ts` and `src/renderer/src/playground.ts`; replace them. The UI team (WP4) is concurrently building React UI against `createOfficeEngine`/`renderAvatarDataUrl` — keep those exports working at every commit.
- Screenshot tooling: `scripts/shot-playground.mjs` (see README / its header comment).

## You own
`src/renderer/src/engine/**` (except `api.ts`, which you must not change — report if you need something), `src/renderer/src/playground.ts`, `src/renderer/playground.html`, `tests/unit/renderer/engine/**`, `artifacts/screenshots/wp2/**`.
Pure TS + Canvas 2D. No React, no Electron, no Node APIs, no external image assets, no new npm deps.

## Art direction (original work — do not imitate any specific existing game)
- Cozy, warm, slightly whimsical tech office. Top-down 3/4 perspective (you see the top of desks and the front faces of furniture/walls). Native grid 16×16 px; characters roughly 16 px wide × 24 px tall (chibi: head ≈ 10–12 px, big readable eyes).
- One cohesive palette of ~32 colours (you may design your own or use a well-known open pixel palette such as "Endesga 32"/"Resurrect 64" — colours only). Warm wood floors, cream/plum walls, teal & orange accents, soft green plants. Outlines: a dark plum/brown (not pure black), selective outlining. Light from top-left; 2–3 shade ramps per material; avoid pillow shading and noise.
- Author sprites as **string pixel maps + palette keys** (e.g. `".oo." / "owwo"`) with **recolourable slots** (skin, hair, hair-shade, shirt, shirt-shade, pants, accessory). Bake to offscreen canvases/atlases once and cache (per appearance for characters).
- Characters (4 facings: down, up, side — side mirrored): idle (breathing, 2f), walk (4f), sit-typing (fast 2–3f, arms move), sit-reading (slow), sit-thinking (hand on chin), raise-hand (2f, for waiting), stretch/celebrate (done), drink-coffee, phone-call (delegating), sleep (on sofa, zZ), hand-over-paper (subagent reporting to parent). Seated characters are drawn on chairs behind/in front of desks with correct overlap (desk front occludes legs when facing up, etc.).
- Appearance from `avatarSeed` (deterministic PRNG, e.g. mulberry32): skin tone (≥5), hairstyle (≥6: short, long, bun, curly, spiky, bob, bald+beard…), hair colour (≥8), shirt colour (≥12), pants (≥4), accessory (none/glasses/headphones/cap/beanie/bow…). Subagents ("interns") use the same body but always wear a lanyard badge + a small backpack so they read as interns. Project tint: agents in the same project share a subtle shared accent (e.g. lanyard/badge colour or desk mug colour) derived from `project.key`.
- Furniture/props (each with crisp pixel art): desk (with monitor, keyboard, mug), office chair, monitor screen states, desk lamp, potted plants (2–3 kinds, gentle sway), bookshelf, whiteboard, sofa (3 seats), coffee machine (steam), water cooler, server rack (blinking LEDs), elevator/entrance door (opens/closes), windows (sky changes), wall clock (real time), wall TV (today's stats), rug(s), glass meeting-room wall, printer, trash bin, ceiling-light glow pools.

## Scenes
- **office**: implement DESIGN §4.2 zones: entrance/elevator (left), open workspace with ≥4 pods × 4 desks (pods face each other: top row faces viewer, bottom row faces away so their monitors are visible), meeting room with whiteboard (shows the selected agent's todos, else the busiest agent's), lounge (sofa ×3 spots, coffee, water cooler, bookshelf, plants), server corner, windows on the top wall, clock, TV. Pod name plates show `project.name` (screen-space text). Overflow beyond 16 agents → lounge "laptop" spots (≥8) → then standing spots; never stack two agents on the same spot. Define the map as data (tile strings + furniture list + named spots), validate reachability of every spot from the door in a unit test.
- **widget**: a small floating "office island" (wooden floor slab with a visible thickness/edge and soft shadow, transparent background) with up to 6 mini desks; agents beyond 6 shown as "+N" chip; only non-offline agents; tiny elevator or door on one side for arrivals/departures. Native size about 200×100 px, rendered at `scale` (default 2). Report `pointerOverContent` precisely (island bounds + characters + bubbles) for click-through.

## Behaviour (Director) — map each `AgentSnapshot` to a target spot + pose + effects
- Follow DESIGN §4.3 exactly. Key principle: fast tool switches never make agents walk; they only change the at-desk animation, monitor content and the head icon. Walking happens on slower transitions: arriving, idle → lounge (after ~30s idle), resting → sofa, new prompt (hurry back to desk), offline → walk to elevator and despawn, subagent arrival/departure/report.
- Monitor screen content per activity: writing (scrolling coloured code lines, green/red diff flashes), reading (document page), searching (magnifier sweep), running (terminal with green text), browsing (globe/web page), delegating (video-call faces), planning (checklist), tooling (gear), thinking (screen dims/idle), waiting (screen shows a yellow "?" dialog).
- Head icons: thinking "…", waiting "!" bounce (uncertain → "?"), done ✓, resting zZ, error ✗ + sweat drop, plus small tool icons (pencil, book, magnifier, terminal, globe, phone, note, gear) as a secondary badge.
- Waiting: raise hand + desk lamp blinks yellow. Error: red ✗ until next activity.
- Desk assignment: group by `project.key` into pods; stable for the lifetime of the engine (never reshuffle seated agents when others come or go); subagents take the stool spot next to their parent's desk if free, else a free desk in the same pod, else anywhere free.
- Arrivals: agents present in the FIRST `setAgents` call (or whose `statusSince` is older than 10s when first seen) are placed directly in their target spots (no parade). Later new agents walk in from the elevator (door opens). Removal (no longer in list) or `offline` → walk out, door, despawn.
- Pathfinding: A* on the tile grid (4- or 8-dir, no corner cutting through furniture), walking speed ≈ 2.5 tiles/s, hurry ≈ 4 tiles/s; small idle micro-behaviours (look around, stretch, sip) seeded by `seed` option for determinism.
- Selection: pulsing ground ring/outline under the selected agent; hover highlight; name tag (screen-space text: `displayName` + `activityLabel(activity)` + `currentTool.summary`, localized via `locale`) for hovered/selected agents, and a compact always-visible name label option is not required. Speech bubble with `lastText` snippet (≤ 40 chars) briefly when it changes (office scene only).
- Day/night from `opts.now` local time: dawn 5–7, day 7–17, dusk 17–19, night 19–5. Sky in windows changes (stars at night); interior darkens at night with additive glow around monitors (colour per activity), lamps and ceiling lights. Wall clock shows the real time; TV shows today's tokens (e.g. "1.2M"), sessions and tool calls from `setStats`.
- Server rack LED blink rate ∝ number of agents with activity `running`.
- Optional sound (`opts.sound`): tiny WebAudio synth — soft key clicks while writing (rate-limited), a chime when an agent goes `done`, a ping on `waiting`. Must not throw if AudioContext is unavailable/suspended.

## Rendering & camera
- Draw the pixel world at native resolution into an offscreen canvas, then blit to the visible canvas with an integer scale in DEVICE pixels (`imageSmoothingEnabled = false`), centered; text/bubbles/name tags are drawn afterwards in screen space with a system font (`"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif`) so CJK stays crisp — with a pixel-style bubble frame.
- Office camera: `scale:'auto'` = largest integer scale that fits the canvas (≥1); mouse wheel zooms in integer steps around the cursor; drag pans; clamp to world; `resetView`, `focus(id)` (smooth pan), `follow(id)`. Widget: fixed scale, no pan/zoom.
- Static layers (floor, walls, static furniture) cached; z-sort dynamic sprites (characters, chairs, desk fronts) by foot y.
- Fixed-timestep simulation; render capped at `maxFps` (default 30 office / 15 widget); `setPaused(true)` stops the rAF loop; also auto-pause on `document.hidden`. `reducedMotion` → fewer particles, no bobbing, lower fps. `step(ms)` advances synchronously and renders one frame (used by tests/screenshots).
- `agentScreenRect` in CSS px; `destroy` removes all listeners and stops the loop.
- `renderAvatarDataUrl(seed, {kind, scale, colorHint})`: head-and-shoulders portrait facing the viewer, transparent background, same appearance as in the office.

## Playground (`playground.ts` / `playground.html`) — your main test bench
- Full-window canvas + a small HTML control panel: add agent with chosen status/activity, cycle an agent through every activity, spawn subagent, make agent wait/finish/error/rest/leave, time-of-day slider, scene toggle office/widget, zoom/scale, "crowd" (20 agents), "story" (scripted 60s sequence covering arrival → think → read → write → run → wait → done → idle → lounge → rest → leave, plus a subagent that arrives, works, reports to the parent and leaves).
- URL params for deterministic screenshots: `?scene=office|widget&preset=showcase|crowd|story|empty&time=HH:MM&seed=1&step=<ms>&scale=<n>&select=<agentIndex>&locale=zh-CN|en&panel=0|1`. `preset=showcase` = one agent in every status and every working activity spread over the pods, one subagent next to its parent, one approval-waiting office agent; `step` advances the sim before the first paint so everyone is settled; `panel=0` hides the control panel. Expose `window.__engine` and `window.__playground` for tests.

## Quality bar & screenshots (mandatory)
Produce with `scripts/shot-playground.mjs` (1600×1000 unless noted) into `artifacts/screenshots/wp2/`:
`office-showcase-day.png` (time=10:30), `office-showcase-night.png` (time=22:00), `office-crowd.png` (20 agents), `office-zoom-pod.png` (scale 4 around one pod, an agent selected with name tag), `office-empty.png`, `widget-day.png` and `widget-night.png` (scene=widget, 480×260, transparent background visible as checkerboard or as-is), `avatars.png` (a grid of 24 portraits from `renderAvatarDataUrl`, e.g. via a `preset=avatars` page).
Look at every screenshot yourself (you can read PNG images) and **iterate at least 3 rounds** on the art and layout: check proportions, readability of characters at scale 2, z-order (no legs over desks, no floating chairs), no overlapping agents, icons legible, text crisp, colours cohesive, night lighting pleasant (not just a dark overlay). Fix what looks off before delivering. Describe in your report what you changed between rounds.

## Tests (vitest, `tests/unit/renderer/engine/**`, node env — keep logic pure so it runs without a DOM; guard canvas usage)
- appearance determinism & variety; A* correctness (blocked tiles, unreachable); world validity (every named spot reachable from the door; no two spots share a tile); desk assignment stability (agents leaving doesn't move others; same project clusters; subagent beside parent; overflow never duplicates spots); director mapping table (status/activity → target zone/pose/icon) for every status & activity; day-phase function.

## Performance check
In the playground with `preset=crowd`, measure average frame time over 5s (log it) and make sure nothing allocates per frame in hot paths (reuse objects). Report the numbers.

## Deliver
- `npm run typecheck` and `npm test` green.
- Commit in sensible steps with `[WP2]` prefix (only your files), each message ending with:
```

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01DaUuZFnAXZJFEf42jqLDKB
```
- Report per `docs/AGENTS.md` §9, including the screenshot list and the frame-time numbers.

## Practical notes from WP0 (scaffold) — read carefully
- Versions: Electron 45 (Node 24), electron-vite 6, Vite 8, React 19.3, TypeScript 7 (native `tsc`), vitest 5, @playwright/test 1.63 (matches the preinstalled browsers), claude-agent-sdk 0.3.347. Main process is **ESM** (`package.json` `"type":"module"`). `src/main/sdk.ts` provides `loadAgentSdk()` (lazy cached dynamic import) and `probeAgentSdk()`.
- Shared main utilities (owned by architect, use them, don't rewrite): `src/main/ipc.ts` — `handle(channel, (event, ...args) => …)`, `onSend(channel, (event, ...args) => …)` (both return disposers), `sendTo(webContents, channel, payload)`, `sendToAllWindows(channel, payload)`; `src/main/paths.ts` — `preloadPath()`, `loadRendererPage(win, page, query?)`, `resourcesDir()`, `resourcePath()`; `src/main/e2e.ts`.
- tsconfigs: `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax` (use `import type`). Tests that need DOM types live under `tests/unit/renderer/**` (compiled by `tsconfig.web.json`); everything else under `tests/` uses the node tsconfig. Alias `@shared/*` → `src/shared/*` works everywhere.
- Screenshots without Electron (spins up a throwaway Vite server with the real renderer config):
  `node scripts/shot-playground.mjs --url-path "/playground.html?preset=x" --out wp2/name --wait-for "window.__playgroundReady === true" [--width 1600 --height 1000 --scale 1|2 --transparent --wait-ms N --selector css --full-page --strict]` → writes `artifacts/screenshots/wp2/name.png`. `npm run playground` serves `http://127.0.0.1:5173/{playground,index,widget}.html` for interactive debugging.
- Electron in this container runs as root: pass `--no-sandbox` or set `ELECTRON_DISABLE_SANDBOX=1`. E2E: `npm run test:e2e` (builds, then runs Playwright under `xvfb-run`); `npm run test:e2e -- --no-build --grep foo`. Helpers in `tests/e2e/helpers.ts`: `launchApp()` (temp userData + temp `CLAUDE_CONFIG_DIR` at `app.claudeConfigDir` with `projects/` created, E2E mode, `--no-sandbox`), `mainLogs(app)`, `waitForLog(app, /re/)`; inside `page.evaluate` use `(globalThis as unknown as OfficeWindow).office`.
- **Parallel work (4 implementers share this working tree right now):** commit ONLY your own paths with explicit `git add <paths>` — never `git add -A` / `git add .`, never `git stash`, `git reset`, `git checkout -- <others' files>`, or rebases. If `git commit` fails on `index.lock`, wait a few seconds and retry. If `npm run typecheck`/`npm test` fails ONLY because of files owned by another package that are mid-edit, don't touch them: re-run later, and make sure your own files are clean (`npx tsc --noEmit -p tsconfig.node.json` / `-p tsconfig.web.json`, `npx vitest run <your test dir>`). Mention such cross-package breakages in your report.
- Electron's spellchecker is disabled on purpose (blocked network). Some harmless log noise exists in the container (IPv6 CreatePlatformSocket, NODE_OPTIONS warning).
