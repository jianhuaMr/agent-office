#!/usr/bin/env node
/**
 * Screenshot a renderer page in headless Chromium — no Electron, no build needed.
 *
 * Starts a throwaway Vite dev server for the renderer (same config as the app, on a free
 * port), opens the page, waits, screenshots, shuts everything down. Pages without the
 * Electron preload get the OfficeAPI browser mock automatically (main.tsx / widget.tsx).
 *
 * Usage (also `npm run shot -- <args>`):
 *   node scripts/shot-playground.mjs --url-path /playground.html --out artifacts/screenshots/wp2/office.png
 *   node scripts/shot-playground.mjs --url-path "/index.html?scenario=busy" --out artifacts/screenshots/wp4/main.png \
 *        --width 1440 --height 900 --wait-ms 800 --wait-for "document.querySelector('[data-testid=agent-list]')"
 *
 * Options:
 *   --url-path <path>     page path + query, default /playground.html
 *   --out <file>          output PNG, default artifacts/screenshots/<page-name>.png.
 *                         "wp2/office" -> artifacts/screenshots/wp2/office.png ; paths starting with
 *                         "artifacts/", "./", "../" are relative to the repo root ; absolute paths as-is
 *   --width <px>          viewport width, default 1280
 *   --height <px>         viewport height, default 800
 *   --scale <n>           deviceScaleFactor, default 1
 *   --wait-ms <ms>        extra delay after load (+ after --wait-for), default 500
 *   --wait-for <js>       JS expression polled until truthy, e.g. "window.__playgroundReady === true"
 *                         (evaluated with the page CSP bypassed, so eval-free CSPs don't block it)
 *   --selector <css>      screenshot only this element
 *   --full-page           capture the full scrollable page
 *   --transparent         omit the default white background (for the transparent widget page)
 *   --base-url <url>      use an already running server (e.g. `npm run playground`) instead
 *   --strict              exit 1 if the page logged console errors / uncaught exceptions
 *   --timeout <ms>        navigation / wait-for timeout, default 30000
 *
 * Prints the absolute path of the PNG on success. Console errors/page errors are printed to stderr.
 */
import { mkdirSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { startRendererServer } from './lib/renderer-server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { values: v } = parseArgs({
  options: {
    'url-path': { type: 'string', default: '/playground.html' },
    out: { type: 'string' },
    width: { type: 'string', default: '1280' },
    height: { type: 'string', default: '800' },
    scale: { type: 'string', default: '1' },
    'wait-ms': { type: 'string', default: '500' },
    'wait-for': { type: 'string' },
    selector: { type: 'string' },
    'full-page': { type: 'boolean', default: false },
    transparent: { type: 'boolean', default: false },
    'base-url': { type: 'string' },
    strict: { type: 'boolean', default: false },
    timeout: { type: 'string', default: '30000' }
  }
});

const urlPath = (v['url-path'] ?? '/playground.html').startsWith('/') ? v['url-path'] ?? '' : `/${v['url-path']}`;
const pageName = basename(new URL(urlPath, 'http://x').pathname, '.html') || 'page';

/** @param {string | undefined} out */
function resolveOut(out) {
  if (!out) return join(root, 'artifacts', 'screenshots', `${pageName}.png`);
  const withExt = extname(out) ? out : `${out}.png`;
  if (isAbsolute(withExt)) return withExt;
  // "artifacts/...", "./x", "../x" -> relative to the repo root; anything else -> under artifacts/screenshots/
  return /^(artifacts[\\/]|\.{1,2}[\\/])/.test(withExt)
    ? resolve(root, withExt)
    : join(root, 'artifacts', 'screenshots', withExt);
}

const outPath = resolveOut(v.out);
const timeout = Number(v.timeout) || 30_000;

/** @type {Awaited<ReturnType<typeof startRendererServer>> | null} */
let rs = null;
/** @type {import('@playwright/test').Browser | null} */
let browser = null;
/** @type {string[]} */
const problems = [];

try {
  let base = v['base-url'];
  if (!base) {
    rs = await startRendererServer();
    base = rs.url;
  }
  browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: Number(v.width) || 1280, height: Number(v.height) || 800 },
    deviceScaleFactor: Number(v.scale) || 1,
    // the pages' CSP forbids eval, which Playwright's string `--wait-for` expressions need;
    // bypassing it here only affects this test browser, never the product's CSP
    bypassCSP: true
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));

  const url = base.replace(/\/$/, '') + urlPath;
  await page.goto(url, { waitUntil: 'load', timeout });
  // Vite may optimize deps and reload once on a cold cache: settle on network idle first.
  await page.waitForLoadState('networkidle', { timeout }).catch(() => {});
  if (v['wait-for']) await page.waitForFunction(v['wait-for'], undefined, { timeout });
  await page.waitForTimeout(Number(v['wait-ms']) || 0);

  mkdirSync(dirname(outPath), { recursive: true });
  const shotOpts = { path: outPath, omitBackground: v.transparent, timeout };
  if (v.selector) await page.locator(v.selector).first().screenshot(shotOpts);
  else await page.screenshot({ ...shotOpts, fullPage: v['full-page'] });

  for (const p of problems) console.error(`[shot] ${p}`);
  console.log(outPath);
  process.exitCode = v.strict && problems.length > 0 ? 1 : 0;
} catch (err) {
  for (const p of problems) console.error(`[shot] ${p}`);
  console.error(`[shot] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await rs?.close().catch(() => {});
}
