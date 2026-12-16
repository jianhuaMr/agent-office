/**
 * (WP12) The only I/O of the staff directory: `<userData>/staff.json` and the `.git` probe for
 * department keys.
 *
 * - Load: missing → a fresh file (`state: 'new'`, the first run: migrate); corrupt (it does not
 *   parse, or has the wrong shape) → the bad file is kept as `staff.json.bad-<time>` and a fresh
 *   file starts (`state: 'reset'`). A file that cannot be *read* (EACCES, EBUSY, EIO… — locked by
 *   an antivirus, a sync client, a flaky disk) is not corrupt: reading is retried briefly; if it
 *   still fails the directory runs in memory and is never saved (`state: 'unavailable'`), so a
 *   real staff.json is never overwritten by one we could not read. The same when a corrupt file
 *   cannot be moved aside. Never throws.
 * - Save: debounced (1 s), atomic (temp file + rename), `flush()` on quit.
 * - `filePath: ''` keeps everything in memory (tests, no userData).
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { emptyStaffFile, parseStaffFile, type StaffFile } from './file';

export const STAFF_SAVE_DEBOUNCE_MS = 1_000;
/** pauses between attempts to read a staff.json that exists but cannot be read */
export const READ_RETRY_DELAYS_MS: readonly number[] = [100, 300, 600];
/** `.git` probes slower than this count as "no .git" (a hung network mount must not block) */
export const GIT_PROBE_TIMEOUT_MS = 1_500;

export interface StaffStoreOptions {
  /** absolute path of staff.json; '' = in memory only */
  filePath: string;
  now?: () => number;
  debounceMs?: number;
  log?: (msg: string) => void;
  /** (tests) file reading */
  readFile?: (path: string) => Promise<string>;
  /** (tests) moving a corrupt file aside */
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

export class StaffStore {
  readonly filePath: string;
  /** how the file was found at start ('new' = first run of the staff directory) */
  readonly state: StaffStoreState;
  /** the live data (mutated by the service, then `changed()`) */
  readonly data: StaffFile;
  private readonly debounceMs: number;
  private readonly log: (msg: string) => void;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending = false;
  private writing: Promise<void> = Promise.resolve();
  private disposed = false;
  /** never write (the file on disk could not be read or moved aside) */
  readonly readOnly: boolean;
  private readonly statGit: (path: string) => Promise<unknown>;
  private readonly gitProbeTimeoutMs: number;

  private constructor(opts: StaffStoreOptions, data: StaffFile, state: StaffStoreState) {
    this.filePath = opts.filePath;
    this.readOnly = state === 'unavailable';
    this.statGit = opts.statGit ?? ((p) => stat(p));
    this.gitProbeTimeoutMs = opts.gitProbeTimeoutMs ?? GIT_PROBE_TIMEOUT_MS;
    this.debounceMs = opts.debounceMs ?? STAFF_SAVE_DEBOUNCE_MS;
    this.log = opts.log ?? ((m: string) => console.warn(`[staff] ${m}`));
    this.data = data;
    this.state = state;
  }

  static async open(opts: StaffStoreOptions): Promise<StaffStore> {
    const now = (opts.now ?? (() => Date.now()))();
    const log = opts.log ?? ((m: string) => console.warn(`[staff] ${m}`));
    if (!opts.filePath) return new StaffStore(opts, emptyStaffFile(now), 'new');
    const read = opts.readFile ?? ((p: string) => readFile(p, 'utf8'));
    const delays = opts.retryDelaysMs ?? READ_RETRY_DELAYS_MS;
    let content: string | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        content = await read(opts.filePath);
        break;
      } catch (err) {
        if ((err as { code?: string }).code === 'ENOENT') return new StaffStore(opts, emptyStaffFile(now), 'new');
        const wait = delays[attempt];
        if (wait === undefined) {
          log(`cannot read ${opts.filePath} (${errMsg(err)}); the staff directory runs in memory and will not be saved this time`);
          return new StaffStore(opts, emptyStaffFile(now), 'unavailable');
        }
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    const parsed = parseStaffFile(content);
    if (parsed) return new StaffStore(opts, parsed, 'loaded');
    // corrupt: keep the bad file for inspection, start a fresh directory
    const bad = badFileName(opts.filePath, now);
    try {
      await (opts.rename ?? rename)(opts.filePath, bad);
      log(`corrupt staff file kept as ${bad}; starting a fresh staff directory`);
    } catch (err) {
      log(`corrupt staff file that cannot be moved aside (${errMsg(err)}); the staff directory runs in memory and will not be saved`);
      return new StaffStore(opts, emptyStaffFile(now), 'unavailable');
    }
    return new StaffStore(opts, emptyStaffFile(now), 'reset');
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

  /** `dir/.git` exists (directory, or a file for worktrees / submodules). */
  async hasGitEntry(dir: string): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), this.gitProbeTimeoutMs);
      (timer as { unref?: () => void }).unref?.();
    });
    const probe = this.statGit(join(dir, '.git')).then(
      () => true,
      () => false
    );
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
      await writeFile(tmp, text, 'utf8');
      await rename(tmp, this.filePath);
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
