/**
 * (v0.3.0) Hook traffic counters for the self-check (`<userData>/hook-stats.json`).
 *
 *   { "version": 1, "days": { "2026-12-18": <counts>, … }, "lastEventAt": <ms>,
 *     "lastWaitingAt": <ms>, "waitingEntrances": { "<entrypoint>": <last ms> } }
 *
 * Counts only — never a prompt, a path, a session id or a body:
 * - accepted requests by hook event name; refused requests by reason
 * - UserPromptSubmit by entrance (the session's transcript `entrypoint`, `-` when the session is
 *   not known yet) and `source` (`(none)` when absent)
 * - waiting-class events (PermissionRequest, a Notification asking for the user) by entrance
 *
 * Bounded: day buckets for the last 7 local days only (older ones dropped on every write and at
 * load), at most MAX_KEYS names per map (the rest count under `other`), tokens validated against
 * a short machine-name pattern. Counters since app start live in memory only.
 * Writes are debounced and atomic (tmp + rename) like the other userData stores; an unreadable
 * or corrupt file starts empty. `filePath: ''` keeps everything in memory (tests).
 *
 * No Electron imports.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { SelfCheckHookCounts } from '@shared/selfCheck';
import { notificationReason } from '../linkage/hooks/mapping';
import type { HookRejectReason } from '../linkage/hooks/server';

export const HOOK_STATS_FILE = 'hook-stats.json';
export const STATS_DAYS = 7;
const MAX_KEYS = 24;
const MAX_COUNT = 1_000_000_000;
const DEBOUNCE_MS = 2_000;
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
/** entrance of a session the registry does not know (yet) */
export const UNATTRIBUTED = '-';
/** UserPromptSubmit without a `source` field */
export const NO_SOURCE = '(none)';
export const OTHER = 'other';

export type { HookRejectReason };
export const HOOK_REJECT_REASONS: readonly HookRejectReason[] = ['bad-token', 'not-found', 'method', 'origin', 'content-type', 'too-large', 'bad-json', 'unrecognized'];

export interface HookStatsFile {
  version: 1;
  days: Record<string, SelfCheckHookCounts>;
  lastEventAt?: number;
  lastWaitingAt?: number;
  waitingEntrances?: Record<string, number>;
}

/** What one accepted hook request contributes (see `classifyHook`). */
export interface HookFacts {
  name: string;
  sessionId?: string;
  /** UserPromptSubmit only: the payload's `source` (null = absent) */
  promptSource?: string | null;
  waiting: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/** A short machine token (event name, entrypoint, source) or `other`. */
export function token(v: unknown): string {
  return typeof v === 'string' && TOKEN_RE.test(v) ? v : OTHER;
}

/** The countable facts of a hook body (nothing else of it is kept). */
export function classifyHook(body: unknown): HookFacts {
  const b = isObj(body) ? body : {};
  const name = token(b.hook_event_name);
  const facts: HookFacts = { name, waiting: false };
  const sid = str(b.session_id);
  if (sid && sid.length <= 200) facts.sessionId = sid;
  if (name === 'UserPromptSubmit') facts.promptSource = b.source === undefined || b.source === null ? null : token(b.source);
  if (name === 'PermissionRequest') facts.waiting = true;
  else if (name === 'Notification') facts.waiting = notificationReason(str(b.notification_type), str(b.message)) !== null;
  return facts;
}

/** Local calendar day of `at` ("YYYY-MM-DD"). */
export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The STATS_DAYS local day keys ending today. */
export function recentDayKeys(now: number, days = STATS_DAYS): string[] {
  const out: string[] = [];
  const d = new Date(now);
  for (let i = 0; i < days; i++) {
    out.push(dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i, 12).getTime()));
  }
  return out;
}

export function emptyCounts(): SelfCheckHookCounts {
  return { events: {}, rejected: {}, promptSources: {}, waiting: {} };
}

function bump(rec: Record<string, number>, key: string, by = 1): void {
  const k = key in rec || Object.keys(rec).length < MAX_KEYS ? key : OTHER;
  rec[k] = Math.min(MAX_COUNT, (rec[k] ?? 0) + by);
}

function addInto(into: SelfCheckHookCounts, from: SelfCheckHookCounts): void {
  for (const [k, v] of Object.entries(from.events)) bump(into.events, k, v);
  for (const [k, v] of Object.entries(from.rejected)) bump(into.rejected, k, v);
  for (const [k, v] of Object.entries(from.waiting)) bump(into.waiting, k, v);
  for (const [e, sources] of Object.entries(from.promptSources)) {
    const ek = e in into.promptSources || Object.keys(into.promptSources).length < MAX_KEYS ? e : OTHER;
    const target = (into.promptSources[ek] ??= {});
    for (const [s, v] of Object.entries(sources)) bump(target, s, v);
  }
  if (from.lastEventAt !== undefined && (into.lastEventAt === undefined || from.lastEventAt > into.lastEventAt)) into.lastEventAt = from.lastEventAt;
}

function isTime(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function parseCountMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isObj(v)) return out;
  for (const [k, n] of Object.entries(v)) {
    if (Object.keys(out).length >= MAX_KEYS + 1) break;
    if ((TOKEN_RE.test(k) || k === UNATTRIBUTED || k === NO_SOURCE) && typeof n === 'number' && Number.isFinite(n) && n > 0) {
      out[k] = Math.min(MAX_COUNT, Math.floor(n));
    }
  }
  return out;
}

function parseCounts(v: unknown): SelfCheckHookCounts {
  const c = emptyCounts();
  if (!isObj(v)) return c;
  c.events = parseCountMap(v.events);
  c.rejected = parseCountMap(v.rejected);
  c.waiting = parseCountMap(v.waiting);
  if (isObj(v.promptSources)) {
    for (const [e, m] of Object.entries(v.promptSources)) {
      if (Object.keys(c.promptSources).length >= MAX_KEYS + 1) break;
      if (TOKEN_RE.test(e) || e === UNATTRIBUTED) {
        const parsed = parseCountMap(m);
        if (Object.keys(parsed).length) c.promptSources[e] = parsed;
      }
    }
  }
  if (isTime(v.lastEventAt)) c.lastEventAt = v.lastEventAt;
  return c;
}

/** Parse the file; `undefined` when it is not a usable v1 file. */
export function parseHookStats(text: string): HookStatsFile | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObj(raw) || raw.version !== 1 || !isObj(raw.days)) return undefined;
  const days: Record<string, SelfCheckHookCounts> = {};
  for (const [k, v] of Object.entries(raw.days)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(k) && Object.keys(days).length < 64) days[k] = parseCounts(v);
  }
  const file: HookStatsFile = { version: 1, days };
  if (isTime(raw.lastEventAt)) file.lastEventAt = raw.lastEventAt;
  if (isTime(raw.lastWaitingAt)) file.lastWaitingAt = raw.lastWaitingAt;
  const we: Record<string, number> = {};
  if (isObj(raw.waitingEntrances)) {
    for (const [k, v] of Object.entries(raw.waitingEntrances)) {
      if ((TOKEN_RE.test(k) || k === UNATTRIBUTED) && isTime(v) && Object.keys(we).length < MAX_KEYS) we[k] = v;
    }
  }
  if (Object.keys(we).length) file.waitingEntrances = we;
  return file;
}

export interface HookCountersOptions {
  /** absolute path of hook-stats.json; '' = in memory only */
  filePath: string;
  now?: () => number;
  debounceMs?: number;
  log?: (msg: string) => void;
}

export interface HookCountsSnapshot {
  sinceStart: SelfCheckHookCounts;
  last7d: SelfCheckHookCounts;
  lastEventAt?: number;
  lastWaitingAt?: number;
  waitingEntrances: string[];
}

export class HookCounters {
  private readonly clock: () => number;
  private readonly debounceMs: number;
  private readonly log: (msg: string) => void;
  private readonly filePath: string;
  private data: HookStatsFile;
  private readonly session: SelfCheckHookCounts = emptyCounts();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending = false;
  private writing: Promise<void> = Promise.resolve();

  private constructor(opts: HookCountersOptions, data: HookStatsFile) {
    this.filePath = opts.filePath;
    this.clock = opts.now ?? (() => Date.now());
    this.debounceMs = opts.debounceMs ?? DEBOUNCE_MS;
    this.log = opts.log ?? ((m: string) => console.warn(`[hook-stats] ${m}`));
    this.data = data;
  }

  /** Load (or start) the counters. Never throws: unreadable / corrupt files start empty. */
  static async open(opts: HookCountersOptions): Promise<HookCounters> {
    const log = opts.log ?? ((m: string) => console.warn(`[hook-stats] ${m}`));
    let data: HookStatsFile | undefined;
    if (opts.filePath) {
      let text: string | undefined;
      try {
        text = await readFile(opts.filePath, 'utf8');
      } catch (err) {
        if ((err as { code?: string }).code !== 'ENOENT') log(`cannot read the hook counters: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (text !== undefined) {
        data = parseHookStats(text);
        if (!data) log('corrupt hook counters file, starting empty');
      }
    }
    const c = new HookCounters(opts, data ?? { version: 1, days: {} });
    c.prune((opts.now ?? Date.now)());
    return c;
  }

  /** An accepted hook request. `entrance`: the session's entrypoint when the office knows it. */
  accepted(facts: HookFacts, entrance: string | undefined, at: number = this.clock()): void {
    const e = entrance === undefined ? UNATTRIBUTED : token(entrance);
    for (const c of [this.session, this.day(at)]) {
      bump(c.events, facts.name);
      if (facts.promptSource !== undefined) {
        const ek = e in c.promptSources || Object.keys(c.promptSources).length < MAX_KEYS ? e : OTHER;
        bump((c.promptSources[ek] ??= {}), facts.promptSource ?? NO_SOURCE);
      }
      if (facts.waiting) bump(c.waiting, e);
      c.lastEventAt = Math.max(c.lastEventAt ?? 0, at);
    }
    this.data.lastEventAt = Math.max(this.data.lastEventAt ?? 0, at);
    if (facts.waiting) {
      this.data.lastWaitingAt = Math.max(this.data.lastWaitingAt ?? 0, at);
      const we = (this.data.waitingEntrances ??= {});
      if (e in we || Object.keys(we).length < MAX_KEYS) we[e] = Math.max(we[e] ?? 0, at);
    }
    this.schedule(at);
  }

  /** A refused request (bad token, malformed, …). */
  rejected(reason: HookRejectReason, at: number = this.clock()): void {
    for (const c of [this.session, this.day(at)]) bump(c.rejected, reason);
    this.schedule(at);
  }

  snapshot(now: number = this.clock()): HookCountsSnapshot {
    const last7d = emptyCounts();
    for (const k of recentDayKeys(now)) {
      const d = this.data.days[k];
      if (d) addInto(last7d, d);
    }
    const sinceStart = emptyCounts();
    addInto(sinceStart, this.session);
    return {
      sinceStart,
      last7d,
      ...(this.data.lastEventAt !== undefined ? { lastEventAt: this.data.lastEventAt } : {}),
      ...(this.data.lastWaitingAt !== undefined ? { lastWaitingAt: this.data.lastWaitingAt } : {}),
      waitingEntrances: Object.keys(this.data.waitingEntrances ?? {}).sort()
    };
  }

  /** The file content (copy, for tests). */
  toJSON(): HookStatsFile {
    return JSON.parse(JSON.stringify(this.data)) as HookStatsFile;
  }

  /** Drop day buckets outside the last 7 local days. */
  prune(now: number = this.clock()): void {
    const keep = new Set(recentDayKeys(now));
    for (const k of Object.keys(this.data.days)) if (!keep.has(k)) delete this.data.days[k];
  }

  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.pending) return this.writing;
    this.pending = false;
    this.writing = this.writing.then(() => this.writeNow());
    return this.writing;
  }

  dispose(): Promise<void> {
    return this.flush();
  }

  private day(at: number): SelfCheckHookCounts {
    // a bucket outside the last 7 days (clock moved back) is dropped by the prune in `schedule`
    return (this.data.days[dayKey(at)] ??= emptyCounts());
  }

  private schedule(at: number): void {
    // a day bucket written for an old `at` (clock moved) is pruned the same way
    this.prune(Math.max(at, this.clock()));
    if (!this.filePath) return;
    this.pending = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.debounceMs);
    this.timer.unref?.();
  }

  private async writeNow(): Promise<void> {
    if (!this.filePath) return;
    const tmp = `${this.filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      await writeFile(tmp, JSON.stringify(this.data) + '\n', 'utf8');
      await rename(tmp, this.filePath);
    } catch (err) {
      this.log(`cannot write the hook counters: ${err instanceof Error ? err.message : String(err)}`);
      try {
        await unlink(tmp);
      } catch {
        /* ignore */
      }
    }
  }
}
