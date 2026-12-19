/**
 * Acknowledged deliveries (`<userData>/acks.json`, docs/WIDGET.md §1.1).
 *
 *   { "version": 1, "firstRunAt": <epoch ms>, "acks": { "<sessionId>": <ackAt epoch ms> },
 *     "ended": { "<sessionId>": <endedAt epoch ms> } }
 *
 * - A finished turn of a session counts as seen when it ended at or before that session's ackAt.
 * - `firstRunAt` is set the first time the file is created (or when it is unreadable / corrupt):
 *   every turn that ended before it counts as seen, so the very first launch does not greet the
 *   user with a document in every hand.
 * - `ended` (v0.2.0, optional): when a session ended (SessionEnd hook; up to 0.2.1 also the
 *   office's end button and a dispatched process exiting).
 *   Transcripts carry no session end, so without it the replay after a restart would bring an
 *   ended session back into the office (TRUST.md §2.2 "ended means ended").
 * - acks and ends older than `ACK_RETENTION_MS` (48 h) are dropped: by then every turn they cover is far
 *   outside the `DELIVERY_KEEP_HOURS` restore window anyway.
 * - Writes are debounced and atomic (tmp file + rename). `filePath: ''` keeps everything in memory
 *   (unit tests, settings store without a userData dir).
 * - (v0.3.0) A file that exists but cannot be *read* (EACCES, EBUSY…: an antivirus, a sync client)
 *   is not a first run: reading is retried briefly; if it still fails the store runs in memory for
 *   this run (`unavailable`, with the error code in `loadError`) and never writes, so the ended
 *   sessions and acknowledgements in the file are not overwritten by an empty store.
 *
 * No Electron imports.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

export const ACKS_FILE = 'acks.json';
export const ACK_RETENTION_MS = 48 * 3_600_000;
const DEBOUNCE_MS = 500;
const MAX_ACKS = 5000;
const MAX_ID = 512;

export interface AcksFileShape {
  version: 1;
  firstRunAt: number;
  acks: Record<string, number>;
  /** (v0.2.0) when each session ended; absent in older files */
  ended?: Record<string, number>;
}

export interface AckStoreOptions {
  /** absolute path of acks.json; '' = in memory only */
  filePath: string;
  now?: () => number;
  debounceMs?: number;
  log?: (msg: string) => void;
  /** (tests) file reading */
  readFile?: (path: string) => Promise<string>;
  /** (v0.3.0) waits between read attempts of a file that exists but cannot be read */
  retryDelaysMs?: readonly number[];
}

/** (v0.3.0) acks.json exists but cannot be read: tried again after these waits (~1 s in all) */
export const ACKS_READ_RETRY_DELAYS_MS: readonly number[] = [100, 300, 600];

/** the error code only (fs messages carry full paths) */
function errCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : err instanceof Error ? err.name : 'error';
}


function isTime(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/** Parse the file content; `undefined` when it is not a usable v1 file. */
export function parseAcksFile(text: string): AcksFileShape | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.version !== 1 || !isTime(r.firstRunAt)) return undefined;
  const times = (v: unknown): Record<string, number> => {
    const out: Record<string, number> = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, t] of Object.entries(v as Record<string, unknown>)) {
        if (k.length > 0 && k.length <= MAX_ID && isTime(t)) out[k] = t;
      }
    }
    return out;
  };
  const ended = times(r.ended);
  return { version: 1, firstRunAt: r.firstRunAt, acks: times(r.acks), ...(Object.keys(ended).length ? { ended } : {}) };
}

export class AckStore {
  readonly filePath: string;
  private readonly clock: () => number;
  private readonly debounceMs: number;
  private readonly log: (msg: string) => void;
  private data: AcksFileShape;
  /** true when the file did not exist (or was unusable) at load: the first run */
  readonly firstRun: boolean;
  /**
   * (v0.3.0) the error code when acks.json exists but could not be read: the store runs in memory
   * for this run and never writes (`unavailable`)
   */
  readonly loadError: string | undefined;

  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending = false;
  private writing: Promise<void> = Promise.resolve();
  /** (v0.3.0) asynchronous writes started and not finished */
  private inflight = 0;
  /** (v0.3.0) bumped by every flushSync (see StaffStore: an older asynchronous write then skips its rename) */
  private syncWrites = 0;

  private constructor(opts: AckStoreOptions, data: AcksFileShape, firstRun: boolean, loadError?: string) {
    this.filePath = opts.filePath;
    this.loadError = loadError;
    this.clock = opts.now ?? (() => Date.now());
    this.debounceMs = opts.debounceMs ?? DEBOUNCE_MS;
    this.log = opts.log ?? ((m: string) => console.warn(`[acks] ${m}`));
    this.data = data;
    this.firstRun = firstRun;
  }

  /**
   * Load (or create) the store. Never throws: a corrupt file starts a fresh store; an unreadable
   * one a fresh store in memory that is never written (`unavailable`).
   */
  static async open(opts: AckStoreOptions): Promise<AckStore> {
    const now = (opts.now ?? (() => Date.now()))();
    const log = opts.log ?? ((m: string) => console.warn(`[acks] ${m}`));
    let data: AcksFileShape | undefined;
    let loadError: string | undefined;
    if (opts.filePath) {
      let text: string | undefined;
      const read = opts.readFile ?? ((p: string) => readFile(p, 'utf8'));
      const delays = opts.retryDelaysMs ?? ACKS_READ_RETRY_DELAYS_MS;
      for (let attempt = 0; ; attempt++) {
        try {
          text = await read(opts.filePath);
          break;
        } catch (err) {
          if ((err as { code?: string }).code === 'ENOENT') break;
          const wait = delays[attempt];
          if (wait !== undefined) {
            await new Promise((r) => setTimeout(r, wait));
            continue;
          }
          loadError = errCode(err);
          log(`cannot read ${basename(opts.filePath)}: ${loadError}; kept in memory for this run, the file is not written`);
          break;
        }
      }
      if (text !== undefined) {
        data = parseAcksFile(text);
        if (!data) log('corrupt acks file, starting fresh (earlier turns count as seen)');
      }
    }
    const firstRun = !data;
    const store = new AckStore(opts, data ?? { version: 1, firstRunAt: now, acks: {} }, firstRun, loadError);
    store.prune(now); // schedules a write when something was dropped
    if (firstRun) store.schedule();
    return store;
  }

  /** (v0.3.0) acks.json could not be read: nothing is written this run */
  get unavailable(): boolean {
    return this.loadError !== undefined;
  }

  get firstRunAt(): number {
    return this.data.firstRunAt;
  }

  /** ackAt of a session, if any. */
  ackAt(sessionId: string): number | undefined {
    return this.data.acks[sessionId];
  }

  /** A turn of `sessionId` that ended at `endedAt` has been seen (acknowledged / before first run). */
  isAcked(sessionId: string, endedAt: number): boolean {
    if (endedAt < this.data.firstRunAt) return true;
    const ack = this.data.acks[sessionId];
    return ack !== undefined && endedAt <= ack;
  }

  /** When `sessionId` ended (persisted session end), if known. */
  endedAt(sessionId: string): number | undefined {
    return this.data.ended?.[sessionId];
  }

  /** Remember that `sessionId` ended at `at` (the latest end wins). */
  recordEnded(sessionId: string, at: number): void {
    if (!sessionId || sessionId.length > MAX_ID || !isTime(at)) return;
    const ended = (this.data.ended ??= {});
    const prev = ended[sessionId];
    if (prev !== undefined && prev >= at) return;
    ended[sessionId] = at;
    const ids = Object.keys(ended);
    if (ids.length > MAX_ACKS) {
      ids.sort((x, y) => (ended[x] ?? 0) - (ended[y] ?? 0));
      for (const id of ids.slice(0, ids.length - MAX_ACKS)) delete ended[id];
    }
    this.schedule();
  }

  /** Remember that the user saw `sessionId`'s turns up to `at`. */
  record(sessionId: string, at: number): void {
    if (!sessionId || sessionId.length > MAX_ID || !isTime(at)) return;
    const prev = this.data.acks[sessionId];
    if (prev !== undefined && prev >= at) return;
    this.data.acks[sessionId] = at;
    const ids = Object.keys(this.data.acks);
    if (ids.length > MAX_ACKS) {
      // keep the newest
      ids.sort((x, y) => (this.data.acks[x] ?? 0) - (this.data.acks[y] ?? 0));
      for (const id of ids.slice(0, ids.length - MAX_ACKS)) delete this.data.acks[id];
    }
    this.schedule();
  }

  /** Drop acks and ends older than 48 h. Returns true when something was removed. */
  prune(now: number = this.clock()): boolean {
    let changed = false;
    for (const map of [this.data.acks, this.data.ended ?? {}]) {
      for (const [id, at] of Object.entries(map)) {
        if (now - at >= ACK_RETENTION_MS) {
          delete map[id];
          changed = true;
        }
      }
    }
    if (changed) this.schedule();
    return changed;
  }

  /** Current content (copy). */
  toJSON(): AcksFileShape {
    const ended = this.data.ended ?? {};
    return { version: 1, firstRunAt: this.data.firstRunAt, acks: { ...this.data.acks }, ...(Object.keys(ended).length ? { ended: { ...ended } } : {}) };
  }

  /** Write pending changes now. */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.pending) return this.writing;
    this.pending = false;
    const text = this.text();
    const gen = this.syncWrites;
    this.inflight++;
    this.writing = this.writing.then(() => this.writeNow(text, gen)).finally(() => {
      this.inflight--;
    });
    return this.writing;
  }

  /**
   * (v0.3.0) Write pending changes now, synchronously and atomically (temp file, fsync, rename):
   * the app is quitting or the system shutting down, the debounced write would not run.
   */
  flushSync(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.filePath || this.unavailable || (!this.pending && this.inflight === 0)) return;
    this.pending = false;
    this.syncWrites++;
    this.writeNowSync();
  }

  private writeNowSync(): void {
    const tmp = `${this.filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const fd = openSync(tmp, 'w');
      try {
        writeSync(fd, this.text(), null, 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.filePath);
    } catch (err) {
      this.log(`cannot write ${basename(this.filePath)}: ${errCode(err)}`);
      try {
        unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }

  private text(): string {
    return JSON.stringify(this.toJSON(), null, 2) + '\n';
  }

  /** Cancel the debounce timer (pending changes are written by a final `flush()`). */
  dispose(): Promise<void> {
    return this.flush();
  }

  private schedule(): void {
    if (!this.filePath || this.unavailable) return;
    this.pending = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.debounceMs);
    this.timer.unref?.();
  }

  /** atomic: temp file, then rename (a crash leaves acks.json as it was) */
  private async writeNow(text: string, gen: number): Promise<void> {
    if (!this.filePath || this.unavailable) return;
    const tmp = `${this.filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      await writeFile(tmp, text, 'utf8');
      // a flushSync wrote newer content meanwhile: keep it
      if (this.syncWrites !== gen) {
        await unlink(tmp).catch(() => undefined);
        return;
      }
      await rename(tmp, this.filePath);
      // a flushSync ran while the rename was under way: write the newest again
      if (this.syncWrites !== gen) this.writeNowSync();
    } catch (err) {
      this.log(`cannot write ${basename(this.filePath)}: ${errCode(err)}`);
      try {
        await unlink(tmp);
      } catch {
        /* ignore */
      }
    }
  }
}
