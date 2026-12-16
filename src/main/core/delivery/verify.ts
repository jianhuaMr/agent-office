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

/**
 * Stat every candidate (in parallel) and keep the regular files written during the turn. Never
 * rejects: errors and timeouts only mean fewer items.
 */
export async function verifyCandidates(req: VerifyRequest, opts: VerifyOptions = {}): Promise<DeliveryItem[]> {
  const platform = opts.platform ?? process.platform;
  const stat: StatLike = opts.stat ?? ((p) => fsLstat(p));
  const homeDir = opts.homeDir ?? safeHome();
  const since = req.turnStartedAt - MTIME_SLACK_MS;
  const until = req.turnEndedAt !== undefined && Number.isFinite(req.turnEndedAt) ? req.turnEndedAt + MTIME_SLACK_MS : Infinity;
  const path = platform === 'win32' ? nodePath.win32 : nodePath.posix;

  const targets = new Map<string, string>();
  for (const c of req.candidates.slice(0, MAX_CANDIDATES)) {
    const abs = resolveCandidate(c.path, req.cwd, homeDir, platform);
    if (!abs) continue;
    const key = sameKey(abs, platform);
    if (!targets.has(key)) targets.set(key, abs);
  }
  if (targets.size === 0) return [];

  const verified: (DeliveryItem & { mtimeMs: number })[] = [];
  let expired = false;
  const checks = [...targets.values()].map(async (abs) => {
    const st = await limitedStat(() => stat(abs), () => expired);
    if (!st || expired) return; // missing / unreadable / too late: not a delivery
    if (st.isSymbolicLink?.() || !st.isFile()) return;
    if (Number.isFinite(st.mtimeMs) && st.mtimeMs >= since && st.mtimeMs <= until) {
      verified.push({ path: abs, name: path.basename(abs), kind: deliveryKindOf(abs), mtimeMs: st.mtimeMs });
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, opts.timeoutMs ?? VERIFY_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
  });
  await Promise.race([Promise.all(checks).then(() => undefined), timeout]);
  expired = true;
  if (timer) clearTimeout(timer);
  // snapshot: checks finishing after the timeout no longer change the result
  return sortItems([...verified]);
}

function safeHome(): string {
  try {
    return homedir();
  } catch {
    return '';
  }
}
