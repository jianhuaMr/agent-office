/**
 * TranscriptSource — discovers Claude Code session transcripts under
 * `<configDir>/projects/<encoded-cwd>/` and turns them into NormalizedEvents.
 *
 *   <configDir>/projects/<dir>/<sessionId>.jsonl                          main session
 *   <configDir>/projects/<dir>/<sessionId>/subagents/agent-<id>.jsonl     subagent
 *   <configDir>/projects/<dir>/<sessionId>/subagents/agent-<id>.meta.json subagent meta
 *
 * Polling only (portable and correct on its own):
 *   fast tick (1s)  : stat "hot" files (modified within activeWindowMinutes) and read what
 *                     was appended; stat recently active directories to pick up new
 *                     sessions/subagents quickly, rechecking recent directory mtimes that
 *                     may cover multiple writes; flush deferred turn ends; emit heartbeats for growth
 *                     without semantic content.
 *   slow tick (10s) : full rescan of every project dir; stat all tracked files.
 * Files older than historyHours are ignored. The initial load emits `historical` events.
 * Files discovered (or truncated) later: events older than `freshWindowMs` are historical.
 * Every tick's events are delivered in one `sink.emitMany` batch, ordered by time while
 * preserving each file's own order.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { AgentRef, NormalizedEvent } from '@shared/events';
import type { EventSink } from '../../contracts';
import { FileTailer, type TailerOptions } from './tailer';
import { createParseContext, flushPending, growthSignal, lineCounts, parseLine, type ParseContext } from './parser';

export interface TranscriptSourceOptions {
  configDirs: string[];
  sink: EventSink;
  historyHours: number;
  activeWindowMinutes: number;
  now?: () => number;
  fastIntervalMs?: number;
  slowIntervalMs?: number;
  /** events of files discovered after the initial load that are older than this are historical */
  freshWindowMs?: number;
  /** a deferred turn.end is emitted after the file stayed unchanged this long */
  pendingFlushMs?: number;
  tailer?: TailerOptions;
  log?: (msg: string) => void;
}

export interface ConfigDirStat {
  path: string;
  exists: boolean;
  sessionCount: number;
}

interface TrackedFile {
  path: string;
  configDir: string;
  kind: 'main' | 'subagent';
  ref: AgentRef;
  tailer: FileTailer;
  ctx: ParseContext;
  mtimeMs: number;
  size: number;
  ino: number;
  /** clock time of the last growth */
  lastGrowthAt: number;
  /** subagents */
  metaPath?: string;
  metaMtimeMs?: number;
  metaKey?: string;
  /** not read yet */
  fresh: boolean;
}

interface DirInfo {
  configDir: string;
  mtimeMs: number;
  recheck: boolean;
  /** last time something changed in it (clock) */
  activeAt: number;
  kind: 'root' | 'project' | 'subagents';
  /** subagents dirs */
  sessionId?: string;
}

// Multiple entries can be created in one filesystem tick. Allow for second-resolution
// timestamps and remember the risk at scan time, even if the next poll is much later.
const mayShareTick = (now: number, mtimeMs: number): boolean => Math.abs(now - mtimeMs) < 1000;

const isEnoent = (err: unknown): boolean =>
  !!err && typeof err === 'object' && ((err as { code?: string }).code === 'ENOENT' || (err as { code?: string }).code === 'ENOTDIR');

export class TranscriptSource {
  private readonly sink: EventSink;
  private readonly clock: () => number;
  private readonly fastMs: number;
  private readonly slowMs: number;
  private readonly freshWindowMs: number;
  private readonly pendingFlushMs: number;
  private readonly tailerOpts: TailerOptions;
  private readonly log: (msg: string) => void;

  private dirs: string[];
  private historyMs: number;
  private activeMs: number;

  private readonly files = new Map<string, TrackedFile>();
  private readonly dirInfo = new Map<string, DirInfo>();
  private readonly dirExists = new Map<string, boolean>();

  private running = false;
  private initialDone = false;
  private fastTimer: ReturnType<typeof setInterval> | undefined;
  private slowTimer: ReturnType<typeof setInterval> | undefined;
  private chain: Promise<void> = Promise.resolve();
  private queued = { fast: false, slow: false };

  constructor(opts: TranscriptSourceOptions) {
    this.sink = opts.sink;
    this.clock = opts.now ?? (() => Date.now());
    this.fastMs = opts.fastIntervalMs ?? 1000;
    this.slowMs = opts.slowIntervalMs ?? 10_000;
    this.freshWindowMs = opts.freshWindowMs ?? 60_000;
    this.pendingFlushMs = opts.pendingFlushMs ?? 1500;
    this.tailerOpts = opts.tailer ?? {};
    this.log = opts.log ?? ((m) => console.warn(`[transcripts] ${m}`));
    this.dirs = dedupe(opts.configDirs);
    this.historyMs = opts.historyHours * 3_600_000;
    this.activeMs = opts.activeWindowMinutes * 60_000;
  }

  /* ---------------------------------- lifecycle ---------------------------------- */

  /**
   * Initial load: discover files within the history window and emit their content as
   * historical events (one batch). Then start the poll timers.
   */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.enqueue(async () => {
      const batch: NormalizedEvent[][] = [];
      for (const dir of this.dirs) await this.scanConfigDir(dir, batch, true);
      this.emitBatch(batch);
      this.initialDone = true;
    });
    if (!this.running) return;
    this.fastTimer = setInterval(() => void this.pollFast(), this.fastMs);
    this.slowTimer = setInterval(() => void this.pollSlow(), this.slowMs);
    this.fastTimer.unref?.();
    this.slowTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.fastTimer) clearInterval(this.fastTimer);
    if (this.slowTimer) clearInterval(this.slowTimer);
    this.fastTimer = this.slowTimer = undefined;
    await this.chain.catch(() => undefined);
  }

  get initialLoadDone(): boolean {
    return this.initialDone;
  }

  configDirs(): string[] {
    return [...this.dirs];
  }

  /** Update the history / active windows (settings change). */
  setWindows(w: { historyHours?: number; activeWindowMinutes?: number }): void {
    if (typeof w.historyHours === 'number' && w.historyHours > 0) this.historyMs = w.historyHours * 3_600_000;
    if (typeof w.activeWindowMinutes === 'number' && w.activeWindowMinutes > 0) this.activeMs = w.activeWindowMinutes * 60_000;
  }

  /**
   * Replace the watched config dirs. New dirs are loaded like the initial load (their
   * pre-existing content is historical); files of removed dirs are forgotten.
   * Returns the removed dirs.
   */
  async setConfigDirs(next: string[]): Promise<{ added: string[]; removed: string[] }> {
    const want = dedupe(next);
    const added = want.filter((d) => !this.dirs.includes(d));
    const removed = this.dirs.filter((d) => !want.includes(d));
    this.dirs = want;
    for (const [p, f] of [...this.files]) if (removed.includes(f.configDir)) this.files.delete(p);
    for (const [p, d] of [...this.dirInfo]) if (removed.includes(d.configDir)) this.dirInfo.delete(p);
    for (const d of removed) this.dirExists.delete(d);
    if (added.length && this.running) {
      await this.enqueue(async () => {
        const batch: NormalizedEvent[][] = [];
        for (const dir of added) await this.scanConfigDir(dir, batch, true);
        this.emitBatch(batch);
      });
    }
    return { added, removed };
  }

  stats(): ConfigDirStat[] {
    return this.dirs.map((path) => {
      let sessionCount = 0;
      for (const f of this.files.values()) if (f.configDir === path && f.kind === 'main') sessionCount++;
      return { path, exists: this.dirExists.get(path) ?? false, sessionCount };
    });
  }

  /** Number of tracked transcript files (diagnostics/tests). */
  trackedFiles(): string[] {
    return [...this.files.keys()];
  }

  /* ------------------------------------ ticks ------------------------------------ */

  /** Fast tick: hot files + recently active directories. Safe to call manually (tests). */
  pollFast(): Promise<void> {
    if (this.queued.fast) return this.chain;
    this.queued.fast = true;
    return this.enqueue(async () => {
      this.queued.fast = false;
      if (!this.initialDone) return;
      const batch: NormalizedEvent[][] = [];
      const now = this.clock();
      const hot = [...this.files.values()].filter(
        (f) => f.fresh || now - f.mtimeMs <= this.activeMs || now - f.lastGrowthAt <= this.activeMs
      );
      // quick discovery: stat recently active directories (an added entry changes the
      // directory's mtime) plus the directories of hot sessions
      const check = new Set<string>();
      for (const [path, d] of this.dirInfo) {
        if (d.kind === 'root' || now - d.activeAt <= this.activeMs) check.add(path);
      }
      for (const f of hot) {
        check.add(dirname(f.path));
        if (f.kind === 'main') {
          const sdir = join(dirname(f.path), f.ref.sessionId, 'subagents');
          if (this.dirInfo.has(sdir)) check.add(sdir);
          else await this.scanSubagentDir(f.configDir, sdir, f.ref.sessionId, batch, false);
        }
      }
      for (const path of check) {
        const d = this.dirInfo.get(path);
        if (d) await this.checkDir(path, d, batch);
      }
      for (const dir of this.dirs) {
        if (!this.dirInfo.has(join(dir, 'projects'))) await this.scanConfigDir(dir, batch, false);
      }
      for (const f of hot) if (this.files.get(f.path) === f) await this.pollFile(f, batch, now);
      this.emitBatch(batch);
    });
  }

  /** Slow tick: full rescan + stat every tracked file. Safe to call manually (tests). */
  pollSlow(): Promise<void> {
    if (this.queued.slow) return this.chain;
    this.queued.slow = true;
    return this.enqueue(async () => {
      this.queued.slow = false;
      if (!this.initialDone) return;
      const batch: NormalizedEvent[][] = [];
      const now = this.clock();
      for (const dir of this.dirs) await this.scanConfigDir(dir, batch, false);
      for (const f of [...this.files.values()]) await this.pollFile(f, batch, now);
      this.emitBatch(batch);
    });
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.chain.then(fn).catch((err: unknown) => {
      this.log(`poll failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    this.chain = run;
    return run;
  }

  /* ---------------------------------- discovery ---------------------------------- */

  private async scanConfigDir(configDir: string, batch: NormalizedEvent[][], initial: boolean): Promise<void> {
    const root = join(configDir, 'projects');
    let st: Stats;
    try {
      st = await stat(configDir);
      this.dirExists.set(configDir, st.isDirectory());
    } catch {
      this.dirExists.set(configDir, false);
      return;
    }
    try {
      st = await stat(root);
    } catch {
      return;
    }
    const now = this.clock();
    const prev = this.dirInfo.get(root);
    this.dirInfo.set(root, {
      configDir,
      mtimeMs: st.mtimeMs,
      recheck: mayShareTick(now, st.mtimeMs),
      activeAt: prev?.activeAt ?? now,
      kind: 'root'
    });
    const entries = await safeReaddir(root);
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      await this.scanProjectDir(configDir, join(root, ent.name), batch, initial);
    }
  }

  private async checkDir(path: string, d: DirInfo, batch: NormalizedEvent[][]): Promise<void> {
    let st: Stats;
    try {
      st = await stat(path);
    } catch (err) {
      if (isEnoent(err)) this.dirInfo.delete(path);
      return;
    }
    if (st.mtimeMs === d.mtimeMs && !d.recheck) return;
    if (d.kind === 'root') {
      d.mtimeMs = st.mtimeMs;
      d.recheck = mayShareTick(this.clock(), st.mtimeMs);
      const entries = await safeReaddir(path);
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const p = join(path, ent.name);
        if (!this.dirInfo.has(p)) await this.scanProjectDir(d.configDir, p, batch, false);
      }
    } else if (d.kind === 'project') {
      await this.scanProjectDir(d.configDir, path, batch, false);
    } else if (d.sessionId) {
      await this.scanSubagentDir(d.configDir, path, d.sessionId, batch, false);
    }
  }

  private async scanProjectDir(configDir: string, pdir: string, batch: NormalizedEvent[][], initial: boolean): Promise<void> {
    let st: Stats;
    try {
      st = await stat(pdir);
    } catch {
      return;
    }
    const now = this.clock();
    const prev = this.dirInfo.get(pdir);
    const changed = !prev || prev.mtimeMs !== st.mtimeMs;
    this.dirInfo.set(pdir, {
      configDir,
      mtimeMs: st.mtimeMs,
      recheck: mayShareTick(now, st.mtimeMs),
      activeAt: changed && prev ? now : (prev?.activeAt ?? st.mtimeMs),
      kind: 'project'
    });
    const entries = await safeReaddir(pdir);
    const sessionDirs: string[] = [];
    for (const ent of entries) {
      if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        const path = join(pdir, ent.name);
        if (this.files.has(path)) continue;
        const sessionId = ent.name.slice(0, -'.jsonl'.length);
        if (!sessionId) continue;
        await this.discoverFile(configDir, path, { sessionId }, 'main', batch, initial);
      } else if (ent.isDirectory()) {
        sessionDirs.push(ent.name);
      }
    }
    for (const name of sessionDirs) {
      const sdir = join(pdir, name, 'subagents');
      if (this.dirInfo.has(sdir)) continue;
      // only sessions within the history window (main transcript tracked or dir recently touched)
      const mainTracked = this.files.has(join(pdir, `${name}.jsonl`));
      if (!mainTracked) {
        try {
          const s = await stat(join(pdir, name));
          if (now - s.mtimeMs > this.historyMs) continue;
        } catch {
          continue;
        }
      }
      await this.scanSubagentDir(configDir, sdir, name, batch, initial);
    }
  }

  private async scanSubagentDir(
    configDir: string,
    sdir: string,
    sessionId: string,
    batch: NormalizedEvent[][],
    initial: boolean
  ): Promise<void> {
    let st: Stats;
    try {
      st = await stat(sdir);
    } catch {
      return;
    }
    if (!st.isDirectory()) return;
    const now = this.clock();
    const prev = this.dirInfo.get(sdir);
    const changed = !prev || prev.mtimeMs !== st.mtimeMs;
    this.dirInfo.set(sdir, {
      configDir,
      mtimeMs: st.mtimeMs,
      recheck: mayShareTick(now, st.mtimeMs),
      activeAt: changed && prev ? now : (prev?.activeAt ?? st.mtimeMs),
      kind: 'subagents',
      sessionId
    });
    const entries = await safeReaddir(sdir);
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.startsWith('agent-') || !ent.name.endsWith('.jsonl')) continue;
      const path = join(sdir, ent.name);
      if (this.files.has(path)) continue;
      const subagentId = ent.name.slice('agent-'.length, -'.jsonl'.length);
      if (!subagentId) continue;
      await this.discoverFile(configDir, path, { sessionId, subagentId }, 'subagent', batch, initial);
    }
  }

  private async discoverFile(
    configDir: string,
    path: string,
    ref: AgentRef,
    kind: 'main' | 'subagent',
    batch: NormalizedEvent[][],
    initial: boolean
  ): Promise<void> {
    let st: Stats;
    try {
      st = await stat(path);
    } catch {
      return;
    }
    const now = this.clock();
    if (now - st.mtimeMs > this.historyMs) return;
    const f: TrackedFile = {
      path,
      configDir,
      kind,
      ref,
      tailer: new FileTailer(path, this.tailerOpts),
      ctx: createParseContext(ref, { configDir, historical: initial, fallbackAt: st.mtimeMs }),
      mtimeMs: st.mtimeMs,
      size: st.size,
      ino: st.ino,
      lastGrowthAt: st.mtimeMs,
      fresh: true
    };
    if (kind === 'subagent') f.metaPath = path.slice(0, -'.jsonl'.length) + '.meta.json';
    this.files.set(path, f);
    await this.readFile(f, batch, st, initial ? 'initial' : 'discovered');
  }

  /* ----------------------------------- reading ----------------------------------- */

  private async pollFile(f: TrackedFile, batch: NormalizedEvent[][], now: number): Promise<void> {
    let st: Stats;
    try {
      st = await stat(f.path);
    } catch (err) {
      if (isEnoent(err)) this.files.delete(f.path);
      return;
    }
    if (now - st.mtimeMs > this.historyMs && st.size === f.size) {
      this.files.delete(f.path); // aged out of the history window
      return;
    }
    const out: NormalizedEvent[] = [];
    if (f.metaPath) await this.checkMeta(f, out, false);
    if (st.size !== f.tailer.offset || st.ino !== f.ino || f.fresh) {
      if (out.length) batch.push(out);
      await this.readFile(f, batch, st, 'live');
      return;
    }
    // unchanged: flush a deferred turn end after a quiet period
    f.mtimeMs = st.mtimeMs;
    if (f.ctx.pendingEnd && now - f.lastGrowthAt >= this.pendingFlushMs) out.push(...flushPending(f.ctx));
    if (out.length) batch.push(out);
  }

  private async readFile(
    f: TrackedFile,
    batch: NormalizedEvent[][],
    st: Stats,
    mode: 'initial' | 'discovered' | 'live'
  ): Promise<void> {
    const now = this.clock();
    const events: NormalizedEvent[] = [];
    try {
      let reset = false;
      let more = true;
      let first = f.fresh;
      let rounds = 0;
      while (more && rounds++ < 8) {
        const r = first ? await f.tailer.initialRead(st) : await f.tailer.readNew(st);
        more = r.more;
        if (r.reset) reset = true;
        if (r.reset || first) {
          if (r.reset) {
            // truncated/replaced: start a fresh parse context, judge events by freshness
            f.ctx = createParseContext(f.ref, { configDir: f.configDir, fallbackAt: st.mtimeMs });
            mode = 'discovered';
          }
          if (f.metaPath) await this.checkMeta(f, events, true);
        }
        first = false;
        f.ctx.opts.historical = mode === 'initial';
        const before = lineCounts(f.ctx);
        let produced = 0;
        for (const line of r.lines) {
          const es = parseLine(line, f.ctx);
          produced += es.length;
          for (const e of es) events.push(e);
        }
        if (mode !== 'live' || reset) events.push(...flushPending(f.ctx));
        if (r.grew) f.lastGrowthAt = now;
        if (mode === 'live' && r.grew && produced === 0 && !reset) {
          // (v0.3.0) growth without content proves the process is alive, nothing more; growth we
          // cannot read does not even say it is working (docs/STATE-TABLE.md rows alive / unknown)
          const signal = growthSignal(f.ctx, before);
          events.push({ type: 'heartbeat', signal, ref: { ...f.ref }, at: now, source: 'transcript', configDir: f.configDir });
        }
        if (more) st = await stat(f.path);
      }
    } catch (err) {
      if (isEnoent(err)) {
        this.files.delete(f.path);
        return;
      }
      this.log(`read failed for ${basename(f.path)}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      f.fresh = false;
      f.size = st.size;
      f.mtimeMs = st.mtimeMs;
      f.ino = st.ino;
    }
    // subagent.meta first, at the time of the subagent's first event
    const firstAt = events.find((e) => e.type !== 'subagent.meta')?.at;
    if (firstAt !== undefined) for (const e of events) if (e.type === 'subagent.meta' && e.at > firstAt) e.at = firstAt;
    if (mode === 'discovered') {
      const cutoff = now - this.freshWindowMs;
      for (const e of events) if (e.at < cutoff) e.historical = true;
    }
    if (mode === 'initial') f.ctx.opts.historical = false;
    if (events.length) batch.push(events);
  }

  /** Read `agent-<id>.meta.json`; emit `subagent.meta` when its content changed. */
  private async checkMeta(f: TrackedFile, out: NormalizedEvent[], force: boolean): Promise<void> {
    if (!f.metaPath) return;
    let st: Stats;
    try {
      st = await stat(f.metaPath);
    } catch {
      return;
    }
    if (!force && st.mtimeMs === f.metaMtimeMs) return;
    f.metaMtimeMs = st.mtimeMs;
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(f.metaPath, 'utf8'));
    } catch {
      return; // being written / malformed: retried when its mtime changes
    }
    if (!raw || typeof raw !== 'object') return;
    const m = raw as Record<string, unknown>;
    const body: Extract<NormalizedEvent, { type: 'subagent.meta' }> = {
      type: 'subagent.meta',
      ref: { ...f.ref },
      at: st.mtimeMs,
      source: 'transcript',
      configDir: f.configDir
    };
    if (typeof m.description === 'string' && m.description) body.description = m.description;
    if (typeof m.agentType === 'string' && m.agentType) body.subagentType = m.agentType;
    if (typeof m.toolUseId === 'string' && m.toolUseId) body.parentToolUseId = m.toolUseId;
    const key = JSON.stringify([body.description, body.subagentType, body.parentToolUseId]);
    if (key === f.metaKey) return;
    f.metaKey = key;
    if (f.ctx.opts.historical) body.historical = true;
    if (!force) body.at = this.clock();
    out.push(body);
  }

  /* ------------------------------------ output ------------------------------------ */

  private emitBatch(perFile: NormalizedEvent[][]): void {
    const nonEmpty = perFile.filter((l) => l.length > 0);
    if (!nonEmpty.length) return;
    let all: NormalizedEvent[];
    if (nonEmpty.length === 1) {
      all = nonEmpty[0] ?? [];
    } else {
      // order by time across files while keeping each file's own order (monotone keys)
      const keyed: { e: NormalizedEvent; k: number; i: number }[] = [];
      let i = 0;
      for (const list of nonEmpty) {
        let k = Number.NEGATIVE_INFINITY;
        for (const e of list) {
          k = Math.max(k, e.at);
          keyed.push({ e, k, i: i++ });
        }
      }
      keyed.sort((a, b) => a.k - b.k || a.i - b.i);
      all = keyed.map((x) => x.e);
    }
    try {
      this.sink.emitMany(all);
    } catch (err) {
      this.log(`sink failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/* ------------------------------------------------------------------------------------ */

async function safeReaddir(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function dedupe(dirs: string[]): string[] {
  const out: string[] = [];
  for (const raw of dirs) {
    const d = raw.length > 1 ? raw.replace(/(?<=[^:\\/])[\\/]+$/, '') : raw;
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}
