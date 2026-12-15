#!/usr/bin/env node
/**
 * Sanitize a real Claude Code transcript into a shareable test fixture.
 *
 * Keeps: record structure, record/block types, ids, timestamps, tool names, tool input
 * keys, numbers/booleans (usage, flags), small enums (stop_reason, permissionMode, ...).
 * Replaces: every free-text string (prompts, assistant text, thinking, tool input string
 * values, tool results, titles, attachments, ...) with neutral placeholder text of similar
 * length (capped), keeping harness markers such as "<command-name>", "Caveat:",
 * "[Request interrupted by user" or "API Error" so the parser behaves the same.
 * Rewrites every path to /home/dev/demo-project/... (consistently within one run).
 * Drops large blobs (toolUseResult, wire copies, classifier context, attachment payloads,
 * thinking signatures, images, data-flow records).
 *
 * Usage:
 *   node scripts/make-fixture.mjs --src <session.jsonl> --out <fixture.jsonl> \
 *        [--subagents <id,id|all>] [--max-text 400] [--max-lines N]
 *
 *   --subagents  also sanitize <src-dir>/<sessionId>/subagents/agent-<id>.jsonl (+ .meta.json)
 *                into <out-without-.jsonl>/subagents/ (same path mapping as the main file)
 *
 * Prints a short report (lines in/out, bytes) and the output paths.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: v } = parseArgs({
  options: {
    src: { type: 'string' },
    out: { type: 'string' },
    subagents: { type: 'string' },
    'max-text': { type: 'string', default: '400' },
    'max-lines': { type: 'string' }
  }
});

if (!v.src || !v.out) {
  console.error('usage: node scripts/make-fixture.mjs --src <session.jsonl> --out <fixture.jsonl> [--subagents <ids|all>] [--max-text N] [--max-lines N]');
  process.exit(2);
}

const MAX_TEXT = Math.max(8, Number(v['max-text']) || 400);
const MAX_LINES = v['max-lines'] ? Number(v['max-lines']) : Infinity;
const DEMO_ROOT = '/home/dev/demo-project';

/* ---------------------------------- key policies ---------------------------------- */

/** string values kept verbatim (ids, enums, timestamps, tool names, ...) */
const KEEP = new Set([
  'type', 'subtype', 'uuid', 'parentUuid', 'leafUuid', 'logicalParentUuid', 'sessionId', 'agentId', 'promptId',
  'timestamp', 'id', 'tool_use_id', 'toolUseId', 'toolUseID', 'sourceToolUseID', 'sourceToolAssistantUUID',
  'messageId', 'requestId', 'commandUuid', 'deliveryId', 'delivery_id', 'source_uuid', 'turnPromptId',
  'model', 'requestedModel', 'advisorModel', 'pickedEffortModel', 'stop_reason', 'role', 'version', 'entrypoint',
  'permissionMode', 'userType', 'level', 'operation', 'agentType', 'subagent_type', 'status', 'effort',
  'perTurnEffort', 'speed', 'service_tier', 'inference_geo', 'madeBy', 'thinkingDisplay', 'promptCacheRequested',
  'rowSource', 'commandMode', 'kind', 'decision', 'reasonType', 'source', 'media_type', 'tool_name',
  'clientPlatform', 'promptSource', 'requestShape', 'name', 'trigger', 'brief', 'turnOrigin', 'turnPosition'
]);
/** string values that are paths */
const PATH_KEYS = new Set(['cwd', 'file_path', 'notebook_path', 'path', 'filePath', 'filename', 'directory']);
/** dropped entirely */
const DROP = new Set([
  'toolUseResult', 'wireToolInputs', 'serverClassifierContext', 'rendered', 'signature', 'records',
  'snapshot', 'skillDenies', 'toolLimits', 'hookAdditionalContext', 'mcpMeta', 'atis', 'credential',
  'provider', 'outlines', 'state'
]);
/** text prefixes that change parser behaviour: kept */
const MARKERS = [
  '[Request interrupted by user for tool use]',
  '[Request interrupted by user]',
  '<command-name>', '<command-message>', '<command-args>', '<local-command-stdout>', '<local-command-stderr>',
  '<local-command-caveat>', '<system-reminder>', '<task-notification>', '<bash-input>', '<bash-stdout>',
  'Caveat:', 'API Error', 'Another Claude session sent a message', 'This session is being continued'
];

const WORDS = (
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore ' +
  'magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat'
).split(' ');

let wordIdx = 0;
/** @param {number} len */
function filler(len) {
  const target = Math.min(Math.max(1, len), MAX_TEXT);
  let s = '';
  while (s.length < target) {
    const w = WORDS[wordIdx++ % WORDS.length] ?? 'lorem';
    s += s ? ` ${w}` : w;
  }
  return s.slice(0, target).trimEnd() || 'lorem';
}

/** @param {string} text */
function placeholder(text) {
  const t = text.trimStart();
  for (const m of MARKERS) {
    if (t.startsWith(m)) {
      if (m.startsWith('[Request interrupted')) return m;
      const rest = t.length - m.length;
      return rest > 0 ? `${m} ${filler(rest)}` : m;
    }
  }
  return filler(text.length);
}

/* ---------------------------------- path mapping ---------------------------------- */

/** @type {Map<string, string>} original absolute dir -> mapped dir */
const roots = new Map();
/** @type {Map<string, string>} original segment -> fake segment */
const segments = new Map();

/** @param {string} seg */
function mapSegment(seg) {
  const known = segments.get(seg);
  if (known) return known;
  const m = /(\.[A-Za-z0-9]{1,6})$/.exec(seg);
  const ext = m && m[1] ? m[1] : '';
  const fake = `${ext ? 'file' : 'dir'}${segments.size + 1}${ext}`;
  segments.set(seg, fake);
  return fake;
}

/** @param {string} p */
function splitPath(p) {
  return p.split(/[\\/]+/).filter(Boolean);
}

/**
 * @param {string} p
 * @param {boolean} isCwd
 */
function mapPath(p, isCwd) {
  if (!/^([A-Za-z]:)?[\\/]/.test(p) && !p.startsWith('~')) {
    // relative path: map segments
    return splitPath(p).map(mapSegment).join('/') || 'file';
  }
  const norm = '/' + splitPath(p.replace(/^[A-Za-z]:/, '')).join('/');
  if (roots.size === 0 && isCwd) roots.set(norm, DEMO_ROOT);
  // longest known root prefix
  let best = '';
  for (const r of roots.keys()) {
    if ((norm === r || norm.startsWith(r + '/')) && r.length > best.length) best = r;
  }
  if (best) {
    const rest = splitPath(norm.slice(best.length));
    const base = roots.get(best) ?? DEMO_ROOT;
    return rest.length ? `${base}/${rest.map(mapSegment).join('/')}` : base;
  }
  if (isCwd) {
    const mapped = `${DEMO_ROOT}-${roots.size}`;
    roots.set(norm, mapped);
    return mapped;
  }
  return `${DEMO_ROOT}/external/${splitPath(norm).slice(-2).map(mapSegment).join('/')}`;
}

/* ----------------------------------- sanitizer ----------------------------------- */

/**
 * @param {unknown} value
 * @param {string} key
 * @returns {unknown}
 */
function clean(value, key) {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (key === 'gitBranch') return ['main', 'master', 'HEAD', 'develop', ''].includes(value) ? value : 'feature/demo';
    if (PATH_KEYS.has(key)) return mapPath(value, key === 'cwd');
    if (KEEP.has(key)) return /[\\/]/.test(value) && key !== 'timestamp' && key !== 'media_type' ? placeholder(value) : value;
    return placeholder(value);
  }
  if (Array.isArray(value)) return value.map((x) => clean(x, key));
  if (typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const o = /** @type {Record<string, unknown>} */ (value);
    // images: keep the block, drop the data
    if (o.type === 'image' && o.source && typeof o.source === 'object') {
      return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } };
    }
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, val] of Object.entries(o)) {
      if (DROP.has(k)) continue;
      out[k] = clean(val, k);
    }
    return out;
  }
  return undefined;
}

/**
 * @param {Record<string, unknown>} rec
 * @returns {Record<string, unknown> | null}
 */
function cleanRecord(rec) {
  if (rec.type === 'attachment' && rec.attachment && typeof rec.attachment === 'object') {
    const a = /** @type {Record<string, unknown>} */ (rec.attachment);
    /** @type {Record<string, unknown>} */
    const slim = { type: a.type };
    if (a.type === 'queued_command') {
      if (typeof a.prompt === 'string') slim.prompt = placeholder(a.prompt);
      if (typeof a.commandMode === 'string') slim.commandMode = a.commandMode;
      if (typeof a.isMeta === 'boolean') slim.isMeta = a.isMeta;
    }
    const rest = /** @type {Record<string, unknown>} */ (clean({ ...rec, attachment: undefined }, ''));
    return { ...rest, attachment: slim };
  }
  if (rec.type === 'data-flow-records') return { type: rec.type, sessionId: rec.sessionId, records: [] };
  const out = clean(rec, '');
  return out && typeof out === 'object' ? /** @type {Record<string, unknown>} */ (out) : null;
}

/**
 * @param {string} src
 * @param {string} out
 */
function sanitizeFile(src, out) {
  const text = readFileSync(src, 'utf8');
  const lines = text.split('\n').filter((l) => l.trim());
  /** @type {string[]} */
  const res = [];
  let bad = 0;
  for (const line of lines.slice(0, MAX_LINES)) {
    /** @type {unknown} */
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      bad++;
      continue; // a partially written last line
    }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const c = cleanRecord(/** @type {Record<string, unknown>} */ (rec));
    if (c) res.push(JSON.stringify(c));
  }
  mkdirSync(dirname(out), { recursive: true });
  const body = res.join('\n') + '\n';
  writeFileSync(out, body);
  console.log(`${basename(src)}: ${lines.length} lines (${text.length} bytes) -> ${res.length} lines (${body.length} bytes)${bad ? `, ${bad} unparsable skipped` : ''}`);
  console.log(`  -> ${out}`);
}

/**
 * @param {string} src
 * @param {string} out
 */
function sanitizeMeta(src, out) {
  /** @type {unknown} */
  const meta = JSON.parse(readFileSync(src, 'utf8'));
  const c = clean(meta, '');
  writeFileSync(out, JSON.stringify(c, null, 2) + '\n');
  console.log(`  -> ${out}`);
}

const srcPath = resolve(v.src);
const outPath = resolve(v.out);
// seed the root mapping with the first cwd of the main file, so subagents map consistently
sanitizeFile(srcPath, outPath);

if (v.subagents) {
  const sessionId = basename(srcPath, '.jsonl');
  const subDir = join(dirname(srcPath), sessionId, 'subagents');
  const outDir = join(outPath.replace(/\.jsonl$/, ''), 'subagents');
  const wanted = v.subagents === 'all' ? null : new Set(v.subagents.split(',').map((s) => s.trim()).filter(Boolean));
  const files = existsSync(subDir) ? readdirSync(subDir).filter((f) => /^agent-.+\.jsonl$/.test(f)) : [];
  for (const f of files) {
    const id = f.slice('agent-'.length, -'.jsonl'.length);
    if (wanted && !wanted.has(id)) continue;
    sanitizeFile(join(subDir, f), join(outDir, f));
    const meta = join(subDir, `agent-${id}.meta.json`);
    if (existsSync(meta)) sanitizeMeta(meta, join(outDir, `agent-${id}.meta.json`));
  }
}
