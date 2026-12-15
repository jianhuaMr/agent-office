#!/usr/bin/env node
/**
 * Performance check: launches the BUILT app (out/) in E2E mode with a temp userData + temp
 * CLAUDE_CONFIG_DIR, demo mode on plus two replayed fixture transcripts (8+ agents), then
 * samples `app.getAppMetrics()` once per second — first with the main window visible, then
 * with it hidden — and counts the agent updates the renderer receives (IPC volume).
 *
 * Usage (after `npm run build`):
 *   node scripts/perf-check.mjs [--seconds 15] [--json]
 *   xvfb-run -a -s "-screen 0 1920x1080x24" node scripts/perf-check.mjs   # Linux without a display
 *
 * Never touches ~/.claude: only the temp config dir is watched (E2E mode).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { _electron as electron } from '@playwright/test';

/** @typedef {import('@playwright/test').ElectronApplication} ElectronApplication */
/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {{ pushes: number, snapshots: number, feed: number }} PerfCounters */
/** @typedef {{ office: import('../src/shared/ipc').OfficeAPI, __perf: PerfCounters }} PerfWindow */
/** @typedef {{ cpuAvgPct: number, memPeakMB: number }} ProcessRow */
/** @typedef {{ metrics: Record<string, ProcessRow>, agentPushesPerSec?: number, snapshotsPerSec?: number, feedPerSec?: number }} Phase */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: v } = parseArgs({ options: { seconds: { type: 'string', default: '15' }, json: { type: 'boolean', default: false } } });
const SECONDS = Math.max(3, Number(v.seconds) || 15);
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** `globalThis` inside page.evaluate callbacks @returns {PerfWindow} */
const win = () => /** @type {PerfWindow} */ (/** @type {unknown} */ (globalThis));

const tmp = mkdtempSync(join(tmpdir(), 'agent-office-perf-'));
const userData = join(tmp, 'userData');
const configDir = join(tmp, 'claude');
mkdirSync(join(configDir, 'projects'), { recursive: true });
mkdirSync(userData, { recursive: true });
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ onboardingDone: true, demoMode: 'on', locale: 'zh-CN' }));

/** @type {Record<string, string>} */
const env = {};
for (const [k, val] of Object.entries(process.env)) if (val !== undefined) env[k] = val;
// never pick up a dev server or node-mode leftovers (same as tests/e2e/helpers.ts)
delete env.ELECTRON_RENDERER_URL;
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
Object.assign(env, { AGENT_OFFICE_E2E: '1', AGENT_OFFICE_USER_DATA: userData, CLAUDE_CONFIG_DIR: configDir });

/** @type {import('node:child_process').ChildProcess[]} */
const replays = [];
/** @param {string} src */
function replay(src) {
  const child = spawn(process.execPath, [join(ROOT, 'scripts', 'replay.mjs'), '--src', src, '--config', configDir, '--quiet', '--max-gap', '3'], {
    cwd: ROOT,
    stdio: 'ignore'
  });
  replays.push(child);
}

/**
 * Average CPU % and peak memory per process type over `seconds` one-second samples.
 * @param {ElectronApplication} app @param {number} seconds @param {number | undefined} rendererPid
 * @returns {Promise<Record<string, ProcessRow>>}
 */
async function sample(app, seconds, rendererPid) {
  await app.evaluate(({ app: a }) => a.getAppMetrics()); // reset the CPU counters
  /** @type {Map<string, { cpu: number, n: number, memMB: number }>} */
  const rows = new Map();
  for (let i = 0; i < seconds; i++) {
    await sleep(1000);
    const metrics = await app.evaluate(({ app: a }) =>
      a.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name, cpu: m.cpu.percentCPUUsage, mem: m.memory.workingSetSize }))
    );
    for (const m of metrics) {
      const key = m.pid === rendererPid ? 'Renderer (main window)' : m.type === 'Tab' ? 'Renderer (other)' : m.name ? `${m.type} (${m.name})` : m.type;
      const r = rows.get(key) ?? { cpu: 0, n: 0, memMB: 0 };
      r.cpu += m.cpu;
      r.n += 1;
      r.memMB = Math.max(r.memMB, Math.round(m.mem / 1024));
      rows.set(key, r);
    }
  }
  return Object.fromEntries([...rows].map(([k, r]) => [k, { cpuAvgPct: +(r.cpu / seconds).toFixed(1), memPeakMB: r.memMB }]));
}

/** @param {Page} page @returns {Promise<PerfCounters>} */
async function counters(page) {
  return page.evaluate(() => {
    const c = /** @type {PerfWindow} */ (/** @type {unknown} */ (globalThis)).__perf;
    const out = { pushes: c.pushes, snapshots: c.snapshots, feed: c.feed };
    c.pushes = c.snapshots = c.feed = 0;
    return out;
  });
}

const app = await electron.launch({ args: [ROOT, '--no-sandbox'], cwd: ROOT, env });
/** @type {{ agentsInOffice?: number, visible?: Phase, hidden?: Phase }} */
const result = {};
try {
  const page = await app.firstWindow();
  await page.locator('[data-testid="app"][data-ready="true"]').waitFor({ timeout: 20_000 });
  replay(join(ROOT, 'fixtures', 'transcripts', 'basic-cli.jsonl'));
  replay(join(ROOT, 'fixtures', 'transcripts', 'todo-and-subagent', '22222222-2222-4222-8222-222222222222.jsonl'));

  const deadline = Date.now() + 25_000;
  let agents = 0;
  while (Date.now() < deadline) {
    agents = await page.evaluate(async () => {
      const office = /** @type {PerfWindow} */ (/** @type {unknown} */ (globalThis)).office;
      return ((await office.getInitialState()).agents.full ?? []).filter((a) => a.status !== 'offline').length;
    });
    if (agents >= 8) break;
    await sleep(500);
  }
  result.agentsInOffice = agents;

  await page.evaluate(() => {
    const w = /** @type {PerfWindow} */ (/** @type {unknown} */ (globalThis));
    const c = (w.__perf = { pushes: 0, snapshots: 0, feed: 0 });
    w.office.onAgents((u) => {
      c.pushes += 1;
      c.snapshots += (u.full?.length ?? 0) + (u.upserts?.length ?? 0);
    });
    w.office.onFeed(() => (c.feed += 1));
  });
  const rendererPid = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId());

  await counters(page);
  result.visible = { metrics: await sample(app, SECONDS, rendererPid) };
  const cv = await counters(page);
  result.visible.agentPushesPerSec = +(cv.pushes / SECONDS).toFixed(1);
  result.visible.snapshotsPerSec = +(cv.snapshots / SECONDS).toFixed(1);
  result.visible.feedPerSec = +(cv.feed / SECONDS).toFixed(2);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.hide());
  await sleep(1000);
  await counters(page);
  result.hidden = { metrics: await sample(app, SECONDS, rendererPid) };
  const ch = await counters(page);
  result.hidden.agentPushesPerSec = +(ch.pushes / SECONDS).toFixed(1);
  result.hidden.snapshotsPerSec = +(ch.snapshots / SECONDS).toFixed(1);
  result.hidden.feedPerSec = +(ch.feed / SECONDS).toFixed(2);
} finally {
  for (const r of replays) r.kill();
  await app.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
}

if (v.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`agents in the office: ${result.agentsInOffice}, ${SECONDS} s per phase`);
  for (const phase of /** @type {const} */ (['visible', 'hidden'])) {
    const p = result[phase];
    if (!p) continue;
    console.log(`\n${phase}: agent updates ${p.agentPushesPerSec}/s (${p.snapshotsPerSec} snapshots/s), feed ${p.feedPerSec}/s`);
    for (const [k, m] of Object.entries(p.metrics)) console.log(`  ${k.padEnd(34)} CPU ${String(m.cpuAvgPct).padStart(5)} %   mem ${m.memPeakMB} MB`);
  }
}
