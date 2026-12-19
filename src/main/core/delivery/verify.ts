/**
 * (WP10) Verify delivery candidates on disk (docs/OFFICE.md §2.4): a candidate becomes a
 * `DeliveryItem` only when it resolves (relative to the session cwd) to an existing regular file
 * — not a symbolic link — modified during the turn: no earlier than its start and no later than
 * its end (± 2 s). Everything else — old files the reply mentions, files a later turn rewrote,
 * writes that failed, paths that never existed — is dropped silently.
 *
 * Only local files: UNC / `//host` / device (`\\?\`, `\\.\`) paths and macOS `/net/…` (autofs)
 * are rejected before any file system call (a stat there would reach out to another machine).
 *
 * Asynchronous (`fs.promises.lstat`), bounded: at most `MAX_CANDIDATES` stats per turn, at most
 * `MAX_CONCURRENT_STATS` in flight in the whole process (a slow disk never starves libuv's thread
 * pool), results after `VERIFY_TIMEOUT_MS` are ignored and queued stats of a timed-out request
 * are never started.
 *
 * "Could not be checked" is not "not there": a stat refused with EPERM / EACCES (on macOS a
 * privacy-protected folder such as Documents, Desktop, Downloads, iCloud Drive or an external
 * volume the user did not allow) or still unanswered at the timeout (e.g. while the system's
 * permission prompt is open) makes the candidate `unchecked`, not `absent`. Neither becomes an
 * item (only verified files are shown and may be opened), but the caller can tell them apart.
 * While a stat under a folder is still hanging after its request timed out, further candidates
 * under that folder are not stat'ed (they are `unchecked`): one blocked folder never takes the
 * whole limiter.
 */
import { lstat as fsLstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import nodePath from 'node:path';
import { KIND_PRIORITY, deliveryKindOf, type DeliveryItem } from '@shared/delivery';
import { MAX_CANDIDATES, type DeliveryCandidate } from './candidates';

/** a file counts when modified at or after the turn start minus this (clock skew, coarse mtimes) */
export const MTIME_SLACK_MS = 2_000;
/** verification gives up after this; the delivery is published with what was verified */
export const VERIFY_TIMEOUT_MS = 1_000;
/** at most this many items per delivery */
export const MAX_ITEMS = 20;
/** file system checks in flight at once, process-wide (libuv has 4 threads by default) */
export const MAX_CONCURRENT_STATS = 2;

export interface VerifyRequest {
  candidates: readonly DeliveryCandidate[];
  /** session cwd (relative candidates resolve against it) */
  cwd: string;
  /** epoch ms the unit of work started */
  turnStartedAt: number;
  /** epoch ms the unit of work ended: a file modified after it (+ slack) was written later */
  turnEndedAt?: number;
}

/** `lstat`-like: a symbolic link must report `isFile() === false` (or `isSymbolicLink()`) */
export type StatLike = (p: string) => Promise<{ isFile(): boolean; isSymbolicLink?(): boolean; mtimeMs: number }>;

export interface VerifyOptions {
  stat?: StatLike;
  homeDir?: string;
  timeoutMs?: number;
  /** 'win32' resolves with Windows path rules (default: this machine's) */
  platform?: NodeJS.Platform;
}

/**
 * A path that is not (certainly) on this machine: UNC `\\host\share`, `//host/share`, Windows
 * device paths (`\\?\…`, `\\.\…`) and macOS autofs `/net/host/…`. Checked on the raw string
 * on every platform (a Windows path in a reply is rejected on macOS too).
 */
export function isRemotePath(p: string): boolean {
  const t = p.trim();
  if (/^[\\/]{2}/.test(t)) return true;
  if (/^\/net(\/|$)/i.test(t)) return true;
  if (/^file:/i.test(t)) return true;
  return false;
}

/** Absolute path of a candidate, or undefined when it cannot be resolved without guessing. */
export function resolveCandidate(p: string, cwd: string, homeDir: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const path = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  let t = p.trim();
  if (!t || t.includes('\0') || isRemotePath(t)) return undefined;
  if (t === '~' || t.startsWith('~/') || t.startsWith('~\\')) {
    if (!homeDir) return undefined;
    t = path.join(homeDir, t.slice(1));
  }
  let abs: string;
  if (path.isAbsolute(t)) abs = path.normalize(t);
  else if (!cwd || !path.isAbsolute(cwd) || isRemotePath(cwd)) return undefined;
  else abs = path.resolve(cwd, t);
  if (isRemotePath(abs)) return undefined;
  // win32: a rooted path without a drive ("\\x") is relative to the current drive: guessing
  if (platform === 'win32' && !/^[A-Za-z]:\\/.test(abs)) return undefined;
  return abs;
}

/* ---------------------------------------------------------------- stat limiter */

let inFlight = 0;
const waiting: (() => void)[] = [];

/** Run `fn` when fewer than `MAX_CONCURRENT_STATS` checks are in flight; `skip()` true = drop it. */
export function limitedStat<T>(fn: () => Promise<T>, skip: () => boolean): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve) => {
    const run = (): void => {
      if (skip()) {
        resolve(undefined);
        next();
        return;
      }
      inFlight++;
      fn().then(
        (v) => resolve(v),
        () => resolve(undefined)
      ).finally(() => {
        inFlight--;
        next();
      });
    };
    if (inFlight < MAX_CONCURRENT_STATS) run();
    else waiting.push(run);
  });
}

function next(): void {
  while (inFlight < MAX_CONCURRENT_STATS && waiting.length) waiting.shift()!();
}

/** (tests) checks in flight and queued */
export function statQueueSize(): { inFlight: number; waiting: number } {
  return { inFlight, waiting: waiting.length };
}

/* ---------------------------------------------------------------- blocked folders */

/** folders with a stat still hanging after its request timed out (count of such stats) */
const blocked = new Map<string, number>();

/**
 * The folder a hanging stat is attributed to: below home, the first folder (`~/Documents`,
 * `~/Desktop`, …; `~/Library/Mobile Documents` for iCloud Drive); `/Volumes/<name>` for a mounted
 * volume; otherwise the first folder below the root.
 */
export function blockingRootOf(abs: string, homeDir: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  const sep = path.sep;
  const home = homeDir ? path.normalize(homeDir).replace(/[\\/]+$/, '') : '';
  const fold = (p: string): string => (platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p);
  if (home && fold(abs).startsWith(fold(home + sep))) {
    const rest = abs.slice(home.length + 1).split(/[\\/]/).filter(Boolean);
    const take = rest[0] === 'Library' && rest[1] === 'Mobile Documents' ? 2 : 1;
    if (rest.length > take) return path.join(home, ...rest.slice(0, take));
    return home;
  }
  const root = path.parse(abs).root;
  const parts = abs.slice(root.length).split(/[\\/]/).filter(Boolean);
  const take = platform !== 'win32' && parts[0] === 'Volumes' ? 2 : 1;
  return parts.length > take ? path.join(root, ...parts.slice(0, take)) : root;
}

/** (tests) folders currently considered blocked */
export function blockedRoots(): string[] {
  return [...blocked.keys()];
}

function sameKey(p: string, platform: NodeJS.Platform): string {
  return platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p;
}

/** Sort verified items: desk priority (sheet > doc > slides > image > code), then newest first. */
export function sortItems(items: (DeliveryItem & { mtimeMs: number })[]): DeliveryItem[] {
  return items
    .sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind) || b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
    .slice(0, MAX_ITEMS)
    .map(({ path, name, kind }) => ({ path, name, kind }));
}

/** A verification: the files written during the turn, and the candidates that could not be checked. */
export interface VerifyResult {
  items: DeliveryItem[];
  /**
   * absolute paths whose check was refused (EPERM / EACCES), did not finish in time, or was not
   * attempted because their folder is blocked: unknown, not missing
   */
  unchecked: string[];
}

/** a file system error that says "not allowed to look", not "not there" */
function isDenied(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'EPERM' || code === 'EACCES';
}

/**
 * Stat every candidate (in parallel) and keep the regular files written during the turn. Never
 * rejects: errors and timeouts only mean fewer items.
 */
export async function verifyCandidates(req: VerifyRequest, opts: VerifyOptions = {}): Promise<DeliveryItem[]> {
  return (await verifyCandidatesDetailed(req, opts)).items;
}

/** `verifyCandidates`, also telling which candidates could not be checked (see the file comment). */
export async function verifyCandidatesDetailed(req: VerifyRequest, opts: VerifyOptions = {}): Promise<VerifyResult> {
  const platform = opts.platform ?? process.platform;
  const stat: StatLike = opts.stat ?? ((p) => fsLstat(p));
  const homeDir = opts.homeDir ?? safeHome();
  const since = req.turnStartedAt - MTIME_SLACK_MS;
  const until = req.turnEndedAt !== undefined && Number.isFinite(req.turnEndedAt) ? req.turnEndedAt + MTIME_SLACK_MS : Infinity;
  const path = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  const timeoutMs = opts.timeoutMs ?? VERIFY_TIMEOUT_MS;

  const targets = new Map<string, string>();
  for (const c of req.candidates.slice(0, MAX_CANDIDATES)) {
    const abs = resolveCandidate(c.path, req.cwd, homeDir, platform);
    if (!abs) continue;
    const key = sameKey(abs, platform);
    if (!targets.has(key)) targets.set(key, abs);
  }
  if (targets.size === 0) return { items: [], unchecked: [] };

  const verified: (DeliveryItem & { mtimeMs: number })[] = [];
  /** answered: verified, or certainly not a deliverable of this turn */
  const answered = new Set<string>();
  const denied = new Set<string>();
  let expired = false;
  const checks = [...targets.values()].map(async (abs) => {
    const root = blockingRootOf(abs, homeDir, platform);
    if (blocked.has(root)) return; // a stat there still hangs: unchecked
    const res = await limitedStat(
      () => {
        const p = stat(abs).then(
          (st) => ({ st }),
          (err: unknown) => ({ err })
        );
        // a stat slower than the request's timeout blocks its folder until it answers
        const slow = setTimeout(() => {
          blocked.set(root, (blocked.get(root) ?? 0) + 1);
          void p.then(() => {
            const n = (blocked.get(root) ?? 1) - 1;
            if (n > 0) blocked.set(root, n);
            else blocked.delete(root);
          });
        }, timeoutMs);
        (slow as { unref?: () => void }).unref?.();
        void p.then(() => clearTimeout(slow));
        return p;
      },
      () => expired || blocked.has(root)
    );
    if (!res || expired) return; // not attempted / too late: unchecked
    if ('err' in res) {
      if (isDenied(res.err)) denied.add(abs);
      else answered.add(abs); // ENOENT, ENOTDIR, …: not there
      return;
    }
    const st = res.st;
    answered.add(abs);
    if (st.isSymbolicLink?.() || !st.isFile()) return;
    if (Number.isFinite(st.mtimeMs) && st.mtimeMs >= since && st.mtimeMs <= until) {
      verified.push({ path: abs, name: path.basename(abs), kind: deliveryKindOf(abs), mtimeMs: st.mtimeMs });
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    (timer as { unref?: () => void }).unref?.();
  });
  await Promise.race([Promise.all(checks).then(() => undefined), timeout]);
  expired = true;
  if (timer) clearTimeout(timer);
  // snapshot: checks finishing after the timeout no longer change the result
  const unchecked = [...targets.values()].filter((abs) => denied.has(abs) || !answered.has(abs));
  return { items: sortItems([...verified]), unchecked };
}

function safeHome(): string {
  try {
    return homedir();
  } catch {
    return '';
  }
}
