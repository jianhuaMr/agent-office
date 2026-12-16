/**
 * (WP10) Verify delivery candidates on disk (docs/OFFICE.md §2.4): a candidate becomes a
 * `DeliveryItem` only when it resolves (relative to the session cwd) to an existing regular file
 * modified no earlier than the turn's start minus 2 s. Everything else — old files the reply
 * mentions, writes that failed, paths that never existed — is dropped silently.
 *
 * Asynchronous (`fs.promises.stat`), bounded: at most `MAX_CANDIDATES` stats per turn, results
 * after `VERIFY_TIMEOUT_MS` are ignored (whatever was verified by then is the delivery).
 */
import { stat as fsStat } from 'node:fs/promises';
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

export interface VerifyRequest {
  candidates: readonly DeliveryCandidate[];
  /** session cwd (relative candidates resolve against it) */
  cwd: string;
  /** epoch ms the unit of work started */
  turnStartedAt: number;
}

export type StatLike = (p: string) => Promise<{ isFile(): boolean; mtimeMs: number }>;

export interface VerifyOptions {
  stat?: StatLike;
  homeDir?: string;
  timeoutMs?: number;
  /** 'win32' resolves with Windows path rules (default: this machine's) */
  platform?: NodeJS.Platform;
}

/** Absolute path of a candidate, or undefined when it cannot be resolved without guessing. */
export function resolveCandidate(p: string, cwd: string, homeDir: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const path = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  let t = p.trim();
  if (!t || t.includes('\0')) return undefined;
  if (t === '~' || t.startsWith('~/') || t.startsWith('~\\')) {
    if (!homeDir) return undefined;
    t = path.join(homeDir, t.slice(1));
  }
  if (path.isAbsolute(t)) return path.normalize(t);
  if (!cwd || !path.isAbsolute(cwd)) return undefined;
  return path.resolve(cwd, t);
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
  const stat: StatLike = opts.stat ?? ((p) => fsStat(p));
  const homeDir = opts.homeDir ?? safeHome();
  const since = req.turnStartedAt - MTIME_SLACK_MS;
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
  const checks = [...targets.values()].map(async (abs) => {
    try {
      const st = await stat(abs);
      if (st.isFile() && Number.isFinite(st.mtimeMs) && st.mtimeMs >= since) {
        verified.push({ path: abs, name: path.basename(abs), kind: deliveryKindOf(abs), mtimeMs: st.mtimeMs });
      }
    } catch {
      /* missing / unreadable: not a delivery */
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, opts.timeoutMs ?? VERIFY_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
  });
  await Promise.race([Promise.all(checks).then(() => undefined), timeout]);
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
