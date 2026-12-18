/**
 * (v0.3.0) Self-check: what the watched config dirs hold, counted on demand (no polling).
 *
 *   <configDir>/projects/<dir>/<sessionId>.jsonl                        main session
 *   <configDir>/projects/<dir>/<sessionId>/subagents/agent-<id>.jsonl   sub-agent
 *
 * For each dir: whether it exists and can be read, how many transcript files were modified in
 * the last 24 h / 7 days. For the files of the last 7 days (newest first, at most `maxHeads`)
 * the first `headBytes` are read for the `entrypoint` field only; nothing else of a file is kept.
 * Bounded by `maxFiles` (files stat'ed per call); hitting a bound sets `truncated` (the counts
 * are then a lower bound). Dirs are reported by kind and position, never by path.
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
  /** files stat'ed per call (default 5000) */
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

async function canRead(p: string): Promise<boolean> {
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

export async function scanTranscripts(dirs: readonly ScanDirInput[], opts: ScanOptions): Promise<ScanResult> {
  const { now } = opts;
  const maxFiles = opts.maxFiles ?? 5000;
  const maxHeads = opts.maxHeads ?? 800;
  const headBytes = opts.headBytes ?? 64 * 1024;
  const day = now - DAY_MS;
  const week = now - 7 * DAY_MS;
  let budget = maxFiles;
  let truncated = false;

  const outDirs: SelfCheckDir[] = [];
  const recent: Candidate[] = [];
  const indexOf: Record<SelfCheckDirKind, number> = { home: 0, env: 0, extra: 0 };

  for (const d of dirs) {
    const index = (indexOf[d.origin] += 1);
    const exists = await isDir(d.path);
    const readable = exists && (await canRead(d.path));
    const entry: SelfCheckDir = { kind: d.origin, index, exists, readable, files24h: 0, files7d: 0 };
    outDirs.push(entry);
    if (!readable) continue;
    const projects = join(d.path, 'projects');
    const candidates: { path: string; kind: 'main' | 'subagent' }[] = [];
    walk: for (const p of await names(projects)) {
      if (!p.dir) continue;
      const pdir = join(projects, p.name);
      for (const f of await names(pdir)) {
        if (candidates.length >= budget) {
          truncated = true;
          break walk;
        }
        if (f.file && f.name.endsWith('.jsonl')) candidates.push({ path: join(pdir, f.name), kind: 'main' });
        else if (f.dir) {
          for (const s of await names(join(pdir, f.name, 'subagents'))) {
            if (s.file && s.name.startsWith('agent-') && s.name.endsWith('.jsonl')) {
              candidates.push({ path: join(pdir, f.name, 'subagents', s.name), kind: 'subagent' });
            }
          }
        }
      }
    }
    for (const c of candidates) {
      if (budget <= 0) {
        truncated = true;
        break;
      }
      budget -= 1;
      let mtimeMs: number;
      try {
        mtimeMs = (await stat(c.path)).mtimeMs;
      } catch {
        continue;
      }
      if (mtimeMs >= week) {
        entry.files7d += 1;
        if (mtimeMs >= day) entry.files24h += 1;
        recent.push({ ...c, mtimeMs });
      }
    }
  }

  recent.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (recent.length > maxHeads) truncated = true;
  const last24h: SelfCheckEntrance[] = [];
  const last7d: SelfCheckEntrance[] = [];
  for (const c of recent.slice(0, maxHeads)) {
    const ep = await readEntrypoint(c.path, headBytes);
    addEntrance(last7d, ep, c.kind);
    if (c.mtimeMs >= day) addEntrance(last24h, ep, c.kind);
  }
  return { dirs: outDirs, sessions: { last24h: sortEntrances(last24h), last7d: sortEntrances(last7d), truncated } };
}
