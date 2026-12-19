/**
 * (WP12) The only I/O of the staff directory: `<userData>/staff.json` and the `.git` probe for
 * department keys.
 *
 * - Load: missing → a fresh file (`state: 'new'`, the first run: migrate); corrupt (it does not
 *   parse, or has the wrong shape) → the bad file is kept as `staff.json.bad-<time>` and a fresh
 *   file starts (`state: 'reset'`). A file that cannot be *read* (EACCES, EBUSY, EIO… — locked by
 *   an antivirus, a sync client, a flaky disk) is not corrupt: reading is retried briefly; if it
 *   still fails the directory runs in memory and is never saved (`state: 'unavailable'`,
 *   `readOnly`), so a real staff.json is never overwritten by one we could not read. The same
 *   when a corrupt file cannot be moved aside. `recover()` tries again later (the service
 *   schedules it); once it succeeds the store holds the file's data and is writable. Never throws.
 * - Save: debounced (1 s), atomic and durable (temp file, fsync, rename), `flush()` on quit. A
 *   crash between writing the temp file and the rename leaves staff.json as it was; the orphaned
 *   temp file is removed at the next start.
 * - `filePath: ''` keeps everything in memory (tests, no userData).
 */
import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { staleTempFiles } from './backups';
import type { GitProbe } from './departments';
import { emptyStaffFile, parseStaffFileReport, type StaffFile } from './file';

export const STAFF_SAVE_DEBOUNCE_MS = 1_000;
/** pauses between attempts to read a staff.json that exists but cannot be read */
export const READ_RETRY_DELAYS_MS: readonly number[] = [100, 300, 600];
/**
 * `.git` probes slower than this count as "could not be checked" (a hung network mount, or a macOS
 * permission prompt that is still open, must not block)
 */
export const GIT_PROBE_TIMEOUT_MS = 1_500;

export interface StaffStoreOptions {
  /** absolute path of staff.json; '' = in memory only */
  filePath: string;
  now?: () => number;
  debounceMs?: number;
  log?: (msg: string) => void;
  /** (tests) file reading */
  readFile?: (path: string) => Promise<string>;
  /** (tests) every rename: moving a corrupt file aside, and the temp file → staff.json step of a write */
  rename?: (from: string, to: string) => Promise<void>;
  retryDelaysMs?: readonly number[];
  /** (tests) the `.git` probe */
  statGit?: (path: string) => Promise<unknown>;
  gitProbeTimeoutMs?: number;
}

export type StaffStoreState = 'loaded' | 'new' | 'reset' | 'unavailable';

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** `staff.json.bad-20261216T140501Z` */
export function badFileName(filePath: string, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${filePath}.bad-${stamp}`;
}

interface Loaded {
  data: StaffFile;
  state: StaffStoreState;
  /** what to log about it (failures and corrupt files) */
  message?: string;
}

export class StaffStore {
  readonly filePath: string;
  private currentState: StaffStoreState;
  private currentData: StaffFile;
  private readonly opts: StaffStoreOptions;
  private readonly debounceMs: number;
  private readonly log: (msg: string) => void;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending = false;
  private writing: Promise<void> = Promise.resolve();
  private disposed = false;
  private readonly statGit: (path: string) => Promise<unknown>;
  private readonly gitProbeTimeoutMs: number;
  /** `.git` stats still running (a hung one is never issued twice) */
  private readonly gitInflight = new Map<string, Promise<GitProbe>>();

  private constructor(opts: StaffStoreOptions, loaded: Loaded) {
    this.opts = opts;
    this.filePath = opts.filePath;
    this.statGit = opts.statGit ?? ((p) => stat(p));
    this.gitProbeTimeoutMs = opts.gitProbeTimeoutMs ?? GIT_PROBE_TIMEOUT_MS;
    this.debounceMs = opts.debounceMs ?? STAFF_SAVE_DEBOUNCE_MS;
    this.log = opts.log ?? ((m: string) => console.warn(`[staff] ${m}`));
    this.currentData = loaded.data;
    this.currentState = loaded.state;
  }

  /** how the file was found ('new' = first run of the staff directory); changes once `recover()` succeeds */
  get state(): StaffStoreState {
    return this.currentState;
  }

  /** the live data (mutated by the service, then `changed()`); replaced once `recover()` succeeds */
  get data(): StaffFile {
    return this.currentData;
  }

  /** never write (the file on disk could not be read or moved aside) — until `recover()` succeeds */
  get readOnly(): boolean {
    return this.currentState === 'unavailable';
  }

  static async open(opts: StaffStoreOptions): Promise<StaffStore> {
    const loaded = await StaffStore.load(opts, opts.retryDelaysMs ?? READ_RETRY_DELAYS_MS);
    if (loaded.message) (opts.log ?? ((m: string) => console.warn(`[staff] ${m}`)))(loaded.message);
    return new StaffStore(opts, loaded);
  }

  /**
   * The file could not be read at start (`readOnly`): try once more. On success the store holds
   * the file's data (or a fresh one, as at start: missing → 'new', corrupt → moved aside,
   * 'reset') and is writable; returns true. Otherwise nothing changes (quietly: it is retried).
   */
  async recover(): Promise<boolean> {
    if (!this.readOnly || this.disposed || !this.filePath) return false;
    const loaded = await StaffStore.load(this.opts, []);
    if (loaded.state === 'unavailable' || this.disposed) return false;
    this.currentData = loaded.data;
    this.currentState = loaded.state;
    this.log(loaded.message ?? `${this.filePath} can be read again; the staff directory is saved from now on`);
    return true;
  }

  private static async load(opts: StaffStoreOptions, delays: readonly number[]): Promise<Loaded> {
    const now = (opts.now ?? (() => Date.now()))();
    if (!opts.filePath) return { data: emptyStaffFile(now), state: 'new' };
    const read = opts.readFile ?? ((p: string) => readFile(p, 'utf8'));
    let content: string | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        content = await read(opts.filePath);
        break;
      } catch (err) {
        if ((err as { code?: string }).code === 'ENOENT') {
          await removeStaleTemps(opts.filePath);
          return { data: emptyStaffFile(now), state: 'new' };
        }
        const wait = delays[attempt];
        if (wait === undefined) {
          return {
            data: emptyStaffFile(now),
            state: 'unavailable',
            message: `cannot read ${opts.filePath} (${errMsg(err)}); the staff directory runs in memory and is not saved until it can be read`
          };
        }
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    await removeStaleTemps(opts.filePath);
    const parsed = parseStaffFileReport(content);
    if (parsed) {
      // partial damage: the valid entries are kept; say how many were not (a count, never content)
      const message = parsed.dropped ? `${basename(opts.filePath)}: ${parsed.dropped} damaged entries left out, the rest is kept` : undefined;
      return { data: parsed.file, state: 'loaded', message };
    }
    // corrupt: keep the bad file for inspection, start a fresh directory
    const bad = badFileName(opts.filePath, now);
    try {
      await (opts.rename ?? rename)(opts.filePath, bad);
    } catch (err) {
      return {
        data: emptyStaffFile(now),
        state: 'unavailable',
        message: `corrupt staff file that cannot be moved aside (${errMsg(err)}); the staff directory runs in memory and is not saved`
      };
    }
    return { data: emptyStaffFile(now), state: 'reset', message: `corrupt staff file kept as ${bad}; starting a fresh staff directory` };
  }

  /** The data changed: write it (debounced). */
  changed(): void {
    if (!this.filePath || this.disposed || this.readOnly) return;
    this.pending = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.debounceMs);
    this.timer.unref?.();
  }

  /** Write pending changes now. */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.pending) return this.writing;
    this.pending = false;
    const text = JSON.stringify(this.data) + '\n';
    this.writing = this.writing.then(() => this.writeNow(text));
    return this.writing;
  }

  /** Final flush; later changes are ignored. */
  async dispose(): Promise<void> {
    await this.flush();
    this.disposed = true;
  }

  /**
   * `dir/.git` exists (directory, or a file for worktrees / submodules): true; it does not: false;
   * it could not be checked: 'unknown' — permission denied (EPERM / EACCES, e.g. a macOS
   * privacy-protected folder the user did not allow) or no answer within the timeout (e.g. while
   * the system permission prompt is open). A stat that is still running is reused, not repeated.
   */
  async hasGitEntry(dir: string): Promise<GitProbe> {
    const path = join(dir, '.git');
    let probe = this.gitInflight.get(path);
    if (!probe) {
      probe = this.statGit(path).then(
        (): GitProbe => true,
        (err: unknown): GitProbe => (isDenied(err) ? 'unknown' : false)
      );
      const p = probe;
      this.gitInflight.set(path, p);
      void p.finally(() => {
        if (this.gitInflight.get(path) === p) this.gitInflight.delete(path);
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<GitProbe>((resolve) => {
      timer = setTimeout(() => resolve('unknown'), this.gitProbeTimeoutMs);
      (timer as { unref?: () => void }).unref?.();
    });
    try {
      return await Promise.race([probe, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async writeNow(text: string): Promise<void> {
    const tmp = `${this.filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      await writeDurable(tmp, text);
      await (this.opts.rename ?? rename)(tmp, this.filePath);
    } catch (err) {
      this.log(`cannot write ${this.filePath}: ${errMsg(err)}`);
      try {
        await unlink(tmp);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Write `text` to `path` and fsync it before returning: the rename that follows must never put a
 * file in place whose content is still only in the OS cache (after a power loss that is a 0-byte
 * or partly written staff.json).
 */
async function writeDurable(path: string, text: string): Promise<void> {
  const fh = await open(path, 'w');
  try {
    await fh.writeFile(text, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/** remove `staff.json.tmp-*` (and backup temp files) left behind by a write that never finished */
async function removeStaleTemps(filePath: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dirname(filePath));
  } catch {
    return;
  }
  for (const n of staleTempFiles(names, basename(filePath))) {
    try {
      await unlink(join(dirname(filePath), n));
    } catch {
      /* ignore: tried again at the next start */
    }
  }
}

/** a file system error that says "not allowed to look", not "not there" */
export function isDenied(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'EPERM' || code === 'EACCES';
}
