/**
 * (v0.2.1) A record of the Claude Code sessions dispatched from the office
 * (`<userData>/office-sessions.json`).
 *
 * Dispatch is removed in the next major version. Office sessions live in the user's normal
 * Claude Code history, but nothing there says which ones the office started; this file keeps
 * that list so the next version can show them and tell the user how to resume or wrap them up.
 *
 * Only what is needed to find and resume a session is kept: its id, its working directory and
 * when it was dispatched. No prompt or other content. The file never leaves the machine.
 *
 * Writes are serialized and atomic (tmp file + rename). A missing or unreadable file starts a
 * new list; a failure is logged and never blocks dispatching. `filePath: ''` keeps nothing.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const OFFICE_SESSIONS_FILE = 'office-sessions.json';
/** the oldest entries are dropped past this many */
export const OFFICE_SESSIONS_MAX = 1000;

export interface OfficeSessionRecord {
  sessionId: string;
  cwd: string;
  /** epoch ms of the dispatch */
  dispatchedAt: number;
}

interface FileShape {
  version: 1;
  sessions: OfficeSessionRecord[];
}

function isRecord(v: unknown): v is OfficeSessionRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return typeof r.sessionId === 'string' && r.sessionId.length > 0 && typeof r.cwd === 'string' && typeof r.dispatchedAt === 'number' && Number.isFinite(r.dispatchedAt);
}

/** the valid records of a parsed file (anything else: none) */
export function parseOfficeSessions(raw: unknown): OfficeSessionRecord[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { sessions?: unknown }).sessions;
  return Array.isArray(list) ? list.filter(isRecord) : [];
}

/** the list with `rec` added (a session already listed keeps its first record), capped */
export function addOfficeSession(list: readonly OfficeSessionRecord[], rec: OfficeSessionRecord, max = OFFICE_SESSIONS_MAX): OfficeSessionRecord[] {
  if (list.some((r) => r.sessionId === rec.sessionId)) return [...list];
  const next = [...list, rec];
  return next.length > max ? next.slice(next.length - max) : next;
}

export interface OfficeSessionLog {
  record(rec: OfficeSessionRecord): Promise<void>;
  list(): Promise<OfficeSessionRecord[]>;
}

export function openOfficeSessionLog(opts: { filePath: string; log?: (line: string) => void }): OfficeSessionLog {
  const { filePath } = opts;
  const log = opts.log ?? (() => {});
  let chain: Promise<unknown> = Promise.resolve();

  async function read(): Promise<OfficeSessionRecord[]> {
    if (!filePath) return [];
    try {
      return parseOfficeSessions(JSON.parse(await readFile(filePath, 'utf8')));
    } catch {
      return [];
    }
  }

  async function write(sessions: OfficeSessionRecord[]): Promise<void> {
    const body: FileShape = { version: 1, sessions };
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
    await rename(tmp, filePath);
  }

  return {
    record(rec) {
      const run = chain.then(async () => {
        if (!filePath) return;
        try {
          await write(addOfficeSession(await read(), rec));
        } catch (err) {
          log(`office-sessions: could not record ${rec.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      });
      chain = run;
      return run;
    },
    list() {
      const run = chain.then(read);
      chain = run;
      return run;
    }
  };
}
