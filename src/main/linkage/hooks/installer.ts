/**
 * Installs / removes Agent Office's HTTP hooks in `<primary config dir>/settings.json`
 * (primary = `$CLAUDE_CONFIG_DIR` or `~/.claude`).
 *
 * For each event in `OFFICE_HOOK_EVENTS` we add one matcher group
 *   { "matcher": "*", "hooks": [{ "type": "http", "url": "http://127.0.0.1:<port>/hooks/<token>", "timeout": 2 }] }
 * (`matcher` only for the tool events, where it filters by tool name).
 *
 * Rules:
 * - our entries are recognized by an http(s) URL on 127.0.0.1/localhost (any port) whose
 *   path is `/hooks/<token>`; everything else is preserved, including key order
 * - written as 2-space JSON + trailing newline, atomically (temp file + rename), after a
 *   backup `settings.json.agent-office.bak.<timestamp>`; nothing is written when nothing
 *   changes (idempotent)
 * - invalid JSON (or a non-object root / malformed `hooks`) → error, no write
 * - an existing `allowedHttpHookUrls` list gets our URL pattern on install (removed on
 *   uninstall); the list is never created or deleted by us
 * - the file is only touched by explicit install()/uninstall() calls
 * No Electron imports.
 */
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { HooksPreview } from '@shared/types';

export const OFFICE_HOOK_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'PreCompact'
] as const;

export type OfficeHookEvent = (typeof OFFICE_HOOK_EVENTS)[number];

/** Events whose matcher filters by tool name: we match every tool. */
const TOOL_MATCHER_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

/** Seconds Claude Code waits for our endpoint (we answer immediately). */
export const HOOK_TIMEOUT_SECONDS = 2;
const BACKUP_PREFIX = '.agent-office.bak.';
const MAX_BACKUPS = 10;

type JsonObject = Record<string, unknown>;

function isObj(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export class SettingsFileError extends Error {
  constructor(message: string) {
    super(`SETTINGS_INVALID: ${message}`);
    this.name = 'SettingsFileError';
  }
}

export function buildHookUrl(port: number, token: string): string {
  return `http://127.0.0.1:${port}/hooks/${token}`;
}

/** Pattern added to an existing `allowedHttpHookUrls` list (any port). */
export function allowedUrlPattern(token: string): string {
  return `http://127.0.0.1:*/hooks/${token}`;
}

/** Is `url` one of ours (any port)? */
export function isOurHookUrl(url: unknown, token: string): boolean {
  if (typeof url !== 'string' || !token) return false;
  try {
    const u = new URL(url);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === '127.0.0.1' || u.hostname === 'localhost') &&
      u.pathname === `/hooks/${token}`
    );
  } catch {
    return false;
  }
}

function isOurAllowEntry(entry: unknown, token: string): boolean {
  return typeof entry === 'string' && (entry === allowedUrlPattern(token) || isOurHookUrl(entry, token));
}

function isOurHook(h: unknown, token: string): boolean {
  return isObj(h) && h.type === 'http' && isOurHookUrl(h.url, token);
}

function desiredGroup(event: string, url: string): JsonObject {
  return {
    ...(TOOL_MATCHER_EVENTS.has(event) ? { matcher: '*' } : {}),
    hooks: [{ type: 'http', url, timeout: HOOK_TIMEOUT_SECONDS }]
  };
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

/** Parses settings text. '' / whitespace → {}. Throws SettingsFileError on invalid content. */
export function parseSettingsText(text: string): JsonObject {
  const body = text.replace(/^﻿/, '');
  if (!body.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (err) {
    throw new SettingsFileError(
      `settings.json is not valid JSON (${err instanceof Error ? err.message : String(err)}). Fix it first; nothing was changed.`
    );
  }
  if (!isObj(parsed)) throw new SettingsFileError('settings.json must contain a JSON object. Nothing was changed.');
  if (parsed.hooks !== undefined && !isObj(parsed.hooks)) {
    throw new SettingsFileError('"hooks" in settings.json is not an object. Nothing was changed.');
  }
  return parsed;
}

export function stringifySettings(settings: JsonObject): string {
  return JSON.stringify(settings, null, 2) + '\n';
}

function groupsOf(hooks: JsonObject, event: string): unknown[] {
  const v = hooks[event];
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new SettingsFileError(`"hooks.${event}" in settings.json is not an array. Nothing was changed.`);
  return v;
}

/** Returns a new settings object with our hooks installed for `url`. Pure. */
export function applyInstall(settings: JsonObject, url: string, token: string): JsonObject {
  const next = clone(settings);
  const hooks: JsonObject = isObj(next.hooks) ? next.hooks : {};
  for (const event of OFFICE_HOOK_EVENTS) {
    const groups = groupsOf(hooks, event);
    const want = desiredGroup(event, url);
    // Already exactly right (one group holding only our entry, right matcher/url/timeout)?
    const ours = groups.filter((g) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some((h) => isOurHook(h, token)));
    if (ours.length === 1) {
      const g = ours[0] as JsonObject;
      const hs = g.hooks as unknown[];
      const matcherOk = TOOL_MATCHER_EVENTS.has(event) ? g.matcher === '*' : g.matcher === undefined || g.matcher === '' || g.matcher === '*';
      if (hs.length === 1 && matcherOk) {
        const h = hs[0] as JsonObject;
        if (h.url !== url || h.timeout !== HOOK_TIMEOUT_SECONDS) {
          h.url = url; // port change: update in place, keep position
          h.timeout = HOOK_TIMEOUT_SECONDS;
        }
        continue;
      }
    }
    // Otherwise drop every entry of ours for this event and append a fresh group.
    const kept: unknown[] = [];
    for (const g of groups) {
      if (isObj(g) && Array.isArray(g.hooks) && g.hooks.some((h) => isOurHook(h, token))) {
        const rest = g.hooks.filter((h) => !isOurHook(h, token));
        if (rest.length > 0) kept.push({ ...g, hooks: rest });
      } else {
        kept.push(g);
      }
    }
    kept.push(want);
    hooks[event] = kept;
  }
  next.hooks = hooks;
  if (Array.isArray(next.allowedHttpHookUrls)) {
    const list = next.allowedHttpHookUrls as unknown[];
    if (!list.some((e) => e === allowedUrlPattern(token))) {
      next.allowedHttpHookUrls = [...list.filter((e) => !isOurAllowEntry(e, token)), allowedUrlPattern(token)];
    }
  }
  return next;
}

/** Returns a new settings object without any of our hooks. Pure. */
export function applyUninstall(settings: JsonObject, token: string): JsonObject {
  const next = clone(settings);
  if (isObj(next.hooks)) {
    const hooks = next.hooks;
    let removedSomething = false;
    for (const event of Object.keys(hooks)) {
      const groups = hooks[event];
      if (!Array.isArray(groups)) continue;
      let changed = false;
      const kept: unknown[] = [];
      for (const g of groups) {
        if (isObj(g) && Array.isArray(g.hooks) && g.hooks.some((h) => isOurHook(h, token))) {
          changed = true;
          const rest = g.hooks.filter((h) => !isOurHook(h, token));
          if (rest.length > 0) kept.push({ ...g, hooks: rest });
        } else {
          kept.push(g);
        }
      }
      if (!changed) continue;
      removedSomething = true;
      if (kept.length > 0) hooks[event] = kept;
      else delete hooks[event];
    }
    if (removedSomething && Object.keys(hooks).length === 0) delete next.hooks;
  }
  if (Array.isArray(next.allowedHttpHookUrls)) {
    const list = next.allowedHttpHookUrls as unknown[];
    if (list.some((e) => isOurAllowEntry(e, token))) {
      next.allowedHttpHookUrls = list.filter((e) => !isOurAllowEntry(e, token));
    }
  }
  return next;
}

export interface HooksInspection {
  /** events having one of our entries with exactly `url` */
  exact: string[];
  /** events having one of our entries (any port) */
  present: string[];
  /** ports found in our entries */
  ports: number[];
}

export function inspectHooks(settings: JsonObject, url: string, token: string): HooksInspection {
  const out: HooksInspection = { exact: [], present: [], ports: [] };
  const hooks = isObj(settings.hooks) ? settings.hooks : {};
  for (const event of OFFICE_HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    let present = false;
    let exact = false;
    for (const g of groups) {
      if (!isObj(g) || !Array.isArray(g.hooks)) continue;
      for (const h of g.hooks) {
        if (!isOurHook(h, token)) continue;
        present = true;
        const hu = (h as JsonObject).url as string;
        if (hu === url) exact = true;
        const port = Number(new URL(hu).port || 80);
        if (!out.ports.includes(port)) out.ports.push(port);
      }
    }
    if (present) out.present.push(event);
    if (exact) out.exact.push(event);
  }
  return out;
}

/* ------------------------------------ file I/O ------------------------------------ */

export interface InstallerDeps {
  /** primary Claude config dir (absolute) */
  configDir: () => string;
  /** URL hooks must POST to (current port) */
  url: () => string;
  token: () => string;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface InstallerStatus {
  installed: boolean;
  partial: boolean;
  settingsPath: string;
  /** ports referenced by our installed entries */
  ports: number[];
  error?: string;
}

export interface WriteOutcome {
  changed: boolean;
  settingsPath: string;
  backupPath?: string;
}

function backupStamp(d: Date): string {
  const iso = d.toISOString(); // 2026-12-15T01:38:00.123Z
  return iso.replace(/[-:]/g, '').replace('.', '');
}

export class HooksInstaller {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly log: (line: string) => void;

  constructor(private readonly deps: InstallerDeps) {
    this.log = deps.log ?? ((line) => console.log(`[hooks] ${line}`));
  }

  get settingsPath(): string {
    return join(this.deps.configDir(), 'settings.json');
  }

  /** Before/after text of an install (never writes). */
  async preview(): Promise<HooksPreview> {
    const { text, exists } = await this.read();
    const token = this.requireToken();
    const after = stringifySettings(applyInstall(parseSettingsText(text), this.deps.url(), token));
    return { settingsPath: this.settingsPath, before: exists ? text : '', after, creates: !exists };
  }

  install(): Promise<WriteOutcome> {
    return this.serialize(async () => {
      const token = this.requireToken();
      return this.rewrite((s) => applyInstall(s, this.deps.url(), token), true);
    });
  }

  uninstall(): Promise<WriteOutcome> {
    return this.serialize(async () => {
      const token = this.requireToken();
      return this.rewrite((s) => applyUninstall(s, token), false);
    });
  }

  async status(): Promise<InstallerStatus> {
    const settingsPath = this.settingsPath;
    try {
      const { text, exists } = await this.read();
      if (!exists) return { installed: false, partial: false, settingsPath, ports: [] };
      const token = this.deps.token();
      if (!token) return { installed: false, partial: false, settingsPath, ports: [] };
      const info = inspectHooks(parseSettingsText(text), this.deps.url(), token);
      const installed = info.exact.length === OFFICE_HOOK_EVENTS.length;
      return { installed, partial: !installed && info.present.length > 0, settingsPath, ports: info.ports };
    } catch (err) {
      return {
        installed: false,
        partial: false,
        settingsPath,
        ports: [],
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  private requireToken(): string {
    const token = this.deps.token();
    if (!token) throw new Error('HOOKS_TOKEN_MISSING: the hook token is not configured yet.');
    return token;
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async read(): Promise<{ text: string; exists: boolean }> {
    try {
      return { text: await fsp.readFile(this.settingsPath, 'utf8'), exists: true };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', exists: false };
      throw err;
    }
  }

  private async rewrite(transform: (s: JsonObject) => JsonObject, createIfMissing: boolean): Promise<WriteOutcome> {
    const settingsPath = this.settingsPath;
    const { text, exists } = await this.read();
    if (!exists && !createIfMissing) return { changed: false, settingsPath };
    const before = parseSettingsText(text); // throws → no write
    const afterText = stringifySettings(transform(before));
    if (exists && afterText === text) return { changed: false, settingsPath };
    if (exists && afterText === stringifySettings(before) && text.trim() !== '') {
      // semantically unchanged (only formatting would differ): leave the user's file alone
      return { changed: false, settingsPath };
    }

    const dir = dirname(settingsPath);
    await fsp.mkdir(dir, { recursive: true });
    let backupPath: string | undefined;
    let mode: number | undefined;
    if (exists) {
      const stat = await fsp.stat(settingsPath);
      mode = stat.mode & 0o777;
      backupPath = `${settingsPath}${BACKUP_PREFIX}${backupStamp(this.deps.now?.() ?? new Date())}`;
      await fsp.copyFile(settingsPath, backupPath);
      await this.pruneBackups(dir).catch(() => undefined);
    }
    const tmp = join(dir, `.${basename(settingsPath)}.agent-office-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
    try {
      await fsp.writeFile(tmp, afterText, { encoding: 'utf8', mode: mode ?? 0o644 });
      await fsp.rename(tmp, settingsPath);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    this.log(`updated ${settingsPath}${backupPath ? ` (backup ${basename(backupPath)})` : ' (created)'}`);
    return { changed: true, settingsPath, ...(backupPath ? { backupPath } : {}) };
  }

  /** Keep only our MAX_BACKUPS most recent backups. */
  private async pruneBackups(dir: string): Promise<void> {
    const prefix = `${basename(this.settingsPath)}${BACKUP_PREFIX}`;
    const names = (await fsp.readdir(dir)).filter((n) => n.startsWith(prefix)).sort();
    for (const name of names.slice(0, Math.max(0, names.length - MAX_BACKUPS))) {
      await fsp.rm(join(dir, name), { force: true });
    }
  }
}
