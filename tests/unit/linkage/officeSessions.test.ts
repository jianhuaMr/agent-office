import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OFFICE_SESSIONS_FILE, parseOfficeSessions, readOfficeSessions } from '../../../src/main/linkage/officeSessions';
import { tempDir } from '../core/helpers';

/** a record as 0.2.1 wrote it (synthetic) */
const rec = (n: number): { sessionId: string; cwd: string; dispatchedAt: number } => ({
  sessionId: `00000000-0000-4000-8000-00000000000${n}`,
  cwd: `/work/p${n}`,
  dispatchedAt: 1_000 + n
});
const past = (n: number): { sessionId: string; cwd: string; startedAt: number } => ({ sessionId: rec(n).sessionId, cwd: rec(n).cwd, startedAt: rec(n).dispatchedAt });

describe('sessions an earlier version started (read-only)', () => {
  it('reads only valid records, each once, newest first, capped', () => {
    expect(parseOfficeSessions(null)).toEqual([]);
    expect(parseOfficeSessions({ sessions: 'x' })).toEqual([]);
    expect(
      parseOfficeSessions({
        sessions: [rec(1), { sessionId: '', cwd: '/', dispatchedAt: 1 }, { sessionId: 'a' }, 7, rec(3), { ...rec(1), dispatchedAt: 9_999 }, rec(2)]
      })
    ).toEqual([past(3), past(2), past(1)]);
    expect(parseOfficeSessions({ sessions: [rec(1), rec(2), rec(3)] }, 2)).toEqual([past(3), past(2)]);
  });

  it('never lists an id that is not a plain session id (it would end up in a command line)', () => {
    const bad = ['x; rm -rf ~', '$(id)', 'a b', 'a'.repeat(201)];
    expect(parseOfficeSessions({ sessions: bad.map((sessionId) => ({ ...rec(1), sessionId })) })).toEqual([]);
    expect(parseOfficeSessions({ sessions: [{ ...rec(1), cwd: '' }, { ...rec(2), dispatchedAt: Number.NaN }] })).toEqual([]);
  });

  it('reads the 0.2.1 file and never writes it; a missing or broken file is no sessions', async () => {
    const dir = tempDir('ao-officesessions-');
    const filePath = join(dir, OFFICE_SESSIONS_FILE);
    expect(await readOfficeSessions(filePath)).toEqual([]);
    expect(await readOfficeSessions('')).toEqual([]);
    const body = `${JSON.stringify({ version: 1, sessions: [rec(1), rec(2)] }, null, 2)}\n`;
    writeFileSync(filePath, body);
    const before = statSync(filePath).mtimeMs;
    expect(await readOfficeSessions(filePath)).toEqual([past(2), past(1)]);
    expect(readFileSync(filePath, 'utf8')).toBe(body);
    expect(statSync(filePath).mtimeMs).toBe(before);
    writeFileSync(filePath, '{ not json');
    expect(await readOfficeSessions(filePath)).toEqual([]);
  });
});
