#!/usr/bin/env node
/**
 * Packaged-app smoke test: start a PACKAGED build (or any Electron executable), check that the
 * main window really comes up, keep it running for a while, then stop it.
 *
 *   node scripts/smoke-packaged.mjs <app> [--seconds <n>] [-- <extra args for the app>]
 *
 *   <app>  the executable, or a macOS `.app` bundle (its Contents/MacOS/<CFBundleExecutable>
 *          is started), e.g.
 *            release/mac-arm64/Agent Office.app
 *            release/linux-unpacked/agent-office
 *            release/win-unpacked/Agent Office.exe
 *          To try the script without packaging: `node_modules/.bin/electron -- .` after a build.
 *
 * Isolation (the same mechanism as tests/e2e/helpers.ts `launchApp`): the app runs in E2E mode
 * (AGENT_OFFICE_E2E=1) with a temp userData (AGENT_OFFICE_USER_DATA) and a temp
 * CLAUDE_CONFIG_DIR, so it reads and writes nothing outside one temp directory, watches no real
 * ~/.claude, starts no external program and uses the scripted fake SDK. The temp directory is
 * removed at the end.
 *
 * Assertions, in order (the first failure ends the run with exit code 1):
 *  1. the main process logs its boot line (`[agent-office] booted`, printed in E2E mode);
 *  2. the main window exists and its React UI is mounted: the app is started with
 *     `--remote-debugging-port=0`, the script finds the DevTools port (stderr line or the
 *     DevToolsActivePort file in userData), looks for a page target whose URL is index.html,
 *     and evaluates `[data-testid="app"][data-ready="true"]` in it over the DevTools protocol
 *     (needs the global WebSocket of Node >= 22; without it only the target is checked);
 *  3. the process is still running after `--seconds` (default 15) since launch.
 * Then the app is stopped (SIGTERM, SIGKILL after 10 s if it does not exit).
 *
 * `--no-sandbox` is passed on Linux only (CI containers may run as root); on macOS and Windows
 * the packaged app runs with the Chromium sandbox as users get it.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const BOOT_LINE = /\[agent-office\] booted/;
const DEVTOOLS_LINE = /DevTools listening on ws:\/\/[^:]+:(\d+)\//;

/* ----------------------------------- arguments ----------------------------------- */

/**
 * @param {string[]} argv
 * @returns {{ app: string, seconds: number, extra: string[] }}
 */
export function parseArgs(argv) {
  const dash = argv.indexOf('--');
  const own = dash === -1 ? argv : argv.slice(0, dash);
  const extra = dash === -1 ? [] : argv.slice(dash + 1);
  let seconds = 15;
  /** @type {string | undefined} */
  let app;
  for (let i = 0; i < own.length; i++) {
    const a = /** @type {string} */ (own[i]);
    if (a === '--seconds') {
      seconds = Number(own[++i]);
      if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`--seconds needs a positive number`);
    } else if (a.startsWith('--')) {
      throw new Error(`unknown option ${a}`);
    } else if (app === undefined) {
      app = a;
    } else {
      throw new Error(`unexpected argument ${a}`);
    }
  }
  if (!app) throw new Error('usage: node scripts/smoke-packaged.mjs <app> [--seconds <n>] [-- <extra args>]');
  return { app, seconds, extra };
}

/**
 * The executable to start: a `.app` bundle resolves to Contents/MacOS/<CFBundleExecutable>
 * (Info.plist), else to the only file in Contents/MacOS; anything else is used as given.
 * @param {string} app
 * @returns {string}
 */
export function resolveExecutable(app) {
  const p = resolve(app);
  if (!existsSync(p)) throw new Error(`not found: ${p}`);
  if (!(p.endsWith('.app') && statSync(p).isDirectory())) return p;
  const macos = join(p, 'Contents', 'MacOS');
  const plist = join(p, 'Contents', 'Info.plist');
  if (existsSync(plist)) {
    const m = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(plist, 'utf8'));
    if (m?.[1] && existsSync(join(macos, m[1]))) return join(macos, m[1]);
  }
  const files = existsSync(macos) ? readdirSync(macos) : [];
  if (files.length === 1) return join(macos, /** @type {string} */ (files[0]));
  throw new Error(`cannot find the executable of ${p} (Contents/MacOS: ${files.join(', ') || 'missing'})`);
}

/* ------------------------------------- helpers ------------------------------------- */

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * GET http://127.0.0.1:<port><path> as JSON (plain node:http: never goes through a proxy).
 * @param {number} port
 * @param {string} path
 * @returns {Promise<unknown>}
 */
function getJson(port, path) {
  return new Promise((resolvePromise, reject) => {
    const req = get({ host: '127.0.0.1', port, path, timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolvePromise(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

/**
 * Evaluate an expression in a page over the DevTools protocol.
 * @param {string} wsUrl
 * @param {string} expression
 * @returns {Promise<unknown>}
 */
function cdpEvaluate(wsUrl, expression) {
  return new Promise((resolvePromise, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('DevTools evaluate timed out'));
    }, 5000);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(msg.error.message));
      else resolvePromise(msg.result?.result?.value);
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('DevTools WebSocket error'));
    });
  });
}

/* --------------------------------------- run --------------------------------------- */

/**
 * @param {{ app: string, seconds: number, extra: string[] }} opts
 * @returns {Promise<number>} exit code
 */
export async function smoke({ app, seconds, extra }) {
  const exe = resolveExecutable(app);
  const root = mkdtempSync(join(tmpdir(), 'agent-office-smoke-'));
  const userData = join(root, 'userData');
  const claudeDir = join(root, 'claude');
  mkdirSync(userData, { recursive: true });
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });

  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env.ELECTRON_RENDERER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  Object.assign(env, { AGENT_OFFICE_E2E: '1', AGENT_OFFICE_USER_DATA: userData, CLAUDE_CONFIG_DIR: claudeDir });

  const args = [...extra, '--remote-debugging-port=0', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  const log = (/** @type {string} */ m) => console.log(`[smoke] ${m}`);
  log(`starting ${exe} ${args.join(' ')}`);
  log(`temp dir ${root}`);

  const started = Date.now();
  const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  /** @type {string[]} */
  const output = [];
  /** @type {number | null | undefined} */
  let exitCode;
  /** @type {string | null} */
  let exitSignal = null;
  /** @type {Error | undefined} */
  let spawnError;
  child.on('error', (err) => (spawnError = err));
  child.on('exit', (code, signal) => {
    exitCode = code;
    exitSignal = signal;
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (/** @type {string} */ chunk) => {
      for (const line of chunk.split('\n')) if (line.trim()) output.push(line);
    });
  }
  const running = () => exitCode === undefined && !spawnError;
  const exited = () => (spawnError ? `failed to start: ${spawnError.message}` : `exited (code ${exitCode}, signal ${exitSignal})`);

  /** @param {string} what @param {() => Promise<unknown>} probe @param {number} timeoutMs */
  async function waitFor(what, probe, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!running()) throw new Error(`the app ${exited()} while waiting for ${what}`);
      const v = await probe().catch(() => undefined);
      if (v) return v;
      await sleep(250);
    }
    throw new Error(`${what}: not seen within ${timeoutMs / 1000} s`);
  }

  let failure = '';
  try {
    await waitFor('the boot line', async () => output.some((l) => BOOT_LINE.test(l)), 30_000);
    log('boot line seen');

    const port = /** @type {number} */ (
      await waitFor(
        'the DevTools port',
        async () => {
          for (const l of output) {
            const m = DEVTOOLS_LINE.exec(l);
            if (m) return Number(m[1]);
          }
          const f = join(userData, 'DevToolsActivePort');
          return existsSync(f) ? Number(readFileSync(f, 'utf8').split('\n')[0]) || undefined : undefined;
        },
        15_000
      )
    );
    const target = /** @type {{ url: string, webSocketDebuggerUrl?: string }} */ (
      await waitFor(
        'the main window (a page target at index.html)',
        async () => {
          const list = /** @type {{ type: string, url: string }[]} */ (await getJson(port, '/json/list'));
          return list.find((t) => t.type === 'page' && /\/index\.html(\?|#|$)/.test(t.url));
        },
        15_000
      )
    );
    log(`main window: ${target.url}`);

    if (typeof WebSocket === 'function' && target.webSocketDebuggerUrl) {
      const wsUrl = target.webSocketDebuggerUrl;
      await waitFor(
        'the UI to be mounted ([data-testid="app"][data-ready="true"])',
        async () => (await cdpEvaluate(wsUrl, `!!document.querySelector('[data-testid="app"][data-ready="true"]')`)) === true,
        20_000
      );
      log('UI mounted');
    } else {
      log('no global WebSocket (or no debugger URL): the UI mount check is skipped, the window target is the assertion');
    }

    const left = started + seconds * 1000 - Date.now();
    if (left > 0) {
      log(`keeping it running for ${Math.ceil(left / 1000)} more s`);
      const until = Date.now() + left;
      while (Date.now() < until && running()) await sleep(250);
    }
    if (!running()) throw new Error(`the app ${exited()} before ${seconds} s`);
    log(`still running after ${Math.round((Date.now() - started) / 1000)} s`);
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }

  // stop it
  if (running()) {
    child.kill('SIGTERM');
    const deadline = Date.now() + 10_000;
    while (running() && Date.now() < deadline) await sleep(100);
    if (running()) {
      log('did not exit within 10 s of SIGTERM: SIGKILL');
      child.kill('SIGKILL');
      while (running()) await sleep(100);
    }
    log(`stopped (${exited()})`);
  }
  rmSync(root, { recursive: true, force: true });

  if (failure) {
    console.error(`[smoke] FAILED: ${failure}`);
    console.error('[smoke] app output (last 200 lines):');
    for (const l of output.slice(-200)) console.error(`  ${l}`);
    return 1;
  }
  log('PASSED');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
    resolveExecutable(opts.app);
  } catch (err) {
    console.error(`[smoke] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  process.exit(await smoke(opts));
}
