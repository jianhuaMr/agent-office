/**
 * (WP12) The only I/O of the staff directory: `<userData>/staff.json` and the `.git` probe for
 * department keys.
 *
 * - Load: missing → a fresh file (`state: 'new'`, the first run: migrate); damaged (it does not
 *   parse, or has the wrong shape) → a copy is kept as `staff.json.bad-<time>` (the newest
 *   STAFF_BAD_KEEP only) and the newest valid backup is restored over it (`state: 'restored'`);
 *   only when no backup is valid is the damaged file moved aside and a fresh file started
 *   (`state: 'reset'`). Single damaged entries are left out, the rest is kept. A file that cannot be *read* (EACCES, EBUSY, EIO… — locked by
 *   an antivirus, a sync client, a flaky disk) is not corrupt: reading is retried briefly; if it
 *   still fails the directory runs in memory and is never saved (`state: 'unavailable'`,
 *   `readOnly`), so a real staff.json is never overwritten by one we could not read. The same
 *   when a corrupt file cannot be moved aside. `recover()` tries again later (the service
 *   schedules it); once it succeeds the store holds the file's data and is writable. Never throws.
 * - Save: debounced (1 s), atomic and durable (temp file, fsync, rename), `flush()` on quit;
 *   (v0.3.0) `flushSync()` writes the same way synchronously (quit, system shutdown: the last
 *   second of changes is not lost while the asynchronous write would still be waiting). A
 *   crash between writing the temp file and the rename leaves staff.json as it was; the orphaned
 *   temp file is removed at the next start. Rolling backups (backups.ts): before staff.json is
 *   replaced, the file on disk — if it validates completely — becomes `staff.json.bak-1` (the
 *   older ones shift to bak-2 … bak-N), at most once per STAFF_BACKUP_INTERVAL_MS.
 * - `filePath: ''` keeps everything in memory (tests, no userData).
 * - (v0.3.0) Log lines name the file by its base name and a failure by its error code only (the
 *   log file is kept on disk, docs: README "出问题时"; fs messages carry the full path).
 */
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  backupDue,
  backupFileName,
  backupFileNames,
  backupShiftPlan,
  badFilesToPrune,
  keepAsBackup,
  pickBackup,
  STAFF_BACKUP_COUNT,
  STAFF_BACKUP_INTERVAL_MS,
  staleTempFiles
} from './backups';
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
  /** (tests) every rename: moving a corrupt file aside, shifting backups, the temp file → staff.json step of a write */
  rename?: (from: string, to: string) => Promise<void>;
  /** (tests) keeping a copy of a damaged file before a backup is restored over it */
  copyFile?: (from: string, to: string) => Promise<void>;
  /** (tests) STAFF_BACKUP_INTERVAL_MS */
  backupIntervalMs?: number;
  retryDelaysMs?: readonly number[];
  /** (tests) the `.git` probe */
  statGit?: (path: string) => Promise<unknown>;
  gitProbeTimeoutMs?: number;
}

/** 'restored': the file was damaged and a backup was put in its place (like 'loaded' otherwise) */
export type StaffStoreState = 'loaded' | 'new' | 'restored' | 'reset' | 'unavailable';

/** the error code only (fs messages carry full paths) */
function errCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'error';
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
  /** a restored backup could not be written over the damaged file yet: save it at the next chance */
  dirty?: boolean;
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
  /** (v0.3.0) asynchronous writes started and not finished */
  private inflight = 0;
  /** (v0.3.0) bumped by every flushSync: an asynchronous write started before it must not rename its older content over it */
  private syncWrites = 0;
  private disposed = false;
  /** when the newest backup was made (undefined: not looked up yet) */
  private lastBackupAt: number | undefined;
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
    if (loaded.dirty) this.changed();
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
   * the file's data (or as at start: missing → 'new', damaged → the newest valid backup,
   * 'restored', or with none a fresh one, 'reset') and is writable; returns true. Otherwise nothing changes (quietly: it is retried).
   */
  async recover(): Promise<boolean> {
    if (!this.readOnly || this.disposed || !this.filePath) return false;
    const loaded = await StaffStore.load(this.opts, []);
    if (loaded.state === 'unavailable' || this.disposed) return false;
    this.currentData = loaded.data;
    this.currentState = loaded.state;
    if (loaded.dirty) this.changed();
    this.log(loaded.message ?? `${basename(this.filePath)} can be read again; the staff directory is saved from now on`);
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
            message: `cannot read ${basename(opts.filePath)} (${errCode(err)}); the staff directory runs in memory and is not saved until it can be read`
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
    // damaged: restore the newest valid backup (a copy of the damaged file is kept for diagnosis)
    const base = basename(opts.filePath);
    const bad = badFileName(opts.filePath, now);
    const candidates: { name: string; content: string | undefined }[] = [];
    for (const path of backupFileNames(opts.filePath, STAFF_BACKUP_COUNT)) {
      candidates.push({ name: path, content: await read(path).catch(() => undefined) });
    }
    const backup = pickBackup(candidates, parseStaffFileReport);
    if (backup) {
      const data = backup.parsed.file;
      try {
        // a copy, not a move: staff.json is never missing (a missing file would mean "first run")
        await (opts.copyFile ?? copyFile)(opts.filePath, bad);
      } catch (err) {
        return {
          data,
          state: 'unavailable',
          message: `${base} is damaged and cannot be copied aside (${errCode(err)}); ${basename(backup.name)} is shown but nothing is saved until it can be`
        };
      }
      await pruneBadFiles(opts.filePath);
      let dirty = false;
      try {
        await writeAtomic(opts.filePath, JSON.stringify(data) + '\n', opts.rename ?? rename);
      } catch {
        dirty = true; // staff.json is still the damaged file: the next start restores again
      }
      return { data, state: 'restored', dirty, message: `${base} was damaged (kept as ${basename(bad)}); restored from ${basename(backup.name)}` };
    }
    // no valid backup: keep the bad file for inspection, start a fresh directory
    try {
      await (opts.rename ?? rename)(opts.filePath, bad);
    } catch (err) {
      return {
        data: emptyStaffFile(now),
        state: 'unavailable',
        message: `${base} is damaged, has no valid backup and cannot be moved aside (${errCode(err)}); the staff directory runs in memory and is not saved`
      };
    }
    await pruneBadFiles(opts.filePath);
    return { data: emptyStaffFile(now), state: 'reset', message: `${base} is damaged and there is no valid backup (kept as ${basename(bad)}); starting a fresh staff directory` };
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
    const gen = this.syncWrites;
    this.inflight++;
    this.writing = this.writing.then(() => this.writeNow(text, gen)).finally(() => {
      this.inflight--;
    });
    return this.writing;
  }

  /**
   * (v0.3.0) Write pending changes now, synchronously (temp file, fsync, rename), like the
   * settings' flushSync: called when the app quits, before the asynchronous disposal that a system
   * shutdown may not wait for. Also writes while an asynchronous write is still running (its
   * content may be older; that write then leaves staff.json alone). No backup generation here
   * (that step is asynchronous; the next save makes it). Never throws.
   */
  flushSync(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.filePath || this.readOnly || this.disposed) return;
    if (!this.pending && this.inflight === 0) return;
    this.pending = false;
    this.syncWrites++;
    this.rewriteSync();
  }

  private rewriteSync(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      writeAtomicSync(this.filePath, JSON.stringify(this.data) + '\n');
    } catch (err) {
      this.log(`cannot write ${basename(this.filePath)} (${errCode(err)})`);
    }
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

  private async writeNow(text: string, gen: number): Promise<void> {
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      await writeAtomic(this.filePath, text, this.opts.rename ?? rename, async () => {
        if (this.syncWrites !== gen) throw SUPERSEDED;
        await this.keepBackup();
        // a flushSync during the backup step wrote newer content: keep it
        if (this.syncWrites !== gen) throw SUPERSEDED;
      });
      // a flushSync ran while the rename was under way: that rename may have put this older
      // content over the newer one, so the newest is written again
      if (this.syncWrites !== gen) this.rewriteSync();
    } catch (err) {
      if (err === SUPERSEDED) return;
      this.log(`cannot write ${basename(this.filePath)} (${errCode(err)})`);
    }
  }

  /**
   * Before staff.json is replaced: if a backup generation is due and the file on disk validates
   * completely, it becomes bak-1 (older copies shift; the oldest is dropped). Never throws: a
   * failed backup must not stop the save. Tried again after the interval, not at every save.
   */
  private async keepBackup(): Promise<void> {
    const now = (this.opts.now ?? Date.now)();
    if (this.lastBackupAt === undefined) this.lastBackupAt = await stat(backupFileName(this.filePath, 1)).then((s) => s.mtimeMs, () => undefined);
    if (!backupDue(this.lastBackupAt, now, this.opts.backupIntervalMs ?? STAFF_BACKUP_INTERVAL_MS)) return;
    let content: string;
    try {
      content = await (this.opts.readFile ?? ((p: string) => readFile(p, 'utf8')))(this.filePath);
    } catch {
      return; // nothing there yet (first save), or unreadable: nothing to keep
    }
    if (!keepAsBackup(parseStaffFileReport(content), Buffer.byteLength(content, 'utf8'))) return;
    this.lastBackupAt = now;
    const mv = this.opts.rename ?? rename;
    try {
      for (const [from, to] of backupShiftPlan(this.filePath, STAFF_BACKUP_COUNT)) {
        try {
          await mv(from, to);
        } catch (err) {
          if (errCode(err) !== 'ENOENT') throw err;
        }
      }
      await writeAtomic(backupFileName(this.filePath, 1), content, mv);
    } catch (err) {
      this.log(`cannot keep a backup of ${basename(this.filePath)} (${errCode(err)})`);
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

/** thrown inside a write that a newer synchronous write replaced (not an error) */
const SUPERSEDED = new Error('superseded by a synchronous write');

/** (v0.3.0) writeAtomic, synchronously: temp file (fsync'ed), then rename; the temp file is removed on failure */
function writeAtomicSync(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    const fd = openSync(tmp, 'w');
    try {
      writeSync(fd, text, null, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * Atomic, durable replace of `path`: temp file (fsync'ed), then `beforeRename` (the backup step),
 * then rename. On failure the temp file is removed and the error rethrown; `path` is untouched.
 */
async function writeAtomic(path: string, text: string, mv: (from: string, to: string) => Promise<void>, beforeRename?: () => Promise<void>): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await writeDurable(tmp, text);
    if (beforeRename) await beforeRename();
    await mv(tmp, path);
  } catch (err) {
    try {
      await unlink(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/** keep only the newest STAFF_BAD_KEEP damaged files */
async function pruneBadFiles(filePath: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dirname(filePath));
  } catch {
    return;
  }
  for (const n of badFilesToPrune(names, basename(filePath))) {
    try {
      await unlink(join(dirname(filePath), n));
    } catch {
      /* ignore */
    }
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
