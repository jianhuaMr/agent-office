#!/usr/bin/env node
/**
 * E2E runner: `npm run test:e2e [-- <playwright test args>]`
 *
 *  1. builds the app (`electron-vite build`) unless `--no-build` or E2E_SKIP_BUILD=1
 *  2. runs `playwright test` (config: playwright.config.ts, specs: tests/e2e)
 *  3. on Linux without $DISPLAY, wraps it in `xvfb-run -a` with a 1920x1080x24 screen
 *
 * Examples:
 *   npm run test:e2e
 *   npm run test:e2e -- --no-build --grep boots
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

const argv = process.argv.slice(2);
const noBuild = argv.includes('--no-build') || process.env.E2E_SKIP_BUILD === '1';
const pwArgs = argv.filter((a) => a !== '--no-build');

/**
 * @param {string} cmd
 * @param {string[]} args
 * @returns {number}
 */
function run(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: process.env });
  if (res.error) {
    console.error(`[e2e] failed to start ${cmd}: ${res.error.message}`);
    return 1;
  }
  return res.status ?? 1;
}

if (!noBuild) {
  const evBin = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
  const code = run(process.execPath, [evBin, 'build']);
  if (code !== 0) process.exit(code);
}

const pwCli = require.resolve('@playwright/test/cli');
const testCmd = [process.execPath, pwCli, 'test', ...pwArgs];

const needsXvfb = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
if (needsXvfb) {
  const xvfb = ['/usr/bin/xvfb-run', '/usr/local/bin/xvfb-run'].find((p) => existsSync(p)) ?? 'xvfb-run';
  process.exit(run(xvfb, ['-a', '-s', '-screen 0 1920x1080x24', ...testCmd]));
} else {
  const [cmd, ...args] = testCmd;
  process.exit(run(/** @type {string} */ (cmd), args));
}
