/**
 * Installs / removes Agent Office's hooks in `<primary config dir>/settings.json`
 * (primary = `$CLAUDE_CONFIG_DIR` or `~/.claude`).
 *
 * For each event in `hookEventsFor(transport)` we add one matcher group holding one handler, shaped
 * by the transport (`HookTransport`, shared/types.ts):
 *   http    { "type": "http", "url": "http://127.0.0.1:<port>/hooks/<token>", "timeout": 2 }
 *   command { "type": "command", "command": "<HOOK_COMMAND>", "async": true, "timeout": 5 }
 * (`matcher: "*"` only for the tool events, where it filters by tool name). `buildHookCommand`
 * is plain POSIX sh: curl reads the hook JSON from stdin, its output is discarded, it gives up
 * within a second when nothing listens and the command always exits 0, so Claude Code never
 * shows an error or waits when the office is closed. On Windows Claude Code runs command hooks
 * through Git Bash, so the same string works there.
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
 *   file + rename) after a backup `settings.json.agent-office.bak.<timestamp>` (v0.3.0: in
 *   `backupDir`, the app's own data folder, not next to the user's file; the newest
 *   MAX_BACKUPS are kept there); nothing is written when nothing changes (idempotent)
 * - (v0.3.0) a settings.json that is a symbolic link (dotfiles kept in a repository) stays a
 *   link: the temp file is written next to the link's target and renamed over the target
 * - invalid JSON (or a non-object root / malformed `hooks`) → error, no write
 * - an existing `allowedHttpHookUrls` list gets our URL pattern on an http install (removed on
 *   uninstall and on a command install); the list is never created or deleted by us
 * - the file is only touched by explicit install()/uninstall() calls
 * - other config dirs (`otherConfigDirs`, e.g. `~/.claude` once the primary dir turned out to be
 *   a login-shell CLAUDE_CONFIG_DIR) are never installed into, but status() reports our entries
 *   there and uninstall() removes them, under the same rules (token-marked entries only, backup,
 *   file style kept, nothing written when nothing changes)
 * No Electron imports.
 */
import { randomBytes } from 'node:crypto';
import { constants as fsConstants, promises as fsp } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { HookTransport, HooksPreview } from '@shared/types';
import { editJsonText, jsonEqual } from './jsonEdit';

/** The events 0.2.x installed. All of them present (for the current port) = installed. */
export const BASE_HOOK_EVENTS = [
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

/**
 * Every event we install. Added in 0.3.0, each a fact the state derivation uses and the
 * transcript cannot always give in time:
 * - StopFailure       the turn ended because of an error (rate limit, API error) → "出错"
 * - PermissionDenied  a tool call was refused → "没同意", not an error
 * - PermissionRequest a permission decision is needed → a guessed "可能在等你授权" (another hook
 *                     or rule may still allow it without a dialog; Notification `permission_prompt`
 *                     makes it certain). Only installed as an async command (`hookEventsFor`):
 *                     Claude Code does not wait for it and nothing it prints is read. Never as an
 *                     http hook, which is synchronous and whose answer is parsed as a decision.
 * Already-installed users get them only through an explicit, previewed update
 * (`InstallerStatus.updateAvailable`).
 */
export const OFFICE_HOOK_EVENTS = [...BASE_HOOK_EVENTS, 'StopFailure', 'PermissionDenied', 'PermissionRequest'] as const;

export type OfficeHookEvent = (typeof OFFICE_HOOK_EVENTS)[number];

/** Events an install with `transport` writes (PermissionRequest only as an async command). */
export function hookEventsFor(transport: HookTransport): readonly OfficeHookEvent[] {
  return transport === 'command' ? OFFICE_HOOK_EVENTS : OFFICE_HOOK_EVENTS.filter((e) => e !== 'PermissionRequest');
}

/** Events whose matcher filters by tool name: we match every tool. */
const TOOL_MATCHER_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied']);

/** Seconds Claude Code waits for our endpoint (we answer immediately). */
export const HOOK_TIMEOUT_SECONDS = 2;
/** Seconds Claude Code lets the async curl command run (curl itself gives up after 2 s). */
export const COMMAND_HOOK_TIMEOUT_SECONDS = 5;
/** Oldest Claude Code that gets precise mode (async command hooks run silently from 2.1.75). */
export const MIN_HOOKS_CLI_VERSION = '2.1.75';
export const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
const BACKUP_PREFIX = '.agent-office.bak.';
const MAX_BACKUPS = 10;
/** (v0.3.0) folder in the app's data folder (userData) that holds the backups */
export const HOOKS_BACKUP_DIR = 'hooks-backups';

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
// `--connect-timeout 1`: when nothing listens (office closed, or uninstalled with a session still
// running) the command gives up within a second, even where a refused connection is not answered
// at once; `-m 2` bounds a server that accepted but stalls. Output and errors go to /dev/null (a
// missing curl too: the shell's "not found" message is redirected), `|| true` makes it exit 0.
// Plain POSIX sh (dash, bash, the macOS /bin/sh, Git Bash on Windows): single quotes, redirections, ||.
const CMD_HEAD = "curl -s --noproxy '*' --connect-timeout 1 -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:";
const CMD_TAIL = "' >/dev/null 2>&1 || true";

/**
 * Command shapes we have written, newest first. Older ones are still recognized as ours (status,
 * repair, removal); an install rewrites them to the newest, which makes `updateAvailable` true.
 * - 0: 0.3.0  (`--connect-timeout 1`)
 * - 1: 0.1.x / 0.2.x
 * - 2: the first design of the command transport (no `--noproxy`, docs/tasks/FOLLOWUPS.md),
 *      recognized in case a development build wrote it
 */
const COMMAND_FORMATS: ReadonlyArray<{ head: string; tail: string }> = [
  { head: CMD_HEAD, tail: CMD_TAIL },
  { head: "curl -s --noproxy '*' -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:", tail: CMD_TAIL },
  { head: "curl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:", tail: CMD_TAIL }
];

/** The POSIX sh command of a `command` hook (validates port and token). */
export function buildHookCommand(port: number, token: string, format = 0): string {
  validateHookTarget(port, token);
  const f = COMMAND_FORMATS[format] ?? COMMAND_FORMATS[0]!;
  return `${f.head}${port}/hooks/${token}${f.tail}`;
}

/** Port and shape (index into COMMAND_FORMATS) of a command of ours with this token, or null. */
export function ourCommandInfo(command: unknown, token: string): { port: number; format: number } | null {
  if (typeof command !== 'string' || !token) return null;
  for (let format = 0; format < COMMAND_FORMATS.length; format++) {
    const f = COMMAND_FORMATS[format]!;
    const tail = `/hooks/${token}${f.tail}`;
    if (!command.startsWith(f.head) || !command.endsWith(tail)) continue;
    const port = command.slice(f.head.length, command.length - tail.length);
    if (/^\d{1,5}$/.test(port)) return { port: Number(port), format };
  }
  return null;
}

/** Port of a command of ours (any shape we wrote, any port, this token), or null. */
export function ourCommandPort(command: unknown, token: string): number | null {
  return ourCommandInfo(command, token)?.port ?? null;
}

/** The handler object we write for every event. */
export function buildHookHandler(target: HookTarget): JsonObject {
  validateHookTarget(target.port, target.token);
  return target.transport === 'command'
    ? { type: 'command', command: buildHookCommand(target.port, target.token), async: true, timeout: COMMAND_HOOK_TIMEOUT_SECONDS }
    : { type: 'http', url: buildHookUrl(target.port, target.token), timeout: HOOK_TIMEOUT_SECONDS };
}

/**
 * The port the hook server should listen on: the one our installed hooks point to (the first
 * valid one), so they keep reaching it; without installed hooks the settings port.
 */
export function chooseHookPort(installedPorts: readonly number[], settingsPort: number): number {
  const p = installedPorts.find((x) => Number.isInteger(x) && x > 0 && x <= 65535);
  return p ?? settingsPort;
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
 * MIN_HOOKS_CLI_VERSION; an unknown version (no CLI found, E2E) passes.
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
    const info = ourCommandInfo(h.command, token);
    if (info !== null) return { transport: 'command', port: info.port };
  }
  return null;
}

/** Matcher groups without our handlers (a group left empty is dropped; others are kept as they are). */
function dropOurs(groups: readonly unknown[], token: string): unknown[] {
  const kept: unknown[] = [];
  for (const g of groups) {
    if (isObj(g) && Array.isArray(g.hooks) && g.hooks.some((h) => isOurHook(h, token))) {
      const rest = g.hooks.filter((h) => !isOurHook(h, token));
      if (rest.length > 0) kept.push({ ...g, hooks: rest });
    } else {
      kept.push(g);
    }
  }
  return kept;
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
  const events: readonly string[] = hookEventsFor(target.transport);
  // an event this transport does not get (PermissionRequest over http): drop our entry there
  for (const event of OFFICE_HOOK_EVENTS) {
    if (events.includes(event)) continue;
    const groups = groupsOf(hooks, event);
    const kept = dropOurs(groups, token);
    if (kept.length === groups.length && kept.every((g, i) => g === groups[i])) continue; // none of ours there
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }
  for (const event of events) {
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
    const kept = dropOurs(groups, token);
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

/**
 * Port repair: a new settings object where every handler of ours (this token, any event, any
 * transport) delivers to `port`. Nothing else changes: no event is added or removed, no transport
 * switched, no other key touched. Pure; throws HOOKS_TARGET_INVALID.
 */
export function applyRepair(settings: JsonObject, port: number, token: string): JsonObject {
  validateHookTarget(port, token);
  const next = clone(settings);
  if (!isObj(next.hooks)) return next;
  for (const groups of Object.values(next.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (!isObj(g) || !Array.isArray(g.hooks)) continue;
      for (const h of g.hooks) {
        const info = ourHookInfo(h, token);
        if (!info || info.port === port || !isObj(h)) continue;
        if (info.transport === 'http') h.url = buildHookUrl(port, token);
        else h.command = buildHookCommand(port, token, ourCommandInfo(h.command, token)?.format ?? 0); // same shape
      }
    }
  }
  return next;
}

/**
 * Is `h` a handler this app wrote, with any token — the current one or one from an earlier install
 * (settings reset, another build's userData)? Recognized by shape only: an http hook to
 * `http://127.0.0.1:<port>/hooks/<token>` (or localhost) exactly as we write it (`ourShapedUrlToken`),
 * or a command of exactly one of our COMMAND_FORMATS; the token must look like ours (TOKEN_RE).
 * Used by the complete removal, after a preview.
 */
export function isAnyOfOurHooks(h: unknown): boolean {
  if (!isObj(h)) return false;
  if (h.type === 'http') return ourShapedUrlToken(h.url) !== null;
  if (h.type === 'command' && typeof h.command === 'string') {
    for (const f of COMMAND_FORMATS) {
      if (!h.command.startsWith(f.head) || !h.command.endsWith(f.tail)) continue;
      const m = /^(\d{1,5})\/hooks\/([^/]+)$/.exec(h.command.slice(f.head.length, h.command.length - f.tail.length));
      if (m && TOKEN_RE.test(m[2] as string)) return true;
    }
  }
  return false;
}

/**
 * The token of a URL of exactly the shape we write, or null: `http:` (never https: we never
 * write it), host 127.0.0.1 or localhost, an explicit port in 1024-65535 (validateHookTarget),
 * path `/hooks/<token>` and nothing else (no user, query, fragment or trailing slash). The complete removal
 * deletes what this matches with any token, so a look-alike of another local tool is kept.
 */
export function ourShapedUrlToken(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  // the raw text, not a parsed URL: `/hooks/./x`, `%41`, a default port… are normalised by URL
  const m = /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d{3,4})\/hooks\/([A-Za-z0-9_-]{16,64})$/.exec(url);
  if (!m) return null;
  const port = Number(m[1]);
  return port >= 1024 && port <= 65535 ? (m[2] as string) : null;
}

function isAnyOfOurAllowEntries(entry: unknown): boolean {
  if (typeof entry !== 'string') return false;
  const m = /^http:\/\/127\.0\.0\.1:\*\/hooks\/([^/]+)$/.exec(entry);
  return m ? TOKEN_RE.test(m[1] as string) : ourShapedUrlToken(entry) !== null;
}

/** A new settings object without the handlers `ours` matches (and our allowedHttpHookUrls entries). */
function removeHandlers(settings: JsonObject, ours: (h: unknown) => boolean, ourAllow: (e: unknown) => boolean): JsonObject {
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
        if (isObj(g) && Array.isArray(g.hooks) && g.hooks.some(ours)) {
          changed = true;
          const rest = g.hooks.filter((h) => !ours(h));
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
    if (list.some(ourAllow)) next.allowedHttpHookUrls = list.filter((e) => !ourAllow(e));
  }
  return next;
}

/** Returns a new settings object without our hooks for `token`. Pure. */
export function applyUninstall(settings: JsonObject, token: string): JsonObject {
  return removeHandlers(
    settings,
    (h) => isOurHook(h, token),
    (e) => isOurAllowEntry(e, token)
  );
}

/**
 * Complete removal ("彻底移除"): a new settings object without any handler this app ever wrote
 * (`isAnyOfOurHooks`: any token, every command shape) and without our allowedHttpHookUrls
 * entries. Groups and events left empty go, as `hooks` itself when nothing else is in it; all
 * else is kept. Pure.
 */
export function applyRemoveAll(settings: JsonObject): JsonObject {
  return removeHandlers(settings, isAnyOfOurHooks, isAnyOfOurAllowEntries);
}

/** How many handlers of ours (any token, any shape) `settings` holds whose token is not `token`. */
export function countForeignTokenHooks(settings: JsonObject, token: string): number {
  let n = 0;
  if (!isObj(settings.hooks)) return 0;
  for (const groups of Object.values(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (!isObj(g) || !Array.isArray(g.hooks)) continue;
      for (const h of g.hooks) if (isAnyOfOurHooks(h) && !isOurHook(h, token)) n++;
    }
  }
  return n;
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
  /**
   * other config dirs where an earlier install may have left entries of ours (absolute; the
   * primary dir, if listed, is skipped)
   */
  otherConfigDirs?: () => string[];
  /** port the hook server listens on (hooks must deliver to it) */
  port: () => number;
  token: () => string;
  /** transport an install writes ('auto' already resolved) */
  transport: () => HookTransport | Promise<HookTransport>;
  /**
   * (v0.3.0) folder for the backups made before each write (the app's data folder). Without it a
   * backup goes next to the file, as up to 0.2.x.
   */
  backupDir?: () => string;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface InstallerStatus {
  /**
   * every event 0.2.x installed (BASE_HOOK_EVENTS) has an entry of ours for the current port,
   * all with the same transport: precise mode works
   */
  installed: boolean;
  /**
   * installed, but an install now would change our entries: events added since (0.3.0) are
   * missing, or an entry is in an older form. Never applied by itself: Settings offers the
   * previewed update.
   */
  updateAvailable: boolean;
  partial: boolean;
  settingsPath: string;
  /** ports referenced by our installed entries */
  ports: number[];
  /** transport of our entries when they all use the same one */
  transport?: HookTransport;
  /** settings.json files other than `settingsPath` that hold entries of ours (otherConfigDirs) */
  elsewhere: string[];
  /**
   * entries this app wrote with another token (an earlier install whose token was lost: settings
   * reset, another build), in the primary and the other files. Only the complete removal deletes
   * them; they never count as installed.
   */
  leftovers: number;
  error?: string;
}

/**
 * (v0.3.0) status() without a token: the office's settings file could not be read this run, so it
 * cannot tell whether entries of its shape are the current install or leftovers.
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

/**
 * (v0.3.0) The file a write must replace: `path` itself, or the target of a symbolic link (so
 * the link stays a link). A link whose target does not exist is refused: creating a file at
 * a place the user's link points to is not ours to decide.
 */
export async function linkTarget(path: string): Promise<string> {
  let st;
  try {
    st = await fsp.lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return path;
    throw err;
  }
  if (!st.isSymbolicLink()) return path;
  try {
    return await fsp.realpath(path);
  } catch (err) {
    throw new Error(`HOOKS_SETTINGS_LINK_BROKEN: settings.json is a link to a file that cannot be found (${(err as NodeJS.ErrnoException).code ?? 'error'}).`);
  }
}

/** Copy `from` to `to`, or to `to-2`, `to-3`… when a backup of that name exists (same millisecond). */
async function copyUnique(from: string, to: string): Promise<string> {
  for (let n = 1; ; n++) {
    const name = n === 1 ? to : `${to}-${n}`;
    try {
      await fsp.copyFile(from, name, fsConstants.COPYFILE_EXCL);
      return name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 100) throw err;
    }
  }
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

  /** settings.json of the other config dirs (never the primary one) */
  private otherSettingsPaths(): string[] {
    const primary = this.settingsPath;
    const out: string[] = [];
    for (const dir of this.deps.otherConfigDirs?.() ?? []) {
      const p = join(dir, 'settings.json');
      if (p !== primary && !out.includes(p)) out.push(p);
    }
    return out;
  }

  /** Before/after text of an install, or of a port repair (never writes). */
  async preview(action: 'install' | 'repair' = 'install'): Promise<HooksPreview> {
    const { text, exists } = await this.read(this.settingsPath);
    const style = exists ? detectJsonStyle(text) : DEFAULT_JSON_STYLE;
    const before = parseSettingsText(text);
    if (action === 'repair') {
      const port = this.deps.port();
      const after = exists ? editSettingsText(text, exists, before, applyRepair(before, port, this.requireToken()), style) : '';
      const transport = inspectHooks(before, port, this.requireToken()).transports;
      return {
        settingsPath: this.settingsPath,
        before: text,
        after,
        creates: false,
        action,
        ...(transport.length === 1 ? { transport: transport[0] } : {})
      };
    }
    const target = await this.target();
    const after = editSettingsText(text, exists, before, applyInstall(before, target), style);
    return { settingsPath: this.settingsPath, before: exists ? text : '', after, creates: !exists, transport: target.transport, action };
  }

  /**
   * Points our entries in the primary settings.json at the current port (after the hook server
   * had to move): only the port inside our own entries changes. Never creates the file.
   */
  repair(): Promise<WriteOutcome> {
    return this.serialize(async () => {
      const token = this.requireToken();
      const port = this.deps.port();
      validateHookTarget(port, token);
      return this.rewrite(this.settingsPath, (s) => applyRepair(s, port, token), false);
    });
  }

  install(): Promise<WriteOutcome> {
    return this.serialize(async () => {
      const target = await this.target();
      return this.rewrite(this.settingsPath, (s) => applyInstall(s, target), true);
    });
  }

  /**
   * Complete removal ("彻底移除"): every entry this app ever wrote (`applyRemoveAll`: any token,
   * every command shape) from the primary settings.json, then from the other dirs' files. The
   * outcome is the primary file's; `changed` is true when any file changed. An unreadable or
   * invalid other file is left alone (logged): it must not block removing ours where we can.
   */
  uninstall(): Promise<WriteOutcome> {
    return this.serialize(async () => {
      const main = await this.rewrite(this.settingsPath, applyRemoveAll, false);
      let changed = main.changed;
      for (const path of this.otherSettingsPaths()) {
        try {
          if ((await this.rewrite(path, applyRemoveAll, false)).changed) changed = true;
        } catch (err) {
          this.log(`could not remove our hooks from ${path}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return { ...main, changed };
    });
  }

  /**
   * Before/after text of the complete removal, for the primary file and (in `others`) every other
   * file it would change (never writes). An invalid primary file throws, like the removal would;
   * an unreadable / invalid other file is left out, as the removal leaves it alone.
   */
  async previewRemove(): Promise<HooksPreview> {
    const one = async (path: string): Promise<{ settingsPath: string; before: string; after: string }> => {
      const { text, exists } = await this.read(path);
      if (!exists) return { settingsPath: path, before: '', after: '' };
      const before = parseSettingsText(text);
      const next = applyRemoveAll(before);
      const after = jsonEqual(before, next) ? text : editSettingsText(text, true, before, next, detectJsonStyle(text));
      return { settingsPath: path, before: text, after };
    };
    const main = await one(this.settingsPath);
    const others: Array<{ settingsPath: string; before: string; after: string }> = [];
    for (const path of this.otherSettingsPaths()) {
      try {
        const o = await one(path);
        if (o.after !== o.before) others.push(o);
      } catch {
        /* left alone by the removal too */
      }
    }
    return { ...main, creates: false, action: 'remove', ...(others.length > 0 ? { others } : {}) };
  }

  /**
   * Our entries in the primary file decide installed / partial. Entries of ours only in another
   * dir's file (an earlier install into `~/.claude`) count as partial, so they are shown and can
   * be removed; their ports are reported when the primary file has none.
   */
  async status(): Promise<InstallerStatus> {
    const settingsPath = this.settingsPath;
    const token = this.deps.token();
    const elsewhere: string[] = [];
    const otherPorts: number[] = [];
    let leftovers = 0;
    {
      for (const path of this.otherSettingsPaths()) {
        try {
          const { text, exists } = await this.read(path);
          if (!exists) continue;
          const parsed = parseSettingsText(text);
          if (!token) {
            // the token is unknown: entries of our shape may be the current install's
            if (countForeignTokenHooks(parsed, token) > 0) elsewhere.push(path);
            continue;
          }
          leftovers += countForeignTokenHooks(parsed, token);
          const info = inspectHooks(parsed, this.deps.port(), token);
          if (info.present.length === 0) continue;
          elsewhere.push(path);
          for (const p of info.ports) if (!otherPorts.includes(p)) otherPorts.push(p);
        } catch {
          /* unreadable or invalid: not ours to judge */
        }
      }
    }
    try {
      const { text, exists } = await this.read(settingsPath);
      const settings = exists ? parseSettingsText(text) : {};
      if (!token) {
        // (v0.3.0) the app's own settings could not be read, so the token our entries carry is
        // unknown: entries of our shape can be neither "installed" nor "leftovers". Without any,
        // "not installed" is certain; with some, they are reported as present, with the reason.
        const ours = countForeignTokenHooks(settings, token) > 0 || elsewhere.length > 0;
        return {
          installed: false,
          updateAvailable: false,
          partial: ours,
          settingsPath,
          ports: [],
          elsewhere,
          leftovers: 0,
          ...(ours ? { error: HOOKS_TOKEN_UNKNOWN } : {})
        };
      }
      leftovers += countForeignTokenHooks(settings, token);
      if (!exists) {
        return { installed: false, updateAvailable: false, partial: elsewhere.length > 0, settingsPath, ports: otherPorts, elsewhere, leftovers };
      }
      const info = inspectHooks(settings, this.deps.port(), token);
      const transport = info.transports.length === 1 ? info.transports[0] : undefined;
      const installed = transport !== undefined && BASE_HOOK_EVENTS.every((e) => info.exact.includes(e));
      // what an install with the same transport and port would still change
      const updateAvailable =
        installed && transport !== undefined && !jsonEqual(settings, applyInstall(settings, { transport, port: this.deps.port(), token }));
      return {
        installed,
        updateAvailable,
        partial: !installed && (info.present.length > 0 || elsewhere.length > 0),
        settingsPath,
        ports: info.ports.length > 0 ? info.ports : otherPorts,
        ...(transport ? { transport } : {}),
        elsewhere,
        leftovers
      };
    } catch (err) {
      return {
        installed: false,
        updateAvailable: false,
        partial: elsewhere.length > 0,
        settingsPath,
        ports: otherPorts,
        elsewhere,
        leftovers,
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

  private async read(path: string): Promise<{ text: string; exists: boolean }> {
    try {
      return { text: await fsp.readFile(path, 'utf8'), exists: true };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', exists: false };
      throw err;
    }
  }

  private async rewrite(settingsPath: string, transform: (s: JsonObject) => JsonObject, createIfMissing: boolean): Promise<WriteOutcome> {
    const { text, exists } = await this.read(settingsPath);
    if (!exists && !createIfMissing) return { changed: false, settingsPath };
    const before = parseSettingsText(text); // throws → no write
    const style = exists ? detectJsonStyle(text) : DEFAULT_JSON_STYLE;
    const next = transform(before);
    // semantically unchanged: leave the user's file alone (an existing blank file stays blank)
    if (exists && jsonEqual(before, next)) return { changed: false, settingsPath };
    const afterText = editSettingsText(text, exists, before, next, style);
    if (exists && afterText === text) return { changed: false, settingsPath };

    // a symbolic link stays one: write next to its target and rename over the target
    const target = await linkTarget(settingsPath);
    const dir = dirname(target);
    await fsp.mkdir(dir, { recursive: true });
    let backupPath: string | undefined;
    let mode: number | undefined;
    if (exists) {
      const stat = await fsp.stat(target);
      mode = stat.mode & 0o777;
      const backupDir = this.deps.backupDir?.() || dirname(settingsPath);
      await fsp.mkdir(backupDir, { recursive: true });
      backupPath = await copyUnique(target, join(backupDir, `${basename(settingsPath)}${BACKUP_PREFIX}${backupStamp(this.deps.now?.() ?? new Date())}`));
      await this.pruneBackups(backupDir, settingsPath).catch(() => undefined);
    }
    const tmp = join(dir, `.${basename(target)}.agent-office-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
    try {
      await fsp.writeFile(tmp, afterText, { encoding: 'utf8', mode: mode ?? 0o644 });
      await renameReplacing(tmp, target);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    this.log(`updated ${settingsPath}${backupPath ? ` (backup ${basename(backupPath)})` : ' (created)'}`);
    return { changed: true, settingsPath, ...(backupPath ? { backupPath } : {}) };
  }

  /** Keep only our MAX_BACKUPS most recent backups. */
  private async pruneBackups(dir: string, settingsPath: string): Promise<void> {
    const prefix = `${basename(settingsPath)}${BACKUP_PREFIX}`;
    const names = (await fsp.readdir(dir)).filter((n) => n.startsWith(prefix)).sort();
    for (const name of names.slice(0, Math.max(0, names.length - MAX_BACKUPS))) {
      await fsp.rm(join(dir, name), { force: true });
    }
  }
}
