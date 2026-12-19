#!/usr/bin/env node
/**
 * Replay a transcript (and its subagents) into a Claude config dir in "real time", so the
 * app sees it as a live session.
 *
 * Lines are appended to <config>/projects/<encoded-cwd>/<session>.jsonl (subagents to
 * <session>/subagents/agent-<id>.jsonl, their meta.json copied right before their first
 * line), waiting the original gap between records ÷ --speed (each wait capped at
 * --max-gap seconds). Every `timestamp` is rewritten to "now".
 *
 * Usage:
 *   node scripts/replay.mjs --src fixtures/transcripts/basic-cli.jsonl --config /tmp/claude-x --speed 4 [--session <newId>]
 *
 * Options:
 *   --src <file.jsonl>     transcript to replay (required)
 *   --config <dir>         target config dir (required; created if missing)
 *   --speed <n>            time compression factor (default 1)
 *   --max-gap <sec>        cap for a single wait (default 5)
 *   --session <id>         replay under a new session id (rewrites `sessionId` fields)
 *   --project <name>       project directory name (default: cwd of the first record, encoded
 *                          like Claude Code does: every non-alphanumeric char -> '-')
 *   --subagents <dir>      subagents dir (default: <src-without-.jsonl>/subagents or
 *                          <src-dir>/<sessionId>/subagents when present)
 *   --fresh-ids            give this replay's message / turn / tool ids a suffix of their own, so
 *                          replaying a fixture again into the same session reads as new turns
 *                          (scripts/lib/replay-ids.mjs)
 *   --no-subagents         replay the main file only
 *   --instant              no waiting at all
 *   --quiet                no per-line output
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { freshIds } from './lib/replay-ids.mjs';

const { values: v } = parseArgs({
  options: {
    src: { type: 'string' },
    config: { type: 'string' },
    speed: { type: 'string', default: '1' },
    'max-gap': { type: 'string', default: '5' },
    session: { type: 'string' },
    project: { type: 'string' },
    subagents: { type: 'string' },
    'no-subagents': { type: 'boolean', default: false },
    'fresh-ids': { type: 'boolean', default: false },
    instant: { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false }
  }
});

if (!v.src || !v.config) {
  console.error('usage: node scripts/replay.mjs --src <file.jsonl> --config <dir> [--speed N] [--max-gap S] [--session <id>] [--project <name>] [--no-subagents] [--instant]');
  process.exit(2);
}

const speed = Math.max(0.01, Number(v.speed) || 1);
const maxGapMs = Math.max(0, (Number(v['max-gap']) || 5) * 1000);
const src = resolve(v.src);
const configDir = resolve(v.config);

/** @typedef {{ raw: string, rec: Record<string, unknown> | null, ts: number | undefined }} Line */
/** @typedef {{ target: string, meta?: string, lines: Line[], started: boolean }} Track */

/** @param {string} file @returns {Line[]} */
function readLines(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((raw) => {
      /** @type {Record<string, unknown> | null} */
      let rec = null;
      try {
        const o = JSON.parse(raw);
        if (o && typeof o === 'object' && !Array.isArray(o)) rec = o;
      } catch {
        /* replayed verbatim */
      }
      const t = rec && typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN;
      return { raw, rec, ts: Number.isFinite(t) ? t : undefined };
    });
}

/** @param {string} cwd */
function encodeCwd(cwd) {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

const mainLines = readLines(src);
const firstSession = mainLines.map((l) => l.rec?.sessionId).find((s) => typeof s === 'string');
const origSession = typeof firstSession === 'string' ? firstSession : basename(src, '.jsonl');
const session = v.session ?? origSession;
const firstCwd = mainLines.map((l) => l.rec?.cwd).find((s) => typeof s === 'string');
const projectName = v.project ?? encodeCwd(typeof firstCwd === 'string' ? firstCwd : '/replay');
const projectDir = join(configDir, 'projects', projectName);
mkdirSync(projectDir, { recursive: true });

/** @type {Track[]} */
const tracks = [{ target: join(projectDir, `${session}.jsonl`), lines: mainLines, started: false }];

if (!v['no-subagents']) {
  const candidates = v.subagents
    ? [resolve(v.subagents)]
    : [join(src.replace(/\.jsonl$/, ''), 'subagents'), join(dirname(src), origSession, 'subagents')];
  const subDir = candidates.find((d) => existsSync(d));
  if (subDir) {
    for (const f of readdirSync(subDir).filter((n) => /^agent-.+\.jsonl$/.test(n)).sort()) {
      const meta = join(subDir, f.replace(/\.jsonl$/, '.meta.json'));
      /** @type {Track} */
      const t = { target: join(projectDir, session, 'subagents', f), lines: readLines(join(subDir, f)), started: false };
      if (existsSync(meta)) t.meta = meta;
      tracks.push(t);
    }
  }
}

/** merged timeline: lines without a timestamp inherit the previous one of their file */
/** @type {{ track: Track, line: Line, ts: number, order: number }[]} */
const timeline = [];
let order = 0;
for (const track of tracks) {
  let last = Number.NEGATIVE_INFINITY;
  for (const line of track.lines) {
    if (line.ts !== undefined) last = Math.max(last, line.ts);
    timeline.push({ track, line, ts: last, order: order++ });
  }
}
timeline.sort((a, b) => a.ts - b.ts || a.order - b.order);

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** suffix of this replay's ids (--fresh-ids) */
const idTag = `r${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

/** @param {Line} line @returns {string} */
function rewrite(line) {
  if (!line.rec) return line.raw;
  const rec = v['fresh-ids'] ? /** @type {Record<string, unknown>} */ (freshIds(line.rec, idTag)) : { ...line.rec };
  if (typeof rec.timestamp === 'string') rec.timestamp = new Date().toISOString();
  if (v.session && typeof rec.sessionId === 'string' && rec.sessionId === origSession) rec.sessionId = session;
  return JSON.stringify(rec);
}

console.log(`replaying ${timeline.length} lines (${tracks.length - 1} subagent file(s)) into ${tracks[0]?.target} at ${speed}x`);
let prevTs = Number.NaN;
for (const item of timeline) {
  if (!v.instant && Number.isFinite(prevTs) && Number.isFinite(item.ts)) {
    const wait = Math.min(maxGapMs, Math.max(0, (item.ts - prevTs) / speed));
    if (wait > 0) await sleep(wait);
  }
  if (Number.isFinite(item.ts)) prevTs = item.ts;
  const t = item.track;
  if (!t.started) {
    t.started = true;
    mkdirSync(dirname(t.target), { recursive: true });
    if (t.meta) copyFileSync(t.meta, t.target.replace(/\.jsonl$/, '.meta.json'));
  }
  appendFileSync(t.target, rewrite(item.line) + '\n');
  if (!v.quiet) {
    const type = item.line.rec && typeof item.line.rec.type === 'string' ? item.line.rec.type : '?';
    console.log(`${new Date().toISOString()} ${basename(t.target)} ${type}`);
  }
}
console.log('done');
