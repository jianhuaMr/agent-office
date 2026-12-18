import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addOfficeSession, openOfficeSessionLog, parseOfficeSessions, type OfficeSessionRecord } from '../../../src/main/linkage/officeSessions';
import { tempDir } from '../core/helpers';

const rec = (n: number): OfficeSessionRecord => ({ sessionId: `00000000-0000-4000-8000-00000000000${n}`, cwd: `/work/p${n}`, dispatchedAt: 1_000 + n });

describe('office session log (v0.2.1)', () => {
  it('adds a session once and keeps the newest past the cap', () => {
    const a = addOfficeSession([], rec(1));
    expect(addOfficeSession(a, { ...rec(1), dispatchedAt: 9 })).toEqual([rec(1)]);
    const full = addOfficeSession(addOfficeSession(a, rec(2), 2), rec(3), 2);
    expect(full.map((r) => r.sessionId)).toEqual([rec(2).sessionId, rec(3).sessionId]);
  });

  it('reads only valid records from whatever is on disk', () => {
    expect(parseOfficeSessions(null)).toEqual([]);
    expect(parseOfficeSessions({ sessions: 'x' })).toEqual([]);
    expect(parseOfficeSessions({ sessions: [rec(1), { sessionId: '', cwd: '/', dispatchedAt: 1 }, { sessionId: 'a' }, 7] })).toEqual([rec(1)]);
  });

  it('persists records in order, also across reopening, and survives a broken file', async () => {
    const dir = tempDir('ao-officesessions-');
    const filePath = join(dir, 'office-sessions.json');
    const log1 = openOfficeSessionLog({ filePath });
    await Promise.all([log1.record(rec(1)), log1.record(rec(2)), log1.record(rec(1))]);
    expect(await log1.list()).toEqual([rec(1), rec(2)]);
    const onDisk = JSON.parse(readFileSync(filePath, 'utf8')) as { version: number; sessions: OfficeSessionRecord[] };
    expect(onDisk.version).toBe(1);
    expect(Object.keys(onDisk.sessions[0]!).sort()).toEqual(['cwd', 'dispatchedAt', 'sessionId']);

    const log2 = openOfficeSessionLog({ filePath });
    await log2.record(rec(3));
    expect((await log2.list()).map((r) => r.sessionId)).toEqual([rec(1), rec(2), rec(3)].map((r) => r.sessionId));

    writeFileSync(filePath, '{ not json');
    await log2.record(rec(4));
    expect(await log2.list()).toEqual([rec(4)]);
  });

  it('keeps nothing without a file path', async () => {
    const log = openOfficeSessionLog({ filePath: '' });
    await log.record(rec(1));
    expect(await log.list()).toEqual([]);
  });
});
