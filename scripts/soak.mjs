#!/usr/bin/env node
/**
 * Soak run (not part of CI): launches the BUILT app (out/) in E2E mode with a temp userData + temp
 * CLAUDE_CONFIG_DIR, the main window on the office and the mini-office widget shown, and keeps
 * synthetic activity going for --minutes: in every cycle each lane replays one fixture transcript
 * into the temp config dir (fixtures/transcripts, sped up), then nothing is written for --idle
 * seconds; after --settle of those seconds (agents finish, walk back, sit down) the office counts
 * as quiet. Session ids come from a small pool per lane, so the same agents come back
 * instead of new ones piling up.
 *
 * Every --interval seconds it samples `app.getAppMetrics()` (working set of every app process,
 * cumulative CPU seconds), the private memory of every app process where the platform gives it
 * (Linux: RssAnon from /proc; Windows: privateBytes) and the engines' debug counters (frames painted, loop wakes; the
 * E2E-only `__aoEngine` / `__aoWidgetEngine` hooks). At the end it prints start/end numbers and
 * fails (exit code 1) on a breach of the limits below; see docs/SOAK.md for why they are what
 * they are.
 *
 * Usage (after `npm run build`):
 *   node scripts/soak.mjs [--minutes 60] [--interval 10] [--lanes 2] [--idle 180] [--settle 90] [--speed 4]
 *   xvfb-run -a -s "-screen 0 1920x1080x24" node scripts/soak.mjs --minutes 480   # Linux without a display
 *
 * Limits (all overridable):
 *   --max-rss-mb <n>      total working set of all app processes, any sample        (default 1500)
 *   --max-slope-mb-h <n>  growth of the total private memory (the working set where the platform
 *                         has no private figure: macOS), least squares over the later half of
 *                         the run (default 30 MB per hour)
 *   --warmup <min>        the slope never starts before this (default 5)
 *   --max-cpu-pct <n>     CPU time of all app processes ÷ wall time, whole run       (default 40)
 *   --max-idle-fps <n>    main-window frames per second during the quiet phases   (default 12.5:
 *                         quiet is not still: the fixtures leave agents waiting, failed or
 *                         delivered, idle people get up for a coffee (walking: 30 fps), breathe
 *                         and blink; long waits and naps step on the 4 fps slow clock instead of
 *                         holding the 12 fps ambient tier; a static office drawing nothing is
 *                         checked by the engine e2e spec)
 *   --max-fps <n>         main-window frames per second over the whole run           (default 31)
 *   --demo                demo agents on as well (more motion)
 *   --json <file>         also write every sample and the summary to this file
 *
 * Never touches ~/.claude: only the temp config dir is watched (E2E mode). Prints no transcript
 * text: fixtures are synthetic, and only counters are read back.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { _electron as electron } from '@playwright/test';
import { growth, privateKB, slope } from './lib/soak-stats.mjs';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {{ frames: number, ticks: number, tier: string, actors: number }} EngineCounters */
/** @typedef {{ t: number, phase: 'busy' | 'settling' | 'quiet', rssMB: number, privMB: number | null, byType: Record<string, number>, privByType: Record<string, number> | null, cpuS: number, main: EngineCounters | null, widget: EngineCounters | null, heapMB: number | null }} Sample */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(ROOT, 'fixtures', 'transcripts');
const { values: v } = parseArgs({
  options: {
    minutes: { type: 'string', default: '60' },
    interval: { type: 'string', default: '10' },
    lanes: { type: 'string', default: '2' },
    pool: { type: 'string', default: '3' },
    idle: { type: 'string', default: '180' },
    settle: { type: 'string', default: '90' },
    speed: { type: 'string', default: '4' },
    warmup: { type: 'string', default: '5' },
    'max-rss-mb': { type: 'string', default: '1500' },
    'max-slope-mb-h': { type: 'string', default: '30' },
    'max-cpu-pct': { type: 'string', default: '40' },
    'max-idle-fps': { type: 'string', default: '12.5' },
    'max-fps': { type: 'string', default: '31' },
    demo: { type: 'boolean', default: false },
    json: { type: 'string' }
  }
});
/** @param {string | undefined} s @param {number} d @param {number} [min] */
const num = (s, d, min = 0) => Math.max(min, Number.isFinite(Number(s)) ? Number(s) : d);
const MINUTES = num(v.minutes, 60, 0.5);
const INTERVAL_S = num(v.interval, 10, 1);
const LANES = Math.round(num(v.lanes, 2, 1));
const POOL = Math.round(num(v.pool, 3, 1));
const IDLE_S = num(v.idle, 180, 0);
const SETTLE_S = Math.min(num(v.settle, 90, 0), IDLE_S);
const SPEED = num(v.speed, 4, 0.1);
const WARMUP_MIN = num(v.warmup, 5);
const LIMITS = {
  rssMB: num(v['max-rss-mb'], 1500),
  slopeMBh: num(v['max-slope-mb-h'], 30),
  cpuPct: num(v['max-cpu-pct'], 40),
  idleFps: num(v['max-idle-fps'], 12.5),
  fps: num(v['max-fps'], 31)
};

/** Synthetic fixture transcripts, replayed in turn (subagents come along). */
const SOURCES = [
  join(FIXTURES, 'basic-cli.jsonl'),
  join(FIXTURES, 'todo-and-subagent', '22222222-2222-4222-8222-222222222222.jsonl'),
  join(FIXTURES, 'permission-wait.jsonl'),
  join(FIXTURES, 'thinking-delivery.jsonl'),
  join(FIXTURES, 'api-error.jsonl')
];

/** /proc/<pid>/status of an app process (linux), null when gone @param {number} pid */
function procStatus(pid) {
  try {
    return readFileSync(`/proc/${pid}/status`, 'utf8');
  } catch {
    return null;
  }
}
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const elapsedS = () => (Date.now() - t0) / 1000;
/** @param {number} s */
const clock = (s) => `${String(Math.floor(s / 60)).padStart(3)}m${String(Math.floor(s % 60)).padStart(2, '0')}s`;

const tmp = mkdtempSync(join(tmpdir(), 'agent-office-soak-'));
const userData = join(tmp, 'userData');
const configDir = join(tmp, 'claude');
mkdirSync(join(configDir, 'projects'), { recursive: true });
mkdirSync(userData, { recursive: true });
writeFileSync(
  join(userData, 'settings.json'),
  JSON.stringify({
    onboardingDone: true,
    demoMode: v.demo ? 'on' : 'off',
    locale: 'zh-CN',
    // the mini-office widget is shown from the start, so both engines run all along
    widget: {
      enabled: true,
      alwaysOnTop: true,
      clickThrough: true,
      scale: 2,
      form: 'office',
      placed: true,
      placement: { anchor: 'bottom-right', offsetX: 16, offsetY: 16 },
      rosterMax: 8,
      awayDigest: true
    }
  })
);

/** @type {Record<string, string>} */
const env = {};
for (const [k, val] of Object.entries(process.env)) if (val !== undefined) env[k] = val;
// never pick up a dev server or node-mode leftovers (same as tests/e2e/helpers.ts)
delete env.ELECTRON_RENDERER_URL;
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
Object.assign(env, {
  AGENT_OFFICE_E2E: '1',
  AGENT_OFFICE_USER_DATA: userData,
  CLAUDE_CONFIG_DIR: configDir
});

/** @type {Set<import('node:child_process').ChildProcess>} */
const replays = new Set();
/** pool of session ids per lane: the same agents come back cycle after cycle */
const pools = Array.from({ length: LANES }, () => Array.from({ length: POOL }, () => randomUUID()));

/** @param {string} src @param {string} session @returns {Promise<void>} */
function replay(src, session) {
  return new Promise((done) => {
    const child = spawn(
      process.execPath,
      [join(ROOT, 'scripts', 'replay.mjs'), '--src', src, '--config', configDir, '--session', session, '--speed', String(SPEED), '--max-gap', '3', '--quiet', '--fresh-ids'],
      {
        cwd: ROOT,
        stdio: 'ignore'
      }
    );
    replays.add(child);
    child.on('exit', () => {
      replays.delete(child);
      done();
    });
  });
}

/** @type {'busy' | 'settling' | 'quiet'} */
let phase = 'busy';
let stopping = false;
let cycles = 0;
async function driveActivity() {
  for (let c = 0; !stopping; c++) {
    phase = 'busy';
    await Promise.all(
      pools.map((pool, lane) => replay(/** @type {string} */ (SOURCES[(c + lane) % SOURCES.length]), /** @type {string} */ (pool[c % pool.length])))
    );
    if (stopping) break;
    cycles = c + 1;
    // agents finish, hold "done", walk back and sit down: only after that is the office quiet
    phase = 'settling';
    const quietAt = Date.now() + SETTLE_S * 1000;
    const until = Date.now() + IDLE_S * 1000;
    while (!stopping && Date.now() < until) {
      if (Date.now() >= quietAt) phase = 'quiet';
      await sleep(250);
    }
  }
}

/** @param {Page | undefined} page @param {string} name @returns {Promise<EngineCounters | null>} */
async function engine(page, name) {
  if (!page || page.isClosed()) return null;
  return page
    .evaluate((n) => {
      const e = /** @type {Record<string, { debugState(): EngineCounters } | undefined>} */ (/** @type {unknown} */ (globalThis))[n];
      if (!e) return null;
      const s = e.debugState();
      return {
        frames: s.frames,
        ticks: s.ticks,
        tier: s.tier,
        actors: s.actors
      };
    }, name)
    .catch(() => null);
}

const app = await electron.launch({
  args: [ROOT, '--no-sandbox', '--enable-precise-memory-info'],
  cwd: ROOT,
  env
});
/** @type {Sample[]} */
const samples = [];
let failure = '';
try {
  const isWidget = (/** @type {Page} */ p) => /widget\.html/.test(p.url());
  let main = app.windows().find((p) => !isWidget(p));
  while (!main) {
    await app.waitForEvent('window');
    main = app.windows().find((p) => !isWidget(p));
  }
  await main.locator('[data-testid="app"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const widgetDeadline = Date.now() + 15_000;
  let widget = app.windows().find(isWidget);
  while (!widget && Date.now() < widgetDeadline) {
    await sleep(250);
    widget = app.windows().find(isWidget);
  }
  if (!widget) console.log('note: the widget window did not open; only the main window is measured');

  console.log(
    `soak: ${MINUTES} min, sample every ${INTERVAL_S} s, ${LANES} lane(s) × ${POOL} session(s), ${SPEED}x replays then ${IDLE_S} s without writes (quiet after ${SETTLE_S} s), demo ${v.demo ? 'on' : 'off'}`
  );
  const activity = driveActivity();
  const endAt = t0 + MINUTES * 60_000;
  await app.evaluate(({ app: a }) => a.getAppMetrics()); // first call primes the CPU counters
  while (Date.now() < endAt) {
    const metrics = await app.evaluate(({ app: a }) =>
      a.getAppMetrics().map((m) => ({
        type: m.type,
        pid: m.pid,
        mem: m.memory.workingSetSize,
        privateBytes: m.memory.privateBytes,
        cpu: m.cpu.cumulativeCPUUsage ?? 0
      }))
    );
    /** @type {Record<string, number>} */
    const byType = {};
    /** @type {Record<string, number> | null} */
    let privByType = {};
    let rssKB = 0;
    let privKB = 0;
    let cpuS = 0;
    for (const m of metrics) {
      byType[m.type] = Math.round(((byType[m.type] ?? 0) + m.mem / 1024) * 10) / 10;
      rssKB += m.mem;
      cpuS += m.cpu;
      const priv = privateKB(process.platform, m, process.platform === 'linux' ? procStatus(m.pid) : null);
      if (priv === null || !privByType) privByType = null;
      else {
        privByType[m.type] = Math.round(((privByType[m.type] ?? 0) + priv / 1024) * 10) / 10;
        privKB += priv;
      }
    }
    const heap = await main
      .evaluate(() => {
        const p = /** @type {{ memory?: { usedJSHeapSize: number } }} */ (/** @type {unknown} */ (performance));
        return p.memory ? p.memory.usedJSHeapSize / 1048576 : null;
      })
      .catch(() => null);
    /** @type {Sample} */
    const s = {
      t: Math.round(elapsedS()),
      phase,
      rssMB: Math.round(rssKB / 102.4) / 10,
      privMB: privByType ? Math.round(privKB / 102.4) / 10 : null,
      byType,
      privByType,
      cpuS: Math.round(cpuS * 10) / 10,
      main: await engine(main, '__aoEngine'),
      widget: await engine(widget, '__aoWidgetEngine'),
      heapMB: heap === null ? null : Math.round(heap * 10) / 10
    };
    samples.push(s);
    console.log(
      `${clock(s.t)} ${s.phase.padEnd(8)} rss ${String(s.rssMB).padStart(7)} MB  private ${String(s.privMB ?? '-').padStart(6)} MB  cpu ${String(s.cpuS).padStart(7)} s  ` +
        `main frames ${s.main?.frames ?? '-'} (${s.main?.tier ?? '-'}, ${s.main?.actors ?? '-'} actors)  widget frames ${s.widget?.frames ?? '-'} (${s.widget?.tier ?? '-'})  heap ${s.heapMB ?? '-'} MB`
    );
    if (s.rssMB > LIMITS.rssMB) {
      failure = `total working set ${s.rssMB} MB > ${LIMITS.rssMB} MB at ${clock(s.t)}`;
      break;
    }
    await sleep(Math.min(INTERVAL_S * 1000, Math.max(0, endAt - Date.now())));
  }
  stopping = true;
  for (const r of replays) r.kill();
  await activity;
} finally {
  stopping = true;
  for (const r of replays) r.kill();
  await app.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
}

/* ---------------------------------------------------------------------------------- */
/* summary                                                                            */
/* ---------------------------------------------------------------------------------- */

const first = samples[0];
const last = samples[samples.length - 1];
if (!first || !last || samples.length < 3) {
  console.error('soak: too few samples');
  process.exit(1);
}
const mem = growth(samples, WARMUP_MIN * 60);
const steady = samples.filter((s) => s.t >= mem.fromS);
const heapPts = steady.filter((s) => s.heapMB !== null).map((s) => /** @type {[number, number]} */ ([s.t, /** @type {number} */ (s.heapMB)]));
const heapSlopeMBh = Math.round(slope(heapPts) * 3600 * 10) / 10;
/** least squares slope over the whole run after the warm-up, for information @param {(s: Sample) => number | null} y */
const wholeSlope = (y) => {
  const pts = /** @type {[number, number][]} */ (samples.filter((s) => s.t >= WARMUP_MIN * 60 && y(s) !== null).map((s) => [s.t, y(s)]));
  return Math.round(slope(pts) * 3600 * 10) / 10;
};
const wallS = last.t - first.t;
const cpuS = Math.round((last.cpuS - first.cpuS) * 10) / 10;
const cpuPct = wallS > 0 ? Math.round((cpuS / wallS) * 1000) / 10 : 0;
/** @param {'main' | 'widget'} which */
const fps = (which) => {
  const a = first[which];
  const b = last[which];
  return a && b && wallS > 0 ? Math.round(((b.frames - a.frames) / wallS) * 100) / 100 : null;
};
/** frames per second over consecutive sample pairs that both fall in a quiet phase (settled, no replay running) @param {'main' | 'widget'} which */
function idleFps(which) {
  let frames = 0;
  let secs = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const fa = a?.[which];
    const fb = b?.[which];
    if (!a || !b || !fa || !fb || a.phase !== 'quiet' || b.phase !== 'quiet') continue;
    frames += fb.frames - fa.frames;
    secs += b.t - a.t;
  }
  return secs > 0 ? { fps: Math.round((frames / secs) * 100) / 100, seconds: secs } : null;
}
const peakRss = Math.max(...samples.map((s) => s.rssMB));
const summary = {
  minutes: Math.round((wallS / 60) * 10) / 10,
  samples: samples.length,
  cycles,
  rssMB: {
    start: first.rssMB,
    end: last.rssMB,
    peak: peakRss,
    slopeMBh: mem.wsSlopeMBh,
    wholeSlopeMBh: wholeSlope((s) => s.rssMB),
    byTypeStart: first.byType,
    byTypeEnd: last.byType
  },
  privateMB: {
    start: first.privMB,
    end: last.privMB,
    wholeSlopeMBh: wholeSlope((s) => s.privMB),
    byTypeStart: first.privByType,
    byTypeEnd: last.privByType
  },
  growth: mem,
  heapMB: { start: first.heapMB, end: last.heapMB, slopeMBh: heapSlopeMBh },
  cpu: { seconds: cpuS, avgPct: cpuPct },
  main: {
    frames: last.main && first.main ? last.main.frames - first.main.frames : null,
    ticks: last.main && first.main ? last.main.ticks - first.main.ticks : null,
    fps: fps('main'),
    idle: idleFps('main')
  },
  widget: {
    frames: last.widget && first.widget ? last.widget.frames - first.widget.frames : null,
    ticks: last.widget && first.widget ? last.widget.ticks - first.widget.ticks : null,
    fps: fps('widget'),
    idle: idleFps('widget')
  },
  limits: LIMITS
};

/** @type {string[]} */
const breaches = [];
if (failure) breaches.push(failure);
if (peakRss > LIMITS.rssMB && !failure) breaches.push(`peak working set ${peakRss} MB > ${LIMITS.rssMB} MB`);
if (steady.length >= 3 && mem.slopeMBh > LIMITS.slopeMBh)
  breaches.push(`${mem.basis} memory grows ${mem.slopeMBh} MB/h > ${LIMITS.slopeMBh} MB/h over the later half of the run (from ${clock(mem.fromS).trim()})`);
if (cpuPct > LIMITS.cpuPct) breaches.push(`CPU ${cpuPct} % > ${LIMITS.cpuPct} %`);
if (summary.main.fps !== null && summary.main.fps > LIMITS.fps) breaches.push(`main window ${summary.main.fps} fps > ${LIMITS.fps} fps`);
if (summary.main.idle && summary.main.idle.fps > LIMITS.idleFps) breaches.push(`main window ${summary.main.idle.fps} fps while quiet > ${LIMITS.idleFps} fps`);

if (v.json) writeFileSync(resolve(v.json), JSON.stringify({ summary, breaches, samples }, null, 2));
console.log('\nsummary');
console.log(`  run            ${summary.minutes} min, ${summary.samples} samples, ${cycles} activity cycles`);
console.log(
  `  working set    start ${first.rssMB} MB, end ${last.rssMB} MB, peak ${peakRss} MB, slope ${mem.wsSlopeMBh} MB/h later half (${summary.rssMB.wholeSlopeMBh} MB/h after the ${WARMUP_MIN} min warm-up)`
);
if (first.privMB !== null || last.privMB !== null)
  console.log(`  private        start ${first.privMB ?? '-'} MB, end ${last.privMB ?? '-'} MB, ${summary.privateMB.wholeSlopeMBh} MB/h after the warm-up`);
console.log(`  growth         ${mem.slopeMBh} MB/h of ${mem.basis} memory over the later half (from ${clock(mem.fromS).trim()}, ${mem.samples} samples)`);
console.log(`  JS heap (main) start ${first.heapMB ?? '-'} MB, end ${last.heapMB ?? '-'} MB, slope ${heapSlopeMBh} MB/h`);
console.log(`  CPU            ${cpuS} s over ${wallS} s (${cpuPct} % of one core, all processes)`);
for (const which of /** @type {const} */ (['main', 'widget'])) {
  const w = summary[which];
  console.log(
    `  ${which.padEnd(14)} ${w.frames ?? '-'} frames, ${w.ticks ?? '-'} wakes, ${w.fps ?? '-'} fps overall, ${w.idle ? `${w.idle.fps} fps over ${w.idle.seconds} s quiet` : 'no quiet window sampled'}`
  );
}
if (breaches.length) {
  console.log(`\nFAIL\n  ${breaches.join('\n  ')}`);
  process.exit(1);
}
console.log('\nPASS');
