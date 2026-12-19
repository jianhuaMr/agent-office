/**
 * Installs / removes Agent Office's hooks in `<primary config dir>/settings.json`
 * (primary = `$CLAUDE_CONFIG_DIR` or `~/.claude`).
 *
 * For each event in `OFFICE_HOOK_EVENTS` we add one matcher group holding one handler, shaped
 * by the transport (`HookTransport`, shared/types.ts):
 *   http    { "type": "http", "url": "http://127.0.0.1:<port>/hooks/<token>", "timeout": 2 }
 *   command { "type": "command", "command": "<HOOK_COMMAND>", "async": true, "timeout": 5 }
 * (`matcher: "*"` only for the tool events, where it filters by tool name). `buildHookCommand`
 * is plain POSIX sh: curl reads the hook JSON from stdin, its output is discarded and the
 * command always exits 0, so Claude Code never shows an error when the office is closed. On
 * Windows Claude Code runs command hooks through Git Bash, so the same string works there.
 *
 * Rules:
 * - our entries are recognized by the current token (any port): http entries by an http(s)
 *   URL on 127.0.0.1/localhost whose path is `/hooks/<token>`, command entries by the exact
 *   command shape; everything else is preserved, including key order
 * - installing with the other transport replaces our entries in the same (atomic) write
 * - token (`^[A-Za-z0-9_-]{16,64}$`) and port (1024-65535) are validated before anything is
 *   built (the command goes through a shell)
 * - edited in place (`editSettingsText`, jsonEdit.ts): only the text of the entries we add,
 *   change or remove is touched; everything else stays byte for byte (spacing, blank lines,
 *   inline arrays, key order). New entries follow the file's own style (indentation of the
 *   first indented line, EOL; 2 spaces + newline for a new file). Written atomically (temp
 *   file + rename) after a backup `settings.json.agent-office.bak.<timestamp>`; nothing is
 *   written when nothing changes (idempotent)
 * - invalid JSON (or a non-object root / malformed `hooks`) → error, no write
 * - an existing `allowedHttpHookUrls` list gets our URL pattern on an http install (removed on
 *   uninstall and on a command install); the list is never created or deleted by us
 * - the file is only touched by explicit install()/uninstall() calls
 * No Electron imports.
 */
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { HookTransport, HooksPreview } from '@shared/types';
import { editJsonText, jsonEqual } from './jsonEdit';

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
/** Seconds Claude Code lets the async curl command run (curl itself gives up after 2 s). */
export const COMMAND_HOOK_TIMEOUT_SECONDS = 5;
/** Oldest Claude Code that gets precise mode (async command hooks run silently from 2.1.75). */
export const MIN_HOOKS_CLI_VERSION = '2.1.75';
export const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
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

/** Where and how hook events are delivered. */
export interface HookTarget {
  transport: HookTransport;
  port: number;
  token: string;
}

/** Throws `HOOKS_TARGET_INVALID` unless token and port are safe to put into a URL / shell command. */
export function validateHookTarget(port: number, token: string): void {
  if (!TOKEN_RE.test(token)) throw new Error('HOOKS_TARGET_INVALID: the hook token must be 16-64 characters of A-Z a-z 0-9 _ -.');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`HOOKS_TARGET_INVALID: the hook port must be an integer in 1024-65535 (got ${String(port)}).`);
  }
}

// `--noproxy '*'`: an `http_proxy` in the user's environment must never receive the hook
// payload (prompts, tool input) or the token; curl does not bypass proxies for 127.0.0.1.
const CMD_HEAD = "curl -s --noproxy '*' -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:";
const CMD_TAIL = "' >/dev/null 2>&1 || true";

/** The POSIX sh command of a `command` hook (validates port and token). */
export function buildHookCommand(port: number, token: string): string {
  validateHookTarget(port, token);
  return `${CMD_HEAD}${port}/hooks/${token}${CMD_TAIL}`;
}

/** Port of a command of ours (exact shape, any port, this token), or null. */
export function ourCommandPort(command: unknown, token: string): number | null {
  if (typeof command !== 'string' || !token) return null;
  const tail = `/hooks/${token}${CMD_TAIL}`;
  if (!command.startsWith(CMD_HEAD) || !command.endsWith(tail)) return null;
  const port = command.slice(CMD_HEAD.length, command.length - tail.length);
  return /^\d{1,5}$/.test(port) ? Number(port) : null;
}

/** The handler object we write for every event. */
export function buildHookHandler(target: HookTarget): JsonObject {
  validateHookTarget(target.port, target.token);
  return target.transport === 'command'
    ? { type: 'command', command: buildHookCommand(target.port, target.token), async: true, timeout: COMMAND_HOOK_TIMEOUT_SECONDS }
    : { type: 'http', url: buildHookUrl(target.port, target.token), timeout: HOOK_TIMEOUT_SECONDS };
}

/**
 * 'auto' → 'command' when Claude Code can run the command here, otherwise 'http'.
 * `commandRunnable`: macOS/Linux — curl is on the PATH Claude Code sees; Windows — Git Bash was
 * found the way Claude Code finds it (it runs command hooks through Git Bash, and Git for Windows
 * ships curl; the command string is the same and the entry gets no `shell` key).
 */
export function resolveHookTransport(
  setting: 'auto' | HookTransport,
  platform: string,
  commandRunnable: boolean
): HookTransport {
  if (setting !== 'auto') return setting;
  const supported = platform === 'darwin' || platform === 'linux' || platform === 'win32';
  return supported && commandRunnable ? 'command' : 'http';
}

/**
 * Version gate: `CLI_TOO_OLD:2.1.75` when the first `x.y.z` of `cliVersion` is older than
 * MIN_HOOKS_CLI_VERSION; an unknown version (no CLI found, scripted E2E SDK) passes.
 */
export function hooksVersionError(cliVersion: string | undefined): string | undefined {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(cliVersion ?? '');
  if (!m) return undefined;
  const have = [Number(m[1]), Number(m[2]), Number(m[3])];
  const need = MIN_HOOKS_CLI_VERSION.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const a = have[i] ?? 0;
    const b = need[i] ?? 0;
    if (a !== b) return a < b ? `CLI_TOO_OLD:${MIN_HOOKS_CLI_VERSION}` : undefined;
  }
  return undefined;
}

/**
 * `fs.rename` over an existing file. On Windows a virus scanner or the search indexer can briefly
 * hold a file that was just written (EPERM / EACCES / EBUSY): retry for up to ~2 s there, the way
 * graceful-fs does, instead of failing the install. Other errors and platforms fail at once.
 */
export async function renameReplacing(from: string, to: string, platform: string = process.platform): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const transient = platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY');
      if (!transient || attempt >= 10) throw err;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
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
  return ourHookInfo(h, token) !== null;
}

/** Transport and port of a handler of ours, or null for anything else. */
function ourHookInfo(h: unknown, token: string): { transport: HookTransport; port: number } | null {
  if (!isObj(h)) return null;
  if (h.type === 'http' && isOurHookUrl(h.url, token)) {
    const u = new URL(h.url as string);
    return { transport: 'http', port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)) };
  }
  if (h.type === 'command') {
    const port = ourCommandPort(h.command, token);
    if (port !== null) return { transport: 'command', port };
  }
  return null;
}

/**
 * A handler of exactly the shape we write (http URL or curl command, any port), with any token
 * that looks like ours. Only used while our own token is unknown (status without a token).
 */
function isOurShapedHook(h: unknown): boolean {
  if (!isObj(h)) return false;
  if (h.type === 'http' && typeof h.url === 'string') {
    try {
      const u = new URL(h.url);
      const m = /^\/hooks\/([^/]+)$/.exec(u.pathname);
      return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && !!m && TOKEN_RE.test(m[1] as string);
    } catch {
      return false;
    }
  }
  if (h.type === 'command' && typeof h.command === 'string') {
    if (!h.command.startsWith(CMD_HEAD) || !h.command.endsWith(CMD_TAIL)) return false;
    const m = /^(\d{1,5})\/hooks\/([^/]+)$/.exec(h.command.slice(CMD_HEAD.length, h.command.length - CMD_TAIL.length));
    return !!m && TOKEN_RE.test(m[2] as string);
  }
  return false;
}

/** Does `settings` hold any handler of our shape (whatever its token)? */
function hasOurShapedHooks(settings: JsonObject): boolean {
  if (!isObj(settings.hooks)) return false;
  for (const groups of Object.values(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (isObj(g) && Array.isArray(g.hooks) && g.hooks.some(isOurShapedHook)) return true;
    }
  }
  return false;
}

function desiredGroup(event: string, handler: JsonObject): JsonObject {
  return {
    ...(TOOL_MATCHER_EVENTS.has(event) ? { matcher: '*' } : {}),
    hooks: [clone(handler)]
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

/** How a settings file is formatted (kept when we rewrite it). */
export interface JsonStyle {
  indent: string;
  eol: '\n' | '\r\n';
  finalNewline: boolean;
  bom: boolean;
}

export const DEFAULT_JSON_STYLE: JsonStyle = { indent: '  ', eol: '\n', finalNewline: true, bom: false };

/** Indentation of the first indented line (tab or N spaces), line ending, final newline, BOM. */
export function detectJsonStyle(text: string): JsonStyle {
  const bom = text.startsWith('\uFEFF');
  const body = bom ? text.slice(1) : text;
  if (!body.trim()) return { ...DEFAULT_JSON_STYLE, bom };
  const ws = /\n([ \t]+)\S/.exec(body)?.[1];
  const indent = !ws ? DEFAULT_JSON_STYLE.indent : ws.startsWith('\t') ? '\t' : ' '.repeat(Math.min(ws.length, 10));
  return { indent, eol: body.includes('\r\n') ? '\r\n' : '\n', finalNewline: /\n$/.test(body), bom };
}

export function stringifySettings(settings: JsonObject, style: JsonStyle = DEFAULT_JSON_STYLE): string {
  // JSON.stringify escapes newlines inside strings: every raw \n is structural whitespace
  let out = JSON.stringify(settings, null, style.indent);
  if (style.eol === '\r\n') out = out.replace(/\n/g, '\r\n');
  return (style.bom ? '\uFEFF' : '') + out + (style.finalNewline ? style.eol : '');
}

/**
 * The new text of a settings file: `text` (parsed: `before`) with only the parts that differ in
 * `after` edited; a missing / blank file is written whole in `style`.
 */
export function editSettingsText(text: string, exists: boolean, before: JsonObject, after: JsonObject, style: JsonStyle): string {
  const whole = (): string => stringifySettings(after, style);
  if (!exists || !text.replace(/^\uFEFF/, '').trim()) return whole();
  return editJsonText(text, before, after, style, whole);
}

function groupsOf(hooks: JsonObject, event: string): unknown[] {
  const v = hooks[event];
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new SettingsFileError(`"hooks.${event}" in settings.json is not an array. Nothing was changed.`);
  return v;
}

/**
 * Returns a new settings object with our hooks installed for `target` (any entries of ours
 * with another port or transport are replaced). Pure; throws HOOKS_TARGET_INVALID.
 */
export function applyInstall(settings: JsonObject, target: HookTarget): JsonObject {
  const { token } = target;
  const handler = buildHookHandler(target);
  const next = clone(settings);
  const hooks: JsonObject = isObj(next.hooks) ? next.hooks : {};
  for (const event of OFFICE_HOOK_EVENTS) {
    const groups = groupsOf(hooks, event);
    // Already one group holding only our entry, with the right matcher? Fix it in place.
    const ours = groups.filter((g) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some((h) => isOurHook(h, token)));
    if (ours.length === 1) {
      const g = ours[0] as JsonObject;
      const hs = g.hooks as unknown[];
      const matcherOk = TOOL_MATCHER_EVENTS.has(event) ? g.matcher === '*' : g.matcher === undefined || g.matcher === '' || g.matcher === '*';
      if (hs.length === 1 && matcherOk) {
        const h = hs[0] as JsonObject;
        if (h.type === handler.type) {
          // port change / repair: update in place, keep position (and any extra keys)
          for (const [k, v] of Object.entries(handler)) if (h[k] !== v) h[k] = v;
        } else {
          hs[0] = clone(handler); // transport switch: our old entry is replaced by the new one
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
    kept.push(desiredGroup(event, handler));
    hooks[event] = kept;
  }
  next.hooks = hooks;
  if (Array.isArray(next.allowedHttpHookUrls)) {
    const list = next.allowedHttpHookUrls as unknown[];
    if (target.transport === 'http') {
      if (!list.some((e) => e === allowedUrlPattern(token))) {
        next.allowedHttpHookUrls = [...list.filter((e) => !isOurAllowEntry(e, token)), allowedUrlPattern(token)];
      }
    } else if (list.some((e) => isOurAllowEntry(e, token))) {
      next.allowedHttpHookUrls = list.filter((e) => !isOurAllowEntry(e, token));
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
  /** events having one of our entries pointing at `port` (any transport) */
  exact: string[];
  /** events having one of our entries (any port) */
  present: string[];
  /** ports found in our entries */
  ports: number[];
  /** transports found in our entries */
  transports: HookTransport[];
}

export function inspectHooks(settings: JsonObject, port: number, token: string): HooksInspection {
  const out: HooksInspection = { exact: [], present: [], ports: [], transports: [] };
  const hooks = isObj(settings.hooks) ? settings.hooks : {};
  for (const event of OFFICE_HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    let present = false;
    let exact = false;
    for (const g of groups) {
      if (!isObj(g) || !Array.isArray(g.hooks)) continue;
      for (const h of g.hooks) {
        const info = ourHookInfo(h, token);
        if (!info) continue;
        present = true;
        if (info.port === port) exact = true;
        if (!out.ports.includes(info.port)) out.ports.push(info.port);
        if (!out.transports.includes(info.transport)) out.transports.push(info.transport);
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
  /** port the hook server listens on (hooks must deliver to it) */
  port: () => number;
  token: () => string;
  /** transport an install writes ('auto' already resolved) */
  transport: () => HookTransport | Promise<HookTransport>;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface InstallerStatus {
  /** every event has an entry of ours for the current port, all with the same transport */
  installed: boolean;
  partial: boolean;
  settingsPath: string;
  /** ports referenced by our installed entries */
  ports: number[];
  /** transport of our entries when they all use the same one */
  transport?: HookTransport;
  error?: string;
}

/**
 * status() without a token: the office's settings file could not be read this run, so it cannot
 * tell whether entries of its shape are the current install or leftovers.
 */
export const HOOKS_TOKEN_UNKNOWN =
  "HOOKS_TOKEN_UNKNOWN: the office's settings file could not be read, so it cannot tell whether the hooks in settings.json are its current ones. Restart the app once the file can be read.";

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
    const target = await this.target();
    const style = exists ? detectJsonStyle(text) : DEFAULT_JSON_STYLE;
    const before = parseSettingsText(text);
    const after = editSettingsText(text, exists, before, applyInstall(before, target), style);
    return { settingsPath: this.settingsPath, before: exists ? text : '', after, creates: !exists, transport: target.transport };
  }

  install(): Promise<WriteOutcome> {
    return this.serialize(async () => {
      const target = await this.target();
      return this.rewrite((s) => applyInstall(s, target), true);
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
      if (!token) {
        // the app's own settings could not be read, so the token our entries carry is unknown:
        // entries of our shape can be neither "installed" nor someone else's. Without any, "not
        // installed" is certain; with some, they are reported as present, with the reason.
        const ours = hasOurShapedHooks(parseSettingsText(text));
        return { installed: false, partial: ours, settingsPath, ports: [], ...(ours ? { error: HOOKS_TOKEN_UNKNOWN } : {}) };
      }
      const info = inspectHooks(parseSettingsText(text), this.deps.port(), token);
      const transport = info.transports.length === 1 ? info.transports[0] : undefined;
      const installed = info.exact.length === OFFICE_HOOK_EVENTS.length && transport !== undefined;
      return {
        installed,
        partial: !installed && info.present.length > 0,
        settingsPath,
        ports: info.ports,
        ...(transport ? { transport } : {})
      };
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

  private async target(): Promise<HookTarget> {
    const token = this.requireToken();
    const target: HookTarget = { transport: await this.deps.transport(), port: this.deps.port(), token };
    validateHookTarget(target.port, target.token);
    return target;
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
    const style = exists ? detectJsonStyle(text) : DEFAULT_JSON_STYLE;
    const next = transform(before);
    // semantically unchanged: leave the user's file alone (an existing blank file stays blank)
    if (exists && jsonEqual(before, next)) return { changed: false, settingsPath };
    const afterText = editSettingsText(text, exists, before, next, style);
    if (exists && afterText === text) return { changed: false, settingsPath };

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
      await renameReplacing(tmp, settingsPath);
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
