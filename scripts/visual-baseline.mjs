#!/usr/bin/env node
/**
 * Visual baseline of the office (docs/OFFICE.md "画面基线"): launches the BUILT app (`npm run build`
 * first) in E2E mode with the demo off, puts fixed synthetic states into the three office canvases
 * (main window, desktop widget in its office form, the board) and compares what they draw with the
 * stored baselines in tests/visual/baseline/.
 *
 *   node scripts/visual-baseline.mjs              compare; exit 1 when a picture changed
 *   node scripts/visual-baseline.mjs --update     accept the current pictures as the new baseline
 *   node scripts/visual-baseline.mjs --scale 2    render at device scale 2 (look only: the
 *                                                 baseline is 1x; implies --no-compare)
 *   options: --only <substring>  --out <dir> (default artifacts/visual)  --no-compare
 *
 * On Linux without $DISPLAY it re-runs itself under `xvfb-run` (1920x1080x24), like run-e2e.mjs.
 *
 * Determinism: the renderer's Date is fixed (Playwright clock) to a local time of day per state;
 * each engine is paused before the state goes in and then advanced with `step()` in fixed 100 ms
 * steps (its animation clocks reset to 0 first), so the picture depends on the state and the
 * code only. What is compared is the canvas'
 * own pixels (`toDataURL`), not the window around it: the baseline guards the drawing of the
 * office, not the UI chrome. The engine's RNG seed is fixed already (EngineOptions.seed, default 1).
 *
 * Output (in --out): `<name>.png` (current), and for every difference `<name>.diff.png` (baseline
 * faded to grey, changed pixels red) + `report.json` / a table on stdout. To accept an intended
 * change: look at the diffs, then run with --update and commit tests/visual/baseline/ with a note
 * listing what changed on purpose.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { decodePng, diffImages, encodePng } from './lib/png.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.AGENT_OFFICE_VISUAL_XVFB) {
  const xvfb = ['/usr/bin/xvfb-run', '/usr/local/bin/xvfb-run'].find((p) => existsSync(p)) ?? 'xvfb-run';
  const r = spawnSync(xvfb, ['-a', '-s', '-screen 0 1920x1080x24', process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, AGENT_OFFICE_VISUAL_XVFB: '1' }
  });
  process.exit(r.status ?? 1);
}

const { values: v } = parseArgs({
  options: {
    update: { type: 'boolean', default: false },
    scale: { type: 'string', default: '1' },
    only: { type: 'string' },
    out: { type: 'string', default: 'artifacts/visual' },
    'no-compare': { type: 'boolean', default: false }
  }
});
const scale = Number(v.scale) || 1;
const outDir = resolve(root, v.out ?? 'artifacts/visual');
const baseDir = join(root, 'tests', 'visual', 'baseline');
const compare = !v['no-compare'] && scale === 1;
if (v.update && scale !== 1) {
  console.error('[visual] --update takes the 1x pictures only');
  process.exit(2);
}
if (!existsSync(join(root, 'out', 'main', 'index.js'))) {
  console.error('[visual] no build in out/: run `npm run build` first');
  process.exit(2);
}

const { _electron: electron } = await import('@playwright/test');
const { VISUAL_STATES } = await import('./lib/visual-states.mjs');

/** @typedef {import('@playwright/test').ElectronApplication} ElectronApplication */
/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('./lib/visual-states.mjs').VisualState} VisualState */
/**
 * What the pages expose in E2E mode: the OfficeAPI and the engines (with the internal fields the
 * script resets; see the header)
 * @typedef {{ setPaused(p: boolean): void; setStaff(d: unknown): void; setAgents(a: unknown[]): void; step(ms: number): void; sim?: { time: number }; acc?: number; roomT?: number }} E2EEngine
 * (inline casts of `globalThis` in page.evaluate callbacks: those run in the page, not here)
 * @typedef {{ office: import('../src/shared/ipc').OfficeAPI; innerWidth: number; innerHeight: number; document: { querySelector(sel: string): { toDataURL(type: string): string } | null } } & Record<string, unknown>} PageGlobal
 */

/** fixed sizes (CSS px): the main window's content and the board window */
const MAIN_SIZE = { width: 1280, height: 800 };
const BOARD_BOUNDS = { width: 1280, height: 720 };
/** simulated time after the state goes in, in fixed steps */
const SETTLE_MS = 40_000;
const STEP_MS = 100;

/** @param {() => Promise<boolean>} fn @param {string} what */
async function until(fn, what, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** @param {ElectronApplication} app @param {(url: string) => boolean} match @param {string} what @returns {Promise<Page>} */
async function pageOf(app, match, what) {
  await until(async () => app.windows().some((p) => match(p.url())), what);
  const page = app.windows().find((p) => match(p.url()));
  if (!page) throw new Error(`no ${what}`);
  await page.waitForLoadState('domcontentloaded');
  return page;
}

/**
 * Fix the page's clock, pause its engine, give it the state, advance it in fixed steps and
 * return the canvas pixels as a PNG.
 * @param {Page} page @param {string} engineKey @param {string} canvasSel @param {VisualState} st
 * @returns {Promise<Buffer>}
 */
async function capture(page, engineKey, canvasSel, st) {
  const epoch = await page.evaluate(([h, m]) => new Date(2026, 0, 14, h, m, 0, 0).getTime(), st.at);
  await page.clock.setFixedTime(epoch);
  await until(() => page.evaluate((k) => !!(/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis)))[k], engineKey), `${engineKey} on the page`);
  const png = await page.evaluate(
    async ({ k, sel, agents, staff, now, settle, step }) => {
      const e = /** @type {E2EEngine} */ ((/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis)))[k]);
      e.setPaused(true);
      // the animation clocks ran in real time since the page loaded (an empty office): start
      // them at 0 so a pulse or a sway has the same phase in every run (internal fields, E2E only)
      if (!e.sim || typeof e.sim.time !== 'number' || typeof e.acc !== 'number') throw new Error('the engine has no sim.time / acc to reset');
      e.sim.time = 0;
      e.acc = 0;
      if (typeof e.roomT === 'number') e.roomT = 0;
      e.setStaff(staff);
      e.setAgents(agents.map((/** @type {import('../src/shared/types').AgentSnapshot} */ a) => ({ ...a, statusSince: now - 600_000, createdAt: now - 3_600_000, lastActivityAt: now - 5_000, turnStartedAt: now - 600_000, ...(a.currentTool ? { currentTool: { ...a.currentTool, startedAt: now - 20_000 } } : {}) })));
      for (let t = 0; t < settle; t += step) e.step(step);
      const c = (/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis))).document.querySelector(sel);
      if (!c) throw new Error(`no ${sel}`);
      return c.toDataURL('image/png');
    },
    { k: engineKey, sel: canvasSel, agents: st.agents, staff: st.staff, now: epoch, settle: SETTLE_MS, step: STEP_MS }
  );
  return Buffer.from(png.slice(png.indexOf(',') + 1), 'base64');
}

/** @param {string} stateName @returns {Promise<Map<string, Buffer>>} */
async function runState(stateName) {
  const st = VISUAL_STATES[stateName];
  if (!st) throw new Error(`no state ${stateName}`);
  const tmp = mkdtempSync(join(tmpdir(), 'agent-office-visual-'));
  const userData = join(tmp, 'userData');
  const claude = join(tmp, 'claude');
  mkdirSync(join(claude, 'projects'), { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ onboardingDone: true, demoMode: 'off', locale: 'zh-CN', sound: false }, null, 2));
  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, val] of Object.entries(process.env)) if (val !== undefined) env[k] = val;
  delete env.ELECTRON_RENDERER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  Object.assign(env, { AGENT_OFFICE_E2E: '1', AGENT_OFFICE_USER_DATA: userData, CLAUDE_CONFIG_DIR: claude });
  const app = await electron.launch({
    args: [root, '--no-sandbox', `--force-device-scale-factor=${scale}`],
    cwd: root,
    env
  });
  /** @type {Map<string, Buffer>} */
  const shots = new Map();
  try {
    const main = await pageOf(app, (u) => /index\.html/.test(u), 'the main window');
    await main.locator('[data-testid="app"][data-ready="true"]').waitFor({ timeout: 30_000 });
    // main window: a fixed content size
    await app.evaluate(({ BrowserWindow }, size) => {
      const w = BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().includes('index.html'));
      w?.setContentSize(size.width, size.height);
    }, MAIN_SIZE);
    await until(() => main.evaluate((s) => (/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis))).innerWidth === s.width && (/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis))).innerHeight === s.height, MAIN_SIZE), 'the main window size');
    // the widget in its office form
    await main.evaluate(async () => {
      await (/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis))).office.updateSettings({ widget: { form: 'office', placed: true, scale: 2 } });
      await (/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis))).office.setWidgetEnabled(true);
    });
    const widget = await pageOf(app, (u) => /widget\.html/.test(u), 'the widget window');
    // the board on the only display, then a fixed size
    const displayId = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().id);
    await main.evaluate((id) => (/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis))).office.setBoard?.(true, id), displayId);
    const board = await pageOf(app, (u) => /board\.html/.test(u), 'the board window');
    await board.locator('[data-testid="board"][data-ready="true"]').waitFor({ timeout: 30_000 });
    await app.evaluate(({ BrowserWindow }, b) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('board.html'));
      w?.setBounds({ x: 0, y: 0, ...b });
    }, BOARD_BOUNDS);
    await until(() => board.evaluate((s) => (/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis))).innerWidth === s.width && (/** @type {PageGlobal} */ (/** @type {unknown} */ (globalThis))).innerHeight === s.height, BOARD_BOUNDS), 'the board size');
    // let the late pushes (settings, staff, stats) land before the state goes in
    await new Promise((r) => setTimeout(r, 1500));
    /** @type {[string, Page, string, string][]} */
    const surfaces = [
      ['main', main, '__aoEngine', 'canvas.ao-office-canvas'],
      ['widget', widget, '__aoWidgetEngine', 'canvas.ao-widget-canvas'],
      ['board', board, '__aoBoardEngine', 'canvas.ao-board-canvas']
    ];
    for (const [surface, page, key, sel] of surfaces) {
      const name = `${surface}-${stateName}`;
      if (v.only && !name.includes(v.only)) continue;
      shots.set(name, await capture(page, key, sel, st));
    }
  } finally {
    await app.close().catch(() => {});
    rmSync(tmp, { recursive: true, force: true });
  }
  return shots;
}

mkdirSync(outDir, { recursive: true });
const rows = [];
let changed = 0;
for (const stateName of Object.keys(VISUAL_STATES)) {
  const shots = await runState(stateName);
  for (const [name, png] of shots) {
    const suffix = scale === 1 ? '' : `@${scale}x`;
    const outPath = join(outDir, `${name}${suffix}.png`);
    // re-encode: the stored file depends on the pixels only, not on the browser's PNG encoder
    const img = decodePng(png);
    writeFileSync(outPath, encodePng(img));
    if (v.update) {
      mkdirSync(baseDir, { recursive: true });
      copyFileSync(outPath, join(baseDir, `${name}.png`));
      rows.push({ name, result: 'updated', size: `${img.width}x${img.height}` });
      continue;
    }
    if (!compare) {
      rows.push({ name, result: 'written', size: `${img.width}x${img.height}`, path: outPath });
      continue;
    }
    const basePath = join(baseDir, `${name}.png`);
    if (!existsSync(basePath)) {
      changed++;
      rows.push({ name, result: 'NO BASELINE', size: `${img.width}x${img.height}` });
      continue;
    }
    const d = diffImages(decodePng(readFileSync(basePath)), img);
    if (d.differing === 0) {
      rows.push({ name, result: 'same', size: `${img.width}x${img.height}` });
      continue;
    }
    changed++;
    const diffPath = join(outDir, `${name}.diff.png`);
    if (d.diff) writeFileSync(diffPath, encodePng(d.diff));
    rows.push({
      name,
      result: d.sizeMismatch ? 'SIZE CHANGED' : 'CHANGED',
      size: `${img.width}x${img.height}`,
      pixels: d.differing,
      share: `${((d.differing / d.total) * 100).toFixed(2)}%`,
      box: d.box ? d.box.join(',') : '',
      diff: d.diff ? diffPath : ''
    });
  }
}
writeFileSync(join(outDir, 'report.json'), JSON.stringify(rows, null, 2));
console.table(rows);
if (compare && changed > 0) {
  console.error(`[visual] ${changed} picture(s) differ from tests/visual/baseline/. Look at the *.diff.png in ${outDir}; if the change is intended, run with --update and commit the new baseline.`);
  process.exitCode = 1;
}
