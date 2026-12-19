/**
 * (v0.3.0) The Claude Code sessions an earlier version of the office started
 * (`<userData>/office-sessions.json`, written by 0.2.1 while the office still dispatched).
 *
 * Those sessions live in the user's normal Claude Code history, but nothing there says which
 * ones the office started. Settings lists them, read-only, so the user knows they are ordinary
 * sessions that can be continued in Claude itself. This module only reads: the file is never
 * written, changed or deleted here, and nothing in the office acts on these sessions.
 *
 * The file holds only what is needed to find a session: its id, its working directory and when it
 * was started. No prompt or other content. A missing or unreadable file is an empty list.
 */
import { readFile } from 'node:fs/promises';
import type { PastOfficeSession } from '@shared/ipc';

export const OFFICE_SESSIONS_FILE = 'office-sessions.json';
/** at most this many sessions are listed (0.2.1 kept at most 1000) */
export const OFFICE_SESSIONS_MAX = 1000;
/** a file larger than this is not read (1000 records are about 150 KB) */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Claude Code session ids are UUIDs; anything else is not shown (it would end up in a command line) */
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,200}$/;
const MAX_CWD = 4096;

/** one record as 0.2.1 wrote it */
interface OfficeSessionRecord {
  sessionId: string;
  cwd: string;
  /** epoch ms the session was started from the office */
  dispatchedAt: number;
}

function isRecord(v: unknown): v is OfficeSessionRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.sessionId === 'string' &&
    SESSION_ID_RE.test(r.sessionId) &&
    typeof r.cwd === 'string' &&
    r.cwd.length > 0 &&
    r.cwd.length <= MAX_CWD &&
    typeof r.dispatchedAt === 'number' &&
    Number.isFinite(r.dispatchedAt) &&
    r.dispatchedAt > 0
  );
}

/** The valid sessions of a parsed file, each once (its first record), newest first, capped. */
export function parseOfficeSessions(raw: unknown, max = OFFICE_SESSIONS_MAX): PastOfficeSession[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { sessions?: unknown }).sessions;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: PastOfficeSession[] = [];
  for (const r of list) {
    if (!isRecord(r) || seen.has(r.sessionId)) continue;
    seen.add(r.sessionId);
    out.push({ sessionId: r.sessionId, cwd: r.cwd, startedAt: r.dispatchedAt });
  }
  return out.sort((a, b) => b.startedAt - a.startedAt).slice(0, max);
}

/** Reads the file; never rejects (missing, too large or broken: no sessions). `''`: none. */
export async function readOfficeSessions(filePath: string): Promise<PastOfficeSession[]> {
  if (!filePath) return [];
  try {
    const text = await readFile(filePath, 'utf8');
    if (text.length > MAX_FILE_BYTES) return [];
    return parseOfficeSessions(JSON.parse(text));
  } catch {
    return [];
  }
}
