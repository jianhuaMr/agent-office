#!/usr/bin/env node
/**
 * Checks a packaged macOS `.app` (macOS only; used by the CI `macos` job and the macOS leg of
 * the release workflow), then optionally smoke-tests it.
 *
 *   node scripts/verify-mac-app.mjs <App.app> [--smoke <seconds>]
 *
 * Assertions (any failure: exit code 1, the smoke test is not run):
 *  - `codesign -dv` shows an ad-hoc signature made by codesign over the whole bundle:
 *    `Signature=adhoc`, not only the linker's signature (`linker-signed`), Info.plist bound,
 *    sealed resources, and the app's own identifier (electron-builder.yml `appId`, not
 *    `Electron`) — see electron-builder.yml `mac.identity: '-'`;
 *  - `codesign --verify --deep --strict` passes;
 *  - Info.plist (read with `plutil`) carries the identifier, LSMinimumSystemVersion and the
 *    purpose strings of electron-builder.yml `mac.extendInfo` (`INFO_PLIST_KEYS`), and no
 *    LSUIElement (the app keeps its Dock icon).
 * Printed for information only: the full `codesign -dv --verbose=4` output, the slices of the
 * main executable (`lipo -archs`), and `spctl --assess --type execute` (Gatekeeper's verdict).
 * An ad-hoc signed app that is not notarized is EXPECTED to be rejected by spctl; that is why
 * a person opens it once with "Open Anyway" (README), so spctl never fails this script.
 *
 * `--smoke <seconds>`: afterwards run scripts/smoke-packaged.mjs on the app, but only when its
 * executable has a slice for this machine's architecture (an x64-only app is not started on an
 * Apple silicon runner; a universal app runs its arm64 slice there).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveExecutable } from './smoke-packaged.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string[]} argv
 * @returns {{ app: string, smokeSeconds: number | null }}
 */
export function parseArgs(argv) {
  /** @type {string | undefined} */
  let app;
  /** @type {number | null} */
  let smokeSeconds = null;
  for (let i = 0; i < argv.length; i++) {
    const a = /** @type {string} */ (argv[i]);
    if (a === '--smoke') {
      smokeSeconds = Number(argv[++i]);
      if (!Number.isFinite(smokeSeconds) || smokeSeconds <= 0) throw new Error('--smoke needs a positive number of seconds');
    } else if (a.startsWith('--')) {
      throw new Error(`unknown option ${a}`);
    } else if (app === undefined) {
      app = a;
    } else {
      throw new Error(`unexpected argument ${a}`);
    }
  }
  if (!app) throw new Error('usage: node scripts/verify-mac-app.mjs <App.app> [--smoke <seconds>]');
  return { app, smokeSeconds };
}

/**
 * The app's bundle identifier as configured (`appId:` in electron-builder.yml).
 * @param {string} yaml
 * @returns {string | null}
 */
export function appIdFromConfig(yaml) {
  const m = /^appId:[ \t]*['"]?([A-Za-z0-9.-]+)['"]?[ \t]*$/m.exec(yaml);
  return m?.[1] ?? null;
}

/**
 * What is wrong with the signature described by `codesign -dv --verbose=4` (its stderr), for an
 * app that must be ad-hoc signed over the whole bundle. Empty when it is fine.
 * @param {string} display
 * @param {string} identifier  the expected bundle identifier
 * @returns {string[]}
 */
export function signatureProblems(display, identifier) {
  /** @type {string[]} */
  const problems = [];
  /** @param {string} key */
  const field = (key) => {
    const m = new RegExp(`^${key}=(.*)$`, 'm').exec(display);
    return m ? (m[1] ?? '').trim() : null;
  };
  const signature = field('Signature');
  if (signature !== 'adhoc') problems.push(`Signature is ${signature ?? 'missing'}, expected adhoc`);
  const id = field('Identifier');
  if (id !== identifier) problems.push(`Identifier is ${id ?? 'missing'}, expected ${identifier}`);
  const flags = /^CodeDirectory .*flags=\S*\(([^)]*)\)/m.exec(display)?.[1] ?? '';
  if (flags.split(',').includes('linker-signed')) problems.push('only the linker\u2019s signature (flags include linker-signed)');
  // bound: `Info.plist entries=<n>`; not: `Info.plist=not bound`
  const plist = /^Info\.plist[ =](.*)$/m.exec(display)?.[0];
  if (!plist || !/^Info\.plist entries=\d+/.test(plist)) problems.push(`${plist ?? 'Info.plist line missing'}, expected Info.plist entries=<n>`);
  // sealed: `Sealed Resources version=2 rules=… files=…`; not: `Sealed Resources=none`
  const sealed = /^Sealed Resources[ =](.*)$/m.exec(display)?.[0];
  if (!sealed || !/^Sealed Resources version=\d+/.test(sealed)) problems.push(`${sealed ?? 'Sealed Resources line missing'}, expected Sealed Resources version=<n>`);
  return problems;
}

/** Info.plist keys electron-builder.yml `mac` must put into the app (non-empty strings). */
export const INFO_PLIST_KEYS = Object.freeze([
  'LSMinimumSystemVersion',
  'NSDocumentsFolderUsageDescription',
  'NSDesktopFolderUsageDescription',
  'NSDownloadsFolderUsageDescription',
  'NSRemovableVolumesUsageDescription',
  'NSNetworkVolumesUsageDescription',
  'NSAppleEventsUsageDescription'
]);

/**
 * What is wrong with the app's Info.plist (as JSON, from `plutil -convert json`). Empty when fine.
 * @param {unknown} plist
 * @param {string} identifier  the expected CFBundleIdentifier
 * @returns {string[]}
 */
export function infoPlistProblems(plist, identifier) {
  if (!plist || typeof plist !== 'object') return ['Info.plist could not be read'];
  const p = /** @type {Record<string, unknown>} */ (plist);
  /** @type {string[]} */
  const problems = [];
  if (p.CFBundleIdentifier !== identifier) problems.push(`CFBundleIdentifier is ${String(p.CFBundleIdentifier)}, expected ${identifier}`);
  for (const key of INFO_PLIST_KEYS) {
    const v = p[key];
    if (typeof v !== 'string' || !v.trim()) problems.push(`Info.plist has no ${key}`);
  }
  if ('LSUIElement' in p) problems.push('Info.plist sets LSUIElement (the app would lose its Dock icon)');
  return problems;
}

/**
 * Whether an executable with these `lipo -archs` slices runs natively on a machine whose Node
 * reports `nodeArch` (process.arch).
 * @param {string[]} slices  e.g. ['x86_64', 'arm64']
 * @param {string} nodeArch  e.g. 'arm64' | 'x64'
 * @returns {boolean}
 */
export function hasNativeSlice(slices, nodeArch) {
  /** @type {Record<string, string>} */
  const lipoName = { arm64: 'arm64', x64: 'x86_64' };
  const want = lipoName[nodeArch];
  return want !== undefined && slices.includes(want);
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @returns {{ status: number | null, output: string }}  stdout + stderr
 */
function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.error) return { status: null, output: String(r.error.message) };
  return { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** @param {string} s */
const log = (s) => console.log(`[verify-mac-app] ${s}`);

/**
 * @param {{ app: string, smokeSeconds: number | null }} opts
 * @returns {number} exit code
 */
function main(opts) {
  const app = resolve(opts.app);
  if (!(app.endsWith('.app') && existsSync(app) && statSync(app).isDirectory())) {
    console.error(`[verify-mac-app] not an .app bundle: ${app}`);
    return 2;
  }
  const identifier = appIdFromConfig(readFileSync(join(root, 'electron-builder.yml'), 'utf8'));
  if (!identifier) {
    console.error('[verify-mac-app] no appId in electron-builder.yml');
    return 2;
  }
  log(`app: ${app}`);
  /** @type {string[]} */
  const problems = [];

  const display = run('codesign', ['-dv', '--verbose=4', app]);
  console.log(display.output.trimEnd());
  if (display.status !== 0) problems.push(`codesign -dv exited with ${display.status}`);
  problems.push(...signatureProblems(display.output, identifier));

  const verify = run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  console.log(verify.output.trimEnd());
  if (verify.status !== 0) problems.push(`codesign --verify --deep --strict exited with ${verify.status}`);

  const plistJson = run('plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')]);
  /** @type {unknown} */
  let plist = null;
  try {
    plist = plistJson.status === 0 ? JSON.parse(plistJson.output) : null;
  } catch {
    plist = null;
  }
  if (plist && typeof plist === 'object') {
    const p = /** @type {Record<string, unknown>} */ (plist);
    for (const key of ['CFBundleIdentifier', 'CFBundleShortVersionString', ...INFO_PLIST_KEYS]) log(`Info.plist ${key} = ${String(p[key])}`);
  }
  problems.push(...infoPlistProblems(plist, identifier));

  // Information only: an ad-hoc signed, not notarized app is expected to be "rejected" here.
  const spctl = run('spctl', ['--assess', '--type', 'execute', '-vv', app]);
  log(`spctl (information only; "rejected" is expected for an ad-hoc signed, not notarized app), exit ${spctl.status}:`);
  console.log(spctl.output.trimEnd());

  const exe = resolveExecutable(app);
  const lipo = run('lipo', ['-archs', exe]);
  const slices = lipo.status === 0 ? lipo.output.trim().split(/\s+/) : [];
  log(`executable slices: ${slices.join(' ') || `unknown (${lipo.output.trim()})`}; this machine: ${process.arch}`);
  // the decision to skip the smoke test must rest on known slices, never on a failed lipo
  if (opts.smokeSeconds !== null && !slices.length) problems.push(`lipo -archs failed: ${lipo.output.trim()}`);

  if (problems.length) {
    for (const p of problems) console.error(`[verify-mac-app] FAILED: ${p}`);
    return 1;
  }
  log('signature OK (ad-hoc, sealed, verified)');

  if (opts.smokeSeconds !== null) {
    if (!hasNativeSlice(slices, process.arch)) {
      log(`smoke test skipped: no ${process.arch} slice in this app (signature checked only)`);
      return 0;
    }
    try {
      execFileSync(process.execPath, [join(root, 'scripts', 'smoke-packaged.mjs'), app, '--seconds', String(opts.smokeSeconds)], {
        stdio: 'inherit'
      });
    } catch {
      console.error('[verify-mac-app] FAILED: smoke test');
      return 1;
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[verify-mac-app] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  process.exit(main(opts));
}
