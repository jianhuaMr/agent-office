/**
 * Persistent settings store (`<userData>/settings.json`).
 *
 * - load: parse + `sanitizeSettings` (corrupt/missing file -> defaults; a corrupt file is
 *   kept aside as `settings.json.corrupt-<ts>`)
 * - (v0.3.0) a settings.json that exists but cannot be *read* (EACCES, EBUSY, EPERM… — held by an
 *   antivirus or a sync client) is not missing and not corrupt: reading is retried briefly; if it
 *   still fails, defaults are used in memory for this run (`unreadable`), nothing is ever written
 *   over the file and no hook token is generated: the real token is unknown, so the hooks status
 *   must not judge entries by a made-up one
 * - `update`: deep-merge + sanitize, notify listeners `(next, prev)` when something changed,
 *   persist with a debounced (300ms) atomic write (tmp file + rename); `flush()` writes now;
 *   `flushSync()` writes pending changes synchronously (system shutdown, v0.3.0)
 * - `hooks.token`: 24 random url-safe chars generated (and persisted) when empty
 * - `locale()`: 'auto' -> system locale (`zh*` -> zh-CN, else en)
 * - the file carries `schemaVersion`; older files are migrated once on load
 *   (settingsMigrations.ts) and written back with the new version
 *
 * Electron is optional: `filePath`/`dir` and `systemLocale` are injectable; without them the
 * store falls back to `app.getPath('userData')` / `app.getLocale()` when running inside
 * Electron, and to an in-memory store otherwise (unit tests).
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { defaultSettings, sanitizeSettings } from '@shared/settings';
import type { DeepPartial } from '@shared/ipc';
import type { Locale, LocaleSetting, Settings } from '@shared/types';
import type { SettingsStore } from '../contracts';
import { migrateSettings, SETTINGS_SCHEMA_KEY, SETTINGS_SCHEMA_VERSION } from './settingsMigrations';

export interface SettingsStoreOptions {
  /** absolute path of settings.json (index.ts passes `<userData>/settings.json`) */
  filePath?: string;
  /** directory holding settings.json (alternative to `filePath`) */
  dir?: string;
  /** system UI locale, e.g. `app.getLocale()` -> "zh-CN" / "en-US" */
  systemLocale?: () => string;
  /** debounce for writes (default 300ms) */
  debounceMs?: number;
  /** token generator (tests) */
  generateToken?: () => string;
  /** log sink for IO problems */
  log?: (msg: string) => void;
  /** (v0.3.0) keep the settings in memory only (the store could not be opened: defaults for this run) */
  inMemory?: boolean;
  /** (v0.3.0) settings.json exists but could not be read (the error) or parsed ('corrupt'): defaults are used */
  onLoadIssue?: (err: unknown) => void;
  /** (tests) file reading */
  readFile?: (path: string) => Promise<string>;
  /** (v0.3.0) waits between read attempts of a file that exists but cannot be read */
  retryDelaysMs?: readonly number[];
}

export const SETTINGS_FILE = 'settings.json';
const DEBOUNCE_MS = 300;
/** (v0.3.0) settings.json exists but cannot be read: tried again after these waits (~1 s in all) */
export const SETTINGS_READ_RETRY_DELAYS_MS: readonly number[] = [100, 300, 600];

export function resolveLocale(setting: LocaleSetting, systemLocale: string): Locale {
  if (setting === 'zh-CN' || setting === 'en') return setting;
  return (systemLocale ?? '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

/** 24 random url-safe characters ([A-Za-z0-9_-]). */
export function generateHookToken(): string {
  return randomBytes(18).toString('base64url');
}

interface ElectronAppLike {
  getPath(name: 'userData'): string;
  getLocale(): string;
}

async function electronApp(): Promise<ElectronAppLike | undefined> {
  try {
    const mod = (await import('electron')) as unknown as { app?: ElectronAppLike; default?: { app?: ElectronAppLike } };
    const app = mod.app ?? mod.default?.app;
    return app && typeof app.getPath === 'function' ? app : undefined;
  } catch {
    return undefined;
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function createSettingsStore(opts: SettingsStoreOptions = {}): Promise<SettingsStore> {
  const log = opts.log ?? ((m: string) => console.warn(`[settings] ${m}`));
  const debounceMs = opts.debounceMs ?? DEBOUNCE_MS;
  const genToken = opts.generateToken ?? generateHookToken;

  let filePath = opts.inMemory ? '' : (opts.filePath ?? (opts.dir ? join(opts.dir, SETTINGS_FILE) : ''));
  let systemLocale = opts.systemLocale;
  if ((!filePath && !opts.inMemory) || !systemLocale) {
    const app = await electronApp();
    if (app) {
      if (!filePath && !opts.inMemory) {
        try {
          filePath = join(app.getPath('userData'), SETTINGS_FILE);
        } catch {
          /* app not ready: stay in memory */
        }
      }
      systemLocale ??= () => app.getLocale();
    }
  }
  let persistent = filePath.length > 0;
  /** (v0.3.0) the file exists but could not be read: in memory for this run, token unknown */
  let unreadable = false;
  const sysLocale = systemLocale ?? (() => 'en');

  /* ------------------------------------ load ------------------------------------ */

  let current: Settings = defaultSettings();
  let dirtyOnLoad = false;
  /** the version written with the settings (the file's own when it comes from a newer release) */
  let schemaVersion = SETTINGS_SCHEMA_VERSION;
  if (persistent) {
    let text: string | undefined;
    const read = opts.readFile ?? ((p: string) => readFile(p, 'utf8'));
    const delays = opts.retryDelaysMs ?? SETTINGS_READ_RETRY_DELAYS_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        text = await read(filePath);
        break;
      } catch (err) {
        if ((err as { code?: string }).code === 'ENOENT') break;
        const wait = delays[attempt];
        if (wait !== undefined) {
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        // never write defaults over a file we could not read: it holds the user's settings and
        // the hook token the installed hooks carry
        log(`cannot read ${filePath}: ${errMsg(err)}; defaults are used for this run and nothing is saved`);
        opts.onLoadIssue?.(err);
        unreadable = true;
        persistent = false;
        break;
      }
    }
    if (text !== undefined) {
      try {
        const migrated = migrateSettings(JSON.parse(text));
        current = sanitizeSettings(migrated.value);
        schemaVersion = migrated.version;
        if (migrated.from < migrated.version) {
          dirtyOnLoad = true;
          for (const m of migrated.applied) log(`migrated settings to schema ${m.to}: ${m.what}`);
        }
      } catch (err) {
        log(`corrupt settings file, using defaults: ${errMsg(err)}`);
        opts.onLoadIssue?.('corrupt');
        current = defaultSettings();
        dirtyOnLoad = true;
        try {
          await rename(filePath, `${filePath}.corrupt-${Date.now()}`);
        } catch {
          /* best effort */
        }
      }
    }
  }
  if (!current.hooks.token && !unreadable) {
    current = { ...current, hooks: { ...current.hooks, token: genToken() } };
    dirtyOnLoad = true;
  }

  /* ------------------------------------ write ------------------------------------ */

  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();
  let pending = false;

  /** what both writes put on disk: the settings stamped with their schema version */
  function snapshotText(): string {
    return JSON.stringify({ ...current, [SETTINGS_SCHEMA_KEY]: schemaVersion }, null, 2) + '\n';
  }

  async function writeNow(): Promise<void> {
    if (!persistent) return;
    const snapshot = snapshotText();
    const tmp = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(tmp, snapshot, 'utf8');
      await rename(tmp, filePath);
    } catch (err) {
      log(`cannot write ${filePath}: ${errMsg(err)}`);
      try {
        await unlink(tmp);
      } catch {
        /* ignore */
      }
    }
  }

  function schedule(): void {
    if (!persistent) return;
    pending = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, debounceMs);
  }

  function flush(): Promise<void> {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!pending) return writing;
    pending = false;
    // serialize writes; each one writes the latest state
    writing = writing.then(writeNow);
    return writing;
  }

  function flushSync(): void {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!pending || !persistent) return;
    pending = false;
    const snapshot = snapshotText(); // same as writeNow: without the version, migrations would run again
    const tmp = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(tmp, snapshot, 'utf8');
      renameSync(tmp, filePath);
    } catch (err) {
      log(`cannot write ${filePath}: ${errMsg(err)}`);
      try {
        unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }

  if (dirtyOnLoad) schedule();

  /* ------------------------------------ store ------------------------------------ */

  const listeners = new Set<(s: Settings, prev: Settings) => void>();

  const store: SettingsStore = {
    filePath,
    unreadable,
    get: () => current,
    update(patch: DeepPartial<Settings>): Settings {
      const prev = current;
      let next = sanitizeSettings(patch, prev);
      if (!next.hooks.token && !unreadable) next = { ...next, hooks: { ...next.hooks, token: genToken() } };
      if (JSON.stringify(next) === JSON.stringify(prev)) return prev;
      current = next;
      schedule();
      for (const cb of [...listeners]) {
        try {
          cb(next, prev);
        } catch (err) {
          log(`listener failed: ${errMsg(err)}`);
        }
      }
      return next;
    },
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    locale: () => resolveLocale(current.locale, safeLocale(sysLocale)),
    flush,
    flushSync
  };
  return store;
}

function safeLocale(fn: () => string): string {
  try {
    return fn() ?? 'en';
  } catch {
    return 'en';
  }
}
