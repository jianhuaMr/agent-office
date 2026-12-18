#!/usr/bin/env node
/**
 * Release notes from CHANGELOG.md (docs/RELEASING.md). Used by .github/workflows/release.yml.
 *
 *   node scripts/release-notes.mjs version                 print package.json's version
 *   node scripts/release-notes.mjs check <version>         exit 1 unless CHANGELOG.md has `## v<version>`
 *   node scripts/release-notes.mjs notes <version> [out]   write that section's body (to `out` or stdout)
 *   node scripts/release-notes.mjs preview <version> <n> [<base>]
 *                                                          print the trial build's version: the next
 *                                                          patch + `-preview.<n>` (0.2.0, 7 → 0.2.1-preview.7),
 *                                                          or `<base>-preview.<n>` for a coming x.y.z
 *                                                          newer than <version> (0.2.1, 7, 0.3.0 → 0.3.0-preview.7)
 *
 * A section starts at a `## v<version>` heading (anything after the version, e.g. ` — 2026-12-16`)
 * and ends before the next `## ` heading. The heading itself is not part of the notes.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} s */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The versions with a section, in file order (newest first by convention).
 * @param {string} changelog
 * @returns {string[]}
 */
export function listVersions(changelog) {
  /** @type {string[]} */
  const out = [];
  for (const m of changelog.matchAll(/^##[ \t]+v(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?=[ \t]|$)/gm)) out.push(m[1] ?? '');
  return out;
}

/**
 * The body of the `## v<version>` section (trimmed), or null when there is none / it is empty.
 * @param {string} changelog
 * @param {string} version  with or without a leading "v"
 * @returns {string | null}
 */
export function extractSection(changelog, version) {
  const v = String(version).replace(/^v/, '');
  if (!v) return null;
  const lines = changelog.replace(/\r\n?/g, '\n').split('\n');
  const head = new RegExp(`^##[ \\t]+v${escapeRe(v)}(?=[ \\t]|$)`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return null;
  let end = lines.length;
  let fence = false;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^\s*```/.test(line)) fence = !fence;
    if (!fence && /^##[ \t]/.test(line)) {
      end = i;
      break;
    }
  }
  const body = lines.slice(start + 1, end).join('\n').trim();
  return body ? `${body}\n` : null;
}

/** @param {string} changelog @param {string} version */
export function hasSection(changelog, version) {
  return extractSection(changelog, version) !== null;
}

/**
 * The version of a trial build made from `version` (docs/RELEASING.md): the coming release with a
 * `-preview.<n>` pre-release tag. The coming release is the next patch, or `base` when given (a
 * branch that prepares a minor / major version). It sorts after `version` and before the coming
 * release, so the updater neither takes the trial build back nor keeps it once that release is out.
 * @param {string} version  x.y.z (a pre-release or build suffix is dropped first)
 * @param {string | number} n  a positive whole number (the workflow run number)
 * @param {string} [base]  the coming release, plain x.y.z (optional leading "v"), strictly newer
 *   than `version`'s x.y.z; empty or omitted: the next patch
 * @returns {string | null}  null when an argument is malformed or `base` is not newer
 */
export function previewVersion(version, n, base) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/.exec(String(version).trim());
  const run = String(n).trim();
  if (!m || !/^[1-9]\d*$/.test(run)) return null;
  const cur = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (base === undefined || String(base).trim() === '') return `${cur[0]}.${cur[1]}.${(cur[2] ?? 0) + 1}-preview.${run}`;
  const b = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(String(base).trim());
  if (!b) return null;
  const next = [Number(b[1]), Number(b[2]), Number(b[3])];
  let cmp = 0;
  for (let i = 0; i < 3 && cmp === 0; i++) cmp = (next[i] ?? 0) - (cur[i] ?? 0);
  if (cmp <= 0) return null;
  return `${next.join('.')}-preview.${run}`;
}

/** @param {string[]} argv @returns {number} */
function main(argv) {
  const [cmd, version, out, base] = argv;
  if (cmd === 'version') {
    process.stdout.write(`${JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version}\n`);
    return 0;
  }
  if (cmd === 'preview') {
    const v = previewVersion(version ?? '', out ?? '', base);
    if (!v) {
      process.stderr.write('usage: release-notes.mjs preview <x.y.z> <run number> [<coming x.y.z, newer than the first>]\n');
      return 2;
    }
    process.stdout.write(`${v}\n`);
    return 0;
  }
  if ((cmd !== 'check' && cmd !== 'notes') || !version) {
    process.stderr.write('usage: release-notes.mjs version | check <version> | notes <version> [out] | preview <version> <n> [<base>]\n');
    return 2;
  }
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const body = extractSection(changelog, version);
  if (body === null) {
    process.stderr.write(`CHANGELOG.md has no (non-empty) "## v${version.replace(/^v/, '')}" section\n`);
    return 1;
  }
  if (cmd === 'notes') {
    if (out) writeFileSync(out, body);
    else process.stdout.write(body);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
