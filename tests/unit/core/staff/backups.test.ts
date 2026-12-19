/**
 * staff.json data safety: rolling backups, recovery from the newest valid backup, damaged files
 * kept aside (bounded), concurrent saves on quit. Pure decisions first, then the store on synthetic
 * temp dirs.
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  backupDue,
  backupFileNames,
  backupShiftPlan,
  badFilesToPrune,
  keepAsBackup,
  pickBackup,
  STAFF_BACKUP_COUNT,
  STAFF_BAD_KEEP
} from '../../../../src/main/core/staff/backups';
import { emptyStaffFile, parseStaffFile, parseStaffFileReport, STAFF_FILE, type StaffFile } from '../../../../src/main/core/staff/file';
import { bindStaff, ensureDepartment } from '../../../../src/main/core/staff/logic';
import { StaffStore, badFileName } from '../../../../src/main/core/staff/store';
import { tempDir } from '../helpers';

const T0 = Date.parse('2026-12-17T09:00:00.000Z');
const HOUR = 3_600_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function dir(): string {
  const d = tempDir('ao-staff-bak-');
  dirs.push(d);
  return d;
}
const quiet = { log: () => {} };

/** a synthetic directory with one named person; `mark` tells the versions apart */
function fileWith(mark: number, name = `Tester ${mark}`): StaffFile {
  const f = emptyStaffFile(mark);
  const dept = ensureDepartment(f, { projectKey: '/work/demo-docs', root: '/work/demo-docs', folderName: 'demo-docs', temporary: false }, mark).dept;
  const s = bindStaff(f, { agentId: `sess-${mark}`, departmentId: dept.id, kind: 'staff', seed: 3 }, new Set(), mark).staff;
  s.customName = name;
  return f;
}
const text = (f: StaffFile): string => JSON.stringify(f) + '\n';
const marks = (d: string): (number | undefined)[] =>
  backupFileNames(join(d, STAFF_FILE), STAFF_BACKUP_COUNT).map((p) => (existsSync(p) ? parseStaffFile(readFileSync(p, 'utf8'))?.recordingSince : undefined));

describe('backups: pure decisions', () => {
  it('names newest first; the shift frees bak-1 and drops the oldest', () => {
    expect(backupFileNames('/u/staff.json', 3)).toEqual(['/u/staff.json.bak-1', '/u/staff.json.bak-2', '/u/staff.json.bak-3']);
    expect(backupShiftPlan('/u/staff.json', 3)).toEqual([
      ['/u/staff.json.bak-2', '/u/staff.json.bak-3'],
      ['/u/staff.json.bak-1', '/u/staff.json.bak-2']
    ]);
    expect(backupShiftPlan('/u/staff.json', 1)).toEqual([]);
    expect(backupFileNames('/u/staff.json', 0)).toEqual([]);
  });

  it('a backup generation is due when there is none, after the interval, or when the clock went back', () => {
    expect(backupDue(undefined, T0, HOUR)).toBe(true);
    expect(backupDue(T0, T0 + HOUR - 1, HOUR)).toBe(false);
    expect(backupDue(T0, T0 + HOUR, HOUR)).toBe(true);
    expect(backupDue(T0, T0 - 1, HOUR)).toBe(true);
    expect(backupDue(T0, T0, 0)).toBe(true);
  });

  it('only a completely valid file of bounded size becomes a backup', () => {
    expect(keepAsBackup({ dropped: 0 }, 10)).toBe(true);
    expect(keepAsBackup({ dropped: 1 }, 10)).toBe(false);
    expect(keepAsBackup(undefined, 10)).toBe(false);
    expect(keepAsBackup({ dropped: 0 }, 11, 10)).toBe(false);
  });

  it('damaged files: the newest few are kept', () => {
    const names = ['staff.json', 'staff.json.bad-20261201T000000Z', 'staff.json.bad-20261215T000000Z', 'staff.json.bak-1', 'staff.json.bad-20261210T000000Z', 'staff.json.bad-20261217T000000Z', 'settings.json.bad-1'];
    expect(badFilesToPrune(names, 'staff.json', 3)).toEqual(['staff.json.bad-20261201T000000Z']);
    expect(badFilesToPrune(names, 'staff.json', 1)).toEqual(['staff.json.bad-20261215T000000Z', 'staff.json.bad-20261210T000000Z', 'staff.json.bad-20261201T000000Z']);
    expect(STAFF_BAD_KEEP).toBeGreaterThan(0);
  });

  it('recovery order: newest first, missing and damaged copies skipped', () => {
    const parse = (c: string) => parseStaffFileReport(c)?.file.recordingSince;
    expect(
      pickBackup(
        [
          { name: 'bak-1', content: undefined },
          { name: 'bak-2', content: '{"version":1,"recordingSi' },
          { name: 'bak-3', content: text(emptyStaffFile(T0)) }
        ],
        parse
      )
    ).toEqual({ name: 'bak-3', parsed: T0 });
    expect(
      pickBackup(
        [
          { name: 'bak-1', content: text(emptyStaffFile(T0 + 1)) },
          { name: 'bak-2', content: text(emptyStaffFile(T0)) }
        ],
        parse
      )?.name
    ).toBe('bak-1');
    expect(pickBackup([{ name: 'bak-1', content: '' }], parse)).toBeUndefined();
  });
});

describe('StaffStore: rolling backups', () => {
  it('before each replace the previous good file becomes bak-1; at most N copies are kept', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const s = await StaffStore.open({ filePath, now: () => T0, backupIntervalMs: 0, ...quiet });
    for (let i = 1; i <= 5; i++) {
      s.data.recordingSince = T0 + i;
      s.changed();
      await s.flush();
    }
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.recordingSince).toBe(T0 + 5);
    expect(marks(d)).toEqual([T0 + 4, T0 + 3, T0 + 2]);
    expect(readdirSync(d).sort()).toEqual([STAFF_FILE, `${STAFF_FILE}.bak-1`, `${STAFF_FILE}.bak-2`, `${STAFF_FILE}.bak-3`]);
  });

  it('a new backup generation at most once per interval (the newest backup time survives a restart)', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, text(fileWith(T0)));
    let now = Date.now();
    const s = await StaffStore.open({ filePath, now: () => now, backupIntervalMs: HOUR, ...quiet });
    s.data.recordingSince = T0 + 1;
    s.changed();
    await s.flush(); // first save: bak-1 = the file as found
    s.data.recordingSince = T0 + 2;
    s.changed();
    await s.flush(); // within the hour: no new generation
    expect(marks(d)).toEqual([T0, undefined, undefined]);
    await s.dispose();

    // a restart within the hour does not start a new generation either (bak-1's time counts)
    now += HOUR / 2;
    const s2 = await StaffStore.open({ filePath, now: () => now, backupIntervalMs: HOUR, ...quiet });
    s2.data.recordingSince = T0 + 3;
    s2.changed();
    await s2.flush();
    expect(marks(d)).toEqual([T0, undefined, undefined]);
    now += HOUR;
    s2.data.recordingSince = T0 + 4;
    s2.changed();
    await s2.flush();
    expect(marks(d)).toEqual([T0 + 3, T0, undefined]);
    await s2.dispose();
  });

  it('a damaged or partly damaged file on disk is never rotated into the backups', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const s = await StaffStore.open({ filePath, now: () => T0, backupIntervalMs: 0, ...quiet });
    s.data.recordingSince = T0 + 1;
    s.changed();
    await s.flush();
    s.data.recordingSince = T0 + 2;
    s.changed();
    await s.flush();
    expect(marks(d)).toEqual([T0 + 1, undefined, undefined]);
    // something else damages staff.json between two saves
    writeFileSync(filePath, '{ "version": 1, "recordingSince": ');
    s.data.recordingSince = T0 + 3;
    s.changed();
    await s.flush();
    expect(marks(d)).toEqual([T0 + 1, undefined, undefined]);
    // partly damaged (one record left out on reading): not a backup either
    const partial = JSON.parse(text(fileWith(T0 + 9))) as { staff: unknown[] };
    partial.staff.push({ id: 'broken' });
    writeFileSync(filePath, JSON.stringify(partial));
    s.data.recordingSince = T0 + 4;
    s.changed();
    await s.flush();
    expect(marks(d)).toEqual([T0 + 1, undefined, undefined]);
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.recordingSince).toBe(T0 + 4);
  });

  it('a backup that cannot be made does not stop the save (logged once, by code only)', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, text(fileWith(T0)));
    const logs: string[] = [];
    const s = await StaffStore.open({
      filePath,
      now: () => T0,
      backupIntervalMs: HOUR,
      rename: async (from, to) => {
        if (to !== filePath) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}'`), { code: 'EPERM' });
        renameSync(from, to);
      },
      log: (m) => logs.push(m)
    });
    for (let i = 1; i <= 3; i++) {
      s.data.recordingSince = T0 + i;
      s.changed();
      await s.flush();
    }
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.recordingSince).toBe(T0 + 3);
    expect(logs).toEqual(['cannot keep a backup of staff.json (EPERM)']);
    expect(readdirSync(d)).toEqual([STAFF_FILE]);
  });
});

describe('StaffStore: recovery', () => {
  function damagedWithBackups(d: string, main: string, backups: (string | undefined)[]): string {
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, main);
    backups.forEach((c, i) => {
      if (c !== undefined) writeFileSync(`${filePath}.bak-${i + 1}`, c);
    });
    return filePath;
  }

  it('a damaged file is replaced by the newest valid backup; the damaged one is kept aside; one line is logged', async () => {
    const d = dir();
    const damaged = '{ "version": 1, "staff": [ PLACEHOLDER-CONTENT-NOT-FOR-LOGS';
    const filePath = damagedWithBackups(d, damaged, ['{ also damaged', text(fileWith(T0 + 2, 'Restored Name')), text(fileWith(T0 + 1))]);
    const now = T0 + 5_000;
    const logs: string[] = [];
    const s = await StaffStore.open({ filePath, now: () => now, log: (m) => logs.push(m) });
    expect(s.state).toBe('restored');
    expect(s.readOnly).toBe(false);
    expect(s.data.recordingSince).toBe(T0 + 2);
    expect(s.data.staff[0]?.customName).toBe('Restored Name');
    // staff.json itself holds the restored copy at once (a crash right now loses nothing)
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))).toEqual(s.data);
    expect(readFileSync(badFileName(filePath, now), 'utf8')).toBe(damaged);
    // the backups are left as they were
    expect(readFileSync(`${filePath}.bak-1`, 'utf8')).toBe('{ also damaged');
    expect(logs).toEqual([`${STAFF_FILE} was damaged (kept as ${STAFF_FILE}.bad-20261217T090005Z); restored from ${STAFF_FILE}.bak-2`]);
    expect(logs[0]).not.toContain(d);
    expect(logs[0]).not.toContain('PLACEHOLDER');
    // the next start finds a good file
    expect((await StaffStore.open({ filePath, ...quiet })).state).toBe('loaded');
  });

  it('a 0-byte file (power loss) is restored too', async () => {
    const d = dir();
    const filePath = damagedWithBackups(d, '', [text(fileWith(T0 + 1))]);
    const s = await StaffStore.open({ filePath, now: () => T0 + 9, ...quiet });
    expect(s.state).toBe('restored');
    expect(s.data.staff).toHaveLength(1);
  });

  it('only when no backup is valid does a fresh directory start, and the log says so', async () => {
    const d = dir();
    const filePath = damagedWithBackups(d, '{', ['{', undefined, JSON.stringify({ version: 99, recordingSince: T0 })]);
    const now = T0 + 7_000;
    const logs: string[] = [];
    const s = await StaffStore.open({ filePath, now: () => now, log: (m) => logs.push(m) });
    expect(s.state).toBe('reset');
    expect(s.data).toEqual(emptyStaffFile(now));
    expect(existsSync(filePath)).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/no valid backup.*starting a fresh staff directory/);
  });

  it('damaged files kept aside are bounded (newest kept)', async () => {
    const d = dir();
    const filePath = damagedWithBackups(d, '{', [text(fileWith(T0))]);
    for (const stamp of ['20261101T000000Z', '20261102T000000Z', '20261103T000000Z', '20261104T000000Z']) writeFileSync(`${filePath}.bad-${stamp}`, '{');
    await StaffStore.open({ filePath, now: () => T0, ...quiet });
    expect(
      readdirSync(d)
        .filter((n) => n.includes('.bad-'))
        .sort()
    ).toEqual([`${STAFF_FILE}.bad-20261103T000000Z`, `${STAFF_FILE}.bad-20261104T000000Z`, `${STAFF_FILE}.bad-20261217T090000Z`]);
  });

  it('a damaged file that cannot be copied aside is not overwritten: the backup is shown, nothing saved, until recover()', async () => {
    const d = dir();
    const filePath = damagedWithBackups(d, '{ damaged', [text(fileWith(T0 + 1))]);
    let denied = true;
    const s = await StaffStore.open({
      filePath,
      now: () => T0,
      debounceMs: 1,
      copyFile: async (from, to) => {
        if (denied) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        writeFileSync(to, readFileSync(from));
      },
      ...quiet
    });
    expect(s).toMatchObject({ state: 'unavailable', readOnly: true });
    expect(s.data.staff).toHaveLength(1);
    s.changed();
    await s.flush();
    expect(readFileSync(filePath, 'utf8')).toBe('{ damaged');
    denied = false;
    expect(await s.recover()).toBe(true);
    expect(s).toMatchObject({ state: 'restored', readOnly: false });
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.recordingSince).toBe(T0 + 1);
    await s.dispose();
  });

  it('when the restored copy cannot be written yet, it is saved at the next chance; until then the next start restores again', async () => {
    const d = dir();
    const filePath = damagedWithBackups(d, '{ damaged', [text(fileWith(T0 + 1))]);
    let failing = true;
    const rename = async (from: string, to: string): Promise<void> => {
      if (failing && to === filePath) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      renameSync(from, to);
    };
    const s = await StaffStore.open({ filePath, now: () => T0, debounceMs: 60_000, rename, ...quiet });
    expect(s.state).toBe('restored');
    expect(readFileSync(filePath, 'utf8')).toBe('{ damaged');
    expect(readdirSync(d).filter((n) => n.includes('.tmp-'))).toEqual([]);
    // a second start meanwhile (still failing) restores again and leaves the damaged file in place
    const other = await StaffStore.open({ filePath, now: () => T0 + 1000, rename, ...quiet });
    expect(other.state).toBe('restored');
    expect(other.data.staff).toHaveLength(1);
    expect(readFileSync(filePath, 'utf8')).toBe('{ damaged');
    failing = false;
    await s.flush(); // the pending save of the restored data
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.staff).toHaveLength(1);
  });
});

describe('StaffStore: saves racing at quit', () => {
  it('a flush while a write is in flight and the final dispose land in order: the last state wins, every backup is complete', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, text(fileWith(T0)));
    const s = await StaffStore.open({ filePath, now: () => T0, backupIntervalMs: 0, debounceMs: 60_000, ...quiet });
    s.data.recordingSince = T0 + 1;
    s.changed();
    const first = s.flush(); // in flight
    s.data.recordingSince = T0 + 2;
    s.changed();
    const second = s.flush();
    s.data.recordingSince = T0 + 3;
    s.changed();
    const quit = s.dispose(); // quit while both are still running
    s.data.recordingSince = T0 + 4;
    s.changed(); // after dispose: ignored
    await Promise.all([first, second, quit]);
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.recordingSince).toBe(T0 + 3);
    expect(marks(d)).toEqual([T0 + 2, T0 + 1, T0]);
    expect(readdirSync(d).filter((n) => n.includes('.tmp-'))).toEqual([]);
    expect((await StaffStore.open({ filePath, ...quiet })).state).toBe('loaded');
  });
});
