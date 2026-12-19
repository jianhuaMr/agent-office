/**
 * (v0.3.0) Self-check: what the watched config dirs hold, counted on demand (no polling).
 *
 *   <configDir>/projects/<dir>/<sessionId>.jsonl                        main session
 *   <configDir>/projects/<dir>/<sessionId>/subagents/agent-<id>.jsonl   sub-agent
 *
 * For each dir: whether it exists and can be read, how many transcript files were modified in
 * the last 24 h / 7 days. For the files of the last 7 days (newest first, at most `maxHeads`)
 * the first `headBytes` are read for the `entrypoint` field only; nothing else of a file is kept.
 *
 * Bounded by `maxFiles` file-system operations per call (every stat AND every directory listing
 * counts). The bound is shared fairly: each readable dir gets an equal share of what is left, so
 * a second or third config dir is never starved by the first; a dir that needs less hands the
 * rest on. Inside a dir, project folders are walked newest-modified first (a new session file
 * touches its project folder), and each file's mtime is checked as it is found, so when the bound
 * cuts the walk short it is the OLD projects that go uncounted. Hitting a bound sets `truncated`
 * (the counts are then a lower bound); `walkCut` / `headsCapped` (`headsCappedIn24h`) say which
 * bound, since only a cut walk (or a head cap inside the last 24 h) can hide today's sessions. Dirs are reported by kind and position, never by path.
 *
 * No Electron imports.
 */
import { constants as fsConstants } from 'node:fs';
import { access, open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DAY_MS, type SelfCheckDir, type SelfCheckDirKind, type SelfCheckEntrance, type SelfCheckSessions } from '@shared/selfCheck';
import { token } from './hookCounters';

export interface ScanDirInput {
  path: string;
  origin: SelfCheckDirKind;
}

export interface ScanOptions {
  now: number;
  /** file-system operations (stats and directory listings) per call (default 5000) */
  maxFiles?: number;
  /** files whose head is read for the entrypoint (default 800) */
  maxHeads?: number;
  /** bytes read from the start of a file (default 64 KiB) */
  headBytes?: number;
}

export interface ScanResult {
  dirs: SelfCheckDir[];
  sessions: SelfCheckSessions;
}

interface Candidate {
  path: string;
  kind: 'main' | 'subagent';
  mtimeMs: number;
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** (v0.3.0) a config dir can be listed: the self-check's and the environment info's test (shared/signal.ts) */
export async function canRead(p: string): Promise<boolean> {
  try {
    await access(p, fsConstants.R_OK);
    await readdir(p);
    return true;
  } catch {
    return false;
  }
}

async function names(p: string): Promise<{ name: string; dir: boolean; file: boolean }[]> {
  try {
    return (await readdir(p, { withFileTypes: true })).map((d) => ({ name: d.name, dir: d.isDirectory(), file: d.isFile() }));
  } catch {
    return [];
  }
}

/** The first `entrypoint` among the complete lines of a file's head, `null` when none. */
export async function readEntrypoint(path: string, headBytes = 64 * 1024): Promise<string | null> {
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fh = await open(path, 'r');
    const buf = Buffer.alloc(headBytes);
    const { bytesRead } = await fh.read(buf, 0, headBytes, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const lines = text.split('\n');
    if (bytesRead === headBytes) lines.pop(); // the last line may be cut
    for (const line of lines) {
      if (!line.includes('"entrypoint"')) continue;
      try {
        const rec = JSON.parse(line) as Record<string, unknown>;
        if (typeof rec.entrypoint === 'string' && rec.entrypoint.trim()) return token(rec.entrypoint.trim());
      } catch {
        /* not a complete record */
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

function addEntrance(list: SelfCheckEntrance[], entrypoint: string | null, kind: 'main' | 'subagent'): void {
  let e = list.find((x) => x.entrypoint === entrypoint);
  if (!e) {
    e = { entrypoint, main: 0, subagent: 0 };
    list.push(e);
  }
  e[kind] += 1;
}

function sortEntrances(list: SelfCheckEntrance[]): SelfCheckEntrance[] {
  return list.sort((a, b) => b.main + b.subagent - (a.main + a.subagent) || String(a.entrypoint).localeCompare(String(b.entrypoint)));
}

/** A per-dir allowance of file-system operations. */
class Allowance {
  used = 0;
  cut = false;
  constructor(readonly max: number) {}
  /** take one operation; false (and `cut`) once the allowance is spent */
  take(): boolean {
    if (this.used >= this.max) {
      this.cut = true;
      return false;
    }
    this.used += 1;
    return true;
  }
}

async function mtimeOf(p: string): Promise<number | undefined> {
  try {
    return (await stat(p)).mtimeMs;
  } catch {
    return undefined;
  }
}

/** Walks one config dir's projects within `allow`, newest project folders first. */
async function scanDir(
  root: string,
  allow: Allowance,
  week: number,
  found: (c: Candidate) => void
): Promise<void> {
  const projects = join(root, 'projects');
  if (!allow.take()) return;
  // stat project folders for their age with at most half the allowance; folders beyond that
  // (very many projects) keep an unknown age and are walked after the dated ones
  const dirs: { path: string; mtimeMs: number }[] = [];
  for (const p of await names(projects)) {
    if (!p.dir) continue;
    const path = join(projects, p.name);
    const dated = allow.used < allow.max / 2 && allow.take();
    dirs.push({ path, mtimeMs: dated ? ((await mtimeOf(path)) ?? 0) : -1 });
  }
  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const consider = async (path: string, kind: 'main' | 'subagent'): Promise<boolean> => {
    if (!allow.take()) return false;
    const mtimeMs = await mtimeOf(path);
    if (mtimeMs !== undefined && mtimeMs >= week) found({ path, kind, mtimeMs });
    return true;
  };
  for (const d of dirs) {
    if (!allow.take()) return;
    for (const f of await names(d.path)) {
      if (f.file && f.name.endsWith('.jsonl')) {
        if (!(await consider(join(d.path, f.name), 'main'))) return;
      } else if (f.dir) {
        if (!allow.take()) return;
        const sub = join(d.path, f.name, 'subagents');
        for (const s of await names(sub)) {
          if (!s.file || !s.name.startsWith('agent-') || !s.name.endsWith('.jsonl')) continue;
          if (!(await consider(join(sub, s.name), 'subagent'))) return;
        }
      }
    }
  }
}

export async function scanTranscripts(dirs: readonly ScanDirInput[], opts: ScanOptions): Promise<ScanResult> {
  const { now } = opts;
  const maxFiles = opts.maxFiles ?? 5000;
  const maxHeads = opts.maxHeads ?? 800;
  const headBytes = opts.headBytes ?? 64 * 1024;
  const day = now - DAY_MS;
  const week = now - 7 * DAY_MS;
  let walkCut = false;

  const outDirs: SelfCheckDir[] = [];
  const recent: Candidate[] = [];
  const indexOf: Record<SelfCheckDirKind, number> = { home: 0, env: 0, extra: 0 };

  const readable: { path: string; entry: SelfCheckDir }[] = [];
  for (const d of dirs) {
    const index = (indexOf[d.origin] += 1);
    const exists = await isDir(d.path);
    const ok = exists && (await canRead(d.path));
    const entry: SelfCheckDir = { kind: d.origin, index, exists, readable: ok, files24h: 0, files7d: 0 };
    outDirs.push(entry);
    if (ok) readable.push({ path: d.path, entry });
  }

  let left = maxFiles;
  for (let i = 0; i < readable.length; i++) {
    const { path, entry } = readable[i]!;
    // an equal share of what is left; what a dir does not use goes to the dirs after it
    const allow = new Allowance(Math.floor(left / (readable.length - i)));
    await scanDir(path, allow, week, (c) => {
      entry.files7d += 1;
      if (c.mtimeMs >= day) entry.files24h += 1;
      recent.push(c);
    });
    left -= allow.used;
    if (allow.cut) walkCut = true;
  }

  recent.sort((a, b) => b.mtimeMs - a.mtimeMs);
  // newest first: the cap drops files of the last 24 h only when more than maxHeads are that new
  const headsCapped = recent.length > maxHeads;
  const headsCappedIn24h = headsCapped && recent[maxHeads]!.mtimeMs >= day;
  const truncated = walkCut || headsCapped;
  const last24h: SelfCheckEntrance[] = [];
  const last7d: SelfCheckEntrance[] = [];
  for (const c of recent.slice(0, maxHeads)) {
    const ep = await readEntrypoint(c.path, headBytes);
    addEntrance(last7d, ep, c.kind);
    if (c.mtimeMs >= day) addEntrance(last24h, ep, c.kind);
  }
  return {
    dirs: outDirs,
    sessions: { last24h: sortEntrances(last24h), last7d: sortEntrances(last7d), truncated, walkCut, headsCapped, headsCappedIn24h }
  };
}
