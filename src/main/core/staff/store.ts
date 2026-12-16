/**
 * (WP12) The only I/O of the staff directory: `<userData>/staff.json` and the `.git` probe for
 * department keys.
 *
 * - Load: missing → a fresh file (`state: 'new'`, the first run: migrate); unreadable or corrupt →
 *   the bad file is kept as `staff.json.bad-<time>` and a fresh file starts (`state: 'reset'`).
 *   Never throws.
 * - Save: debounced (1 s), atomic (temp file + rename), `flush()` on quit.
 * - `filePath: ''` keeps everything in memory (tests, no userData).
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { emptyStaffFile, parseStaffFile, type StaffFile } from './file';

export const STAFF_SAVE_DEBOUNCE_MS = 1_000;

export interface StaffStoreOptions {
  /** absolute path of staff.json; '' = in memory only */
  filePath: string;
  now?: () => number;
  debounceMs?: number;
  log?: (msg: string) => void;
}

export type StaffStoreState = 'loaded' | 'new' | 'reset';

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

  private constructor(opts: StaffStoreOptions, data: StaffFile, state: StaffStoreState) {
    this.filePath = opts.filePath;
    this.debounceMs = opts.debounceMs ?? STAFF_SAVE_DEBOUNCE_MS;
    this.log = opts.log ?? ((m: string) => console.warn(`[staff] ${m}`));
    this.data = data;
    this.state = state;
  }

  static async open(opts: StaffStoreOptions): Promise<StaffStore> {
    const now = (opts.now ?? (() => Date.now()))();
    const log = opts.log ?? ((m: string) => console.warn(`[staff] ${m}`));
    if (!opts.filePath) return new StaffStore(opts, emptyStaffFile(now), 'new');
    let content: string | undefined;
    let unreadable = false;
    try {
      content = await readFile(opts.filePath, 'utf8');
    } catch (err) {
      if ((err as { code?: string }).code !== 'ENOENT') {
        unreadable = true;
        log(`cannot read ${opts.filePath}: ${errMsg(err)}`);
      }
    }
    if (content === undefined && !unreadable) return new StaffStore(opts, emptyStaffFile(now), 'new');
    const parsed = content !== undefined ? parseStaffFile(content) : undefined;
    if (parsed) return new StaffStore(opts, parsed, 'loaded');
    // corrupt: keep the bad file for inspection, start a fresh directory
    const bad = badFileName(opts.filePath, now);
    try {
      await rename(opts.filePath, bad);
      log(`corrupt staff file kept as ${bad}; starting a fresh staff directory`);
    } catch (err) {
      log(`corrupt staff file, cannot back it up (${errMsg(err)}); starting a fresh staff directory`);
    }
    const store = new StaffStore(opts, emptyStaffFile(now), 'reset');
    return store;
  }

  /** The data changed: write it (debounced). */
  changed(): void {
    if (!this.filePath || this.disposed) return;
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
    try {
      await stat(join(dir, '.git'));
      return true;
    } catch {
      return false;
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
