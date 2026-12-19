/**
 * (WP12) Staff rules (docs/OFFICE.md §1.2–1.3, §3.4): department keys, binding, interns, names,
 * honest stats, areas, edits, migration. Pure functions on synthetic data.
 */
import { describe, expect, it } from 'vitest';
import { findDepartmentKey, isTemporaryDir, normalizeDir, systemTempDirs, type DepartmentKey, type DepartmentKeyEnv } from '../../../../src/main/core/staff/departments';
import { emptyStaffFile, parseStaffFile, type StaffFile, type StoredDepartment } from '../../../../src/main/core/staff/file';
import {
  AREA_IDLE_MS,
  DAY_MS,
  assignArea,
  bindStaff,
  editDepartment,
  editStaff,
  ensureDepartment,
  foldTemporaryDepartments,
  isGeneratedName,
  localDayKey,
  migrate,
  pruneFile,
  recordActivity,
  recordTurn,
  refreshAutoTheme,
  reviseTurn,
  staffName,
  takenNames,
  toDirectory,
  uniqueCustomName
} from '../../../../src/main/core/staff/logic';

const T0 = Date.parse('2026-12-17T09:00:00.000Z');
const HOUR = 3_600_000;

const ENV: DepartmentKeyEnv = { homeDir: '/home/u', tmpDirs: ['/tmp'], platform: 'linux' };

function key(root: string, temporary = false): DepartmentKey {
  return { projectKey: normalizeDir(root, 'linux'), root, folderName: root.split('/').pop()!, temporary };
}

function setup(now = T0): { file: StaffFile; dept: (root: string) => string } {
  const file = emptyStaffFile(now);
  return { file, dept: (root) => ensureDepartment(file, key(root), now).dept.id };
}

describe('department keys', () => {
  const gitAt = (...dirs: string[]) => async (d: string) => dirs.includes(d);

  it('nearest ancestor with .git; sub-folders of one repo are one department', async () => {
    const probe = gitAt('/work/demo-finance');
    const a = await findDepartmentKey('/work/demo-finance', ENV, probe);
    const b = await findDepartmentKey('/work/demo-finance/reports/2026/', ENV, probe);
    expect(a).toEqual({ projectKey: '/work/demo-finance', root: '/work/demo-finance', folderName: 'demo-finance', temporary: false });
    expect(b.projectKey).toBe('/work/demo-finance');
  });

  it('never the home directory itself nor above it; no repo → the cwd', async () => {
    const probe = gitAt('/home/u', '/');
    const k = await findDepartmentKey('/home/u/projects/ledger', ENV, probe);
    expect(k.projectKey).toBe('/home/u/projects/ledger');
    expect(k.temporary).toBe(false);
  });

  it('home, Desktop, Downloads and temp folders are temporary', async () => {
    const none = gitAt();
    expect((await findDepartmentKey('/home/u', ENV, none)).temporary).toBe(true);
    expect((await findDepartmentKey('/home/u/Desktop/q4', ENV, none)).temporary).toBe(true);
    expect((await findDepartmentKey('/home/u/Downloads', ENV, none)).temporary).toBe(true);
    expect((await findDepartmentKey('/tmp/scratch', ENV, none)).temporary).toBe(true);
    expect(isTemporaryDir('/home/u/Desktopper', ENV)).toBe(false);
    expect(isTemporaryDir('/work/tmp', ENV)).toBe(false);
  });

  it('(WP12) every temporary location has the one shared key: no department per folder', async () => {
    const none = gitAt();
    const shared = { projectKey: 'temporary', root: '/home/u', folderName: 'temporary', temporary: true };
    expect(await findDepartmentKey('/home/u', ENV, none)).toEqual(shared);
    expect(await findDepartmentKey('/home/u/Desktop/q4', ENV, none)).toEqual(shared);
    expect(await findDepartmentKey('/home/u/Downloads/report', ENV, gitAt('/home/u/Downloads/report'))).toEqual(shared);
    expect(await findDepartmentKey('/tmp/scratch-1', ENV, none)).toEqual(shared);
    // a temp directory holding the home directory does not make every project temporary
    const boxed: DepartmentKeyEnv = { homeDir: '/tmp/box/u', tmpDirs: ['/tmp'], platform: 'linux' };
    expect(await findDepartmentKey('/tmp/box/u/work/ledger', boxed, none)).toMatchObject({ projectKey: '/tmp/box/u/work/ledger', temporary: false });
    expect((await findDepartmentKey('/tmp/box/u/Downloads/x', boxed, none)).projectKey).toBe('temporary');
  });

  it('win32 keys are case-insensitive with backslashes', async () => {
    const env: DepartmentKeyEnv = { homeDir: 'C:\\Users\\u', tmpDirs: [], platform: 'win32' };
    const k = await findDepartmentKey('D:\\Work\\Ledger\\src', env, async (d) => d === 'D:\\Work\\Ledger');
    expect(k).toMatchObject({ projectKey: 'd:\\work\\ledger', root: 'D:\\Work\\Ledger', folderName: 'Ledger' });
    expect(isTemporaryDir('c:\\users\\U\\Downloads\\x', env)).toBe(true);
  });

  it('a temporary folder is recognised before any .git probe (no file system access there)', async () => {
    const probed: string[] = [];
    const probe = async (d: string): Promise<boolean> => {
      probed.push(d);
      return false;
    };
    const mac: DepartmentKeyEnv = { homeDir: '/Users/u', tmpDirs: ['/private/tmp'], platform: 'darwin' };
    for (const cwd of ['/Users/u', '/Users/u/Desktop/q4/sub', '/Users/u/Downloads/report', '/private/tmp/x']) {
      expect((await findDepartmentKey(cwd, mac, probe)).projectKey).toBe('temporary');
    }
    expect(probed).toEqual([]);
    // an ordinary folder is still walked
    await findDepartmentKey('/Users/u/work/ledger', mac, probe);
    expect(probed).toEqual(['/Users/u/work/ledger', '/Users/u/work']);
  });

  it('macOS temp dirs include the real path of $TMPDIR and /private/var/tmp', async () => {
    const tmp = '/var/folders/ab/xyz/T';
    const real = '/private/var/folders/ab/xyz/T';
    const darwin = systemTempDirs({ platform: 'darwin', tmpdir: () => tmp, realpath: (p) => (p === tmp ? real : p) });
    expect(darwin).toEqual([tmp, '/tmp', '/var/tmp', '/private/tmp', '/private/var/tmp', real]);
    const env: DepartmentKeyEnv = { homeDir: '/Users/u', tmpDirs: darwin, platform: 'darwin' };
    // a session started in $TMPDIR reports the real path as its cwd
    expect(isTemporaryDir(`${real}/scratch`, env)).toBe(true);
    expect(isTemporaryDir(`${tmp}/scratch`, env)).toBe(true);
    expect(isTemporaryDir('/private/var/tmp/x', env)).toBe(true);
    expect(isTemporaryDir('/private/var/db/x', env)).toBe(false);
    // no real path: the configured one stays, nothing throws
    expect(
      systemTempDirs({
        platform: 'darwin',
        tmpdir: () => tmp,
        realpath: () => {
          throw new Error('ENOENT');
        }
      })
    ).toEqual([tmp, '/tmp', '/var/tmp', '/private/tmp', '/private/var/tmp']);
  });

  it('temp dirs on Linux and Windows are unchanged (realpath is not consulted)', () => {
    const realpath = (): string => {
      throw new Error('must not be called');
    };
    expect(systemTempDirs({ platform: 'linux', tmpdir: () => '/tmp', realpath })).toEqual(['/tmp', '/var/tmp', '/private/tmp']);
    expect(systemTempDirs({ platform: 'win32', tmpdir: () => 'C:\\Temp', realpath })).toEqual(['C:\\Temp']);
  });

  it('a probe that cannot answer stops the walk: the cwd, marked uncertain', async () => {
    const probed: string[] = [];
    const probe = async (d: string): Promise<boolean | 'unknown'> => {
      probed.push(d);
      return d === '/work/ledger/src' ? 'unknown' : d === '/work/ledger';
    };
    const k = await findDepartmentKey('/work/ledger/src/app', ENV, probe);
    expect(k).toEqual({ projectKey: '/work/ledger/src/app', root: '/work/ledger/src/app', folderName: 'app', temporary: false, uncertain: true });
    expect(probed).toEqual(['/work/ledger/src/app', '/work/ledger/src']); // nothing above the blocked folder
    // a certain answer carries no flag
    expect(await findDepartmentKey('/work/ledger/src/app', ENV, async (d) => d === '/work/ledger')).not.toHaveProperty('uncertain');
  });

  it('a failing probe means "no repo here"', async () => {
    const k = await findDepartmentKey('/work/x', ENV, async () => {
      throw new Error('EACCES');
    });
    expect(k.projectKey).toBe('/work/x');
  });
});

describe('binding', () => {
  it('the first session is always the same person; a concurrent second one is the next; tomorrow the first again', () => {
    const { file, dept } = setup();
    const d = dept('/work/demo-finance');
    const day1a = bindStaff(file, { agentId: 'sess-a', departmentId: d, kind: 'staff', seed: 11 }, new Set(), T0);
    const day1b = bindStaff(file, { agentId: 'sess-b', departmentId: d, kind: 'staff', seed: 22 }, new Set([day1a.staff.id]), T0);
    expect(day1a).toMatchObject({ hired: true, staff: { slot: 0, seed: 11 } });
    expect(day1b).toMatchObject({ hired: true, staff: { slot: 1, seed: 22 } });
    // next day, a new session while nobody else is in: the slot-0 person, not a new hire
    const day2 = bindStaff(file, { agentId: 'sess-c', departmentId: d, kind: 'staff', seed: 33 }, new Set(), T0 + DAY_MS);
    expect(day2).toEqual({ staff: day1a.staff, hired: false });
    expect(file.staff).toHaveLength(2);
  });

  it('a session keeps its earlier person, unless that person is busy with another session', () => {
    const { file, dept } = setup();
    const d = dept('/work/demo-finance');
    const a = bindStaff(file, { agentId: 'sess-a', departmentId: d, kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const b = bindStaff(file, { agentId: 'sess-b', departmentId: d, kind: 'staff', seed: 2 }, new Set([a.id]), T0).staff;
    // sess-b resumed alone: still b (its persisted binding), even though slot 0 is free
    expect(bindStaff(file, { agentId: 'sess-b', departmentId: d, kind: 'staff', seed: 2 }, new Set(), T0 + HOUR).staff).toBe(b);
    // sess-a resumed while a new session holds a: falls back to the smallest free seat
    expect(bindStaff(file, { agentId: 'sess-a', departmentId: d, kind: 'staff', seed: 1 }, new Set([a.id]), T0 + HOUR).staff).toBe(b);
  });

  it('departments have their own seats', () => {
    const { file, dept } = setup();
    const fin = dept('/work/demo-finance');
    const docs = dept('/work/demo-docs');
    const x = bindStaff(file, { agentId: 'a', departmentId: fin, kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const y = bindStaff(file, { agentId: 'b', departmentId: docs, kind: 'staff', seed: 2 }, new Set([x.id]), T0).staff;
    expect([x.slot, y.slot]).toEqual([0, 0]);
    // a busy seat is not given away (a new session hires), a free one is taken again
    expect(bindStaff(structuredClone(file), { agentId: 'c', departmentId: fin, kind: 'staff', seed: 3 }, new Set([x.id]), T0).hired).toBe(true);
    const again = bindStaff(structuredClone(file), { agentId: 'c', departmentId: fin, kind: 'staff', seed: 3 }, new Set(), T0);
    expect([again.hired, again.staff.id]).toEqual([false, x.id]);
  });

  it('interns: per department and subagent type, the smallest free intern seat', () => {
    const { file, dept } = setup();
    const d = dept('/work/demo-finance');
    const e1 = bindStaff(file, { agentId: 's/x1', departmentId: d, kind: 'intern', internType: 'Explore', seed: 5 }, new Set(), T0).staff;
    const e2 = bindStaff(file, { agentId: 's/x2', departmentId: d, kind: 'intern', internType: 'Explore', seed: 6 }, new Set([e1.id]), T0).staff;
    const g = bindStaff(file, { agentId: 's/x3', departmentId: d, kind: 'intern', seed: 7 }, new Set([e1.id, e2.id]), T0).staff;
    expect([e1.slot, e2.slot, g.slot]).toEqual([0, 1, 0]);
    expect(g.internType).toBe('general-purpose');
    // later: a new Explore subagent alone is the same Explore intern as always
    expect(bindStaff(file, { agentId: 's2/y1', departmentId: d, kind: 'intern', internType: 'Explore', seed: 9 }, new Set(), T0 + DAY_MS).staff).toBe(e1);
    // interns never take a staff seat
    expect(bindStaff(structuredClone(file), { agentId: 's3', departmentId: d, kind: 'staff', seed: 10 }, new Set(), T0).hired).toBe(true);
  });
});

describe('names', () => {
  it('hired with a zh-CN and an en name; the custom name is used in both', () => {
    const { file, dept } = setup();
    const s = bindStaff(file, { agentId: 'sess-a', departmentId: dept('/work/a'), kind: 'staff', seed: 1 }, new Set(), T0).staff;
    expect(isGeneratedName(s.names['zh-CN'])).toBe(true);
    expect(isGeneratedName(s.names.en)).toBe(true);
    expect(/[\u4e00-\u9fff]/.test(s.names['zh-CN'])).toBe(true);
    editStaff(file, s.id, { name: '小午' });
    expect([staffName(s, 'zh-CN'), staffName(s, 'en')]).toEqual(['小午', '小午']);
    editStaff(file, s.id, { name: null });
    expect(staffName(s, 'en')).toBe(s.names.en);
  });

  it('all names stay unique, present or not, beyond the size of the pools', () => {
    const { file, dept } = setup();
    const d = dept('/work/a');
    for (let i = 0; i < 150; i++) bindStaff(file, { agentId: `sess-${i}`, departmentId: d, kind: 'staff', seed: i }, new Set(file.staff.map((s) => s.id)), T0);
    for (const l of ['zh-CN', 'en'] as const) {
      const names = file.staff.map((s) => s.names[l]);
      expect(new Set(names).size).toBe(150);
    }
  });

  it('a name someone else has is refused', () => {
    const { file, dept } = setup();
    const d = dept('/work/a');
    const a = bindStaff(file, { agentId: 'a', departmentId: d, kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const b = bindStaff(file, { agentId: 'b', departmentId: d, kind: 'staff', seed: 2 }, new Set([a.id]), T0).staff;
    expect(() => editStaff(file, b.id, { name: a.names.en })).toThrow('staff:name-taken');
    editStaff(file, a.id, { name: '花花' });
    expect(() => editStaff(file, b.id, { name: '花花' })).toThrow('staff:name-taken');
    expect(takenNames(file, 'en').has('花花')).toBe(true);
    // one's own names are fine
    expect(() => editStaff(file, b.id, { name: b.names['zh-CN'] })).not.toThrow();
  });
});

describe('stats', () => {
  function person() {
    const { file, dept } = setup();
    const s = bindStaff(file, { agentId: 'sess-a', departmentId: dept('/work/demo-finance'), kind: 'staff', seed: 1 }, new Set(), T0).staff;
    return { file, s };
  }

  it('work days are distinct local dates; nothing before recordingSince', () => {
    const { file, s } = person();
    recordActivity(file, s.id, T0 - HOUR); // before the recording started
    recordActivity(file, s.id, T0 + HOUR);
    recordActivity(file, s.id, T0 + 2 * HOUR);
    recordActivity(file, s.id, T0 + DAY_MS);
    expect(s.days).toEqual([localDayKey(T0 + HOUR), localDayKey(T0 + DAY_MS)].filter((v, i, a) => a.indexOf(v) === i));
    expect(s.lastWorkedAt).toBe(T0 + DAY_MS);
  });

  it('a turn counts once per session, also when history is replayed', () => {
    const { file, s } = person();
    const item = { path: '/work/demo-finance/报表.xlsx', name: '报表.xlsx', kind: 'sheet' as const };
    expect(recordTurn(file, s.id, 'sess-a', { endedAt: T0 + 10, kind: 'sheet', summary: 'done', items: [item] })).toBe(true);
    expect(recordTurn(file, s.id, 'sess-a', { endedAt: T0 + 20, kind: 'note' })).toBe(true);
    // replay of both turns after a restart
    expect(recordTurn(file, s.id, 'sess-a', { endedAt: T0 + 10, kind: 'sheet' })).toBe(false);
    expect(recordTurn(file, s.id, 'sess-a', { endedAt: T0 + 20, kind: 'note' })).toBe(false);
    // before the recording started
    expect(recordTurn(file, s.id, 'sess-b', { endedAt: T0 - 1, kind: 'doc' })).toBe(false);
    expect(s.tasksDone).toBe(2);
    expect(s.kindCounts).toEqual({ sheet: 1, note: 1 });
    expect(s.recent.map((r) => r.at)).toEqual([T0 + 20, T0 + 10]);
    expect(s.recent[1]?.items).toEqual([item]);
  });

  it('recent keeps the newest 10; interns count tasks only', () => {
    const { file, s } = person();
    for (let i = 1; i <= 12; i++) recordTurn(file, s.id, 'sess-a', { endedAt: T0 + i, kind: 'doc' });
    expect(s.recent).toHaveLength(10);
    expect(s.recent[0]?.at).toBe(T0 + 12);
    expect(s.tasksDone).toBe(12);
    const intern = bindStaff(file, { agentId: 'sess-a/x', departmentId: s.departmentId, kind: 'intern', internType: 'Explore', seed: 3 }, new Set(), T0).staff;
    recordTurn(file, intern.id, 'sess-a/x', { endedAt: T0 + 5, kind: 'note' });
    expect(intern).toMatchObject({ tasksDone: 1, kindCounts: {}, recent: [] });
  });

  it('the latest turn can be revised when its reply arrives late', () => {
    const { file, s } = person();
    recordTurn(file, s.id, 'sess-a', { endedAt: T0 + 10, kind: 'note' });
    const item = { path: '/work/demo-finance/a.csv', name: 'a.csv', kind: 'sheet' as const };
    expect(reviseTurn(file, s.id, 'sess-a', { endedAt: T0 + 10, kind: 'sheet', items: [item] })).toBe(true);
    expect(s.kindCounts).toEqual({ sheet: 1 });
    expect(s.tasksDone).toBe(1);
    expect(reviseTurn(file, s.id, 'sess-a', { endedAt: T0 + 9, kind: 'doc' })).toBe(false);
  });

  it('the auto theme follows the department’s deliveries unless its name says otherwise', () => {
    const { file, s } = person();
    const d = file.departments[0]!;
    expect(d.theme).toBe('finance'); // folder name "demo-finance"
    const { file: f2, dept } = setup();
    const id = dept('/work/proj-x');
    const p = bindStaff(f2, { agentId: 'z', departmentId: id, kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const d2 = f2.departments[0]!;
    expect(d2.theme).toBe('general');
    editDepartment(f2, id, { name: '财务部' }, T0);
    expect(d2.theme).toBe('finance'); // the user's name has a keyword
    editDepartment(f2, id, { name: '对外' }, T0);
    expect(d2.theme).toBe('general');
    // no keyword: the deliveries decide
    recordTurn(f2, p.id, 'z', { endedAt: T0 + 1, kind: 'doc' });
    expect(refreshAutoTheme(f2, d2)).toBe(true);
    expect(d2.theme).toBe('docs');
    editDepartment(f2, id, { theme: 'design' }, T0);
    recordTurn(f2, p.id, 'z', { endedAt: T0 + 2, kind: 'code' });
    expect(refreshAutoTheme(f2, d2)).toBe(false);
    expect(d2).toMatchObject({ theme: 'design', themeSource: 'user' });
    expect(s).toBeDefined();
  });
});

describe('areas', () => {
  it('first free permanent area on first activity, then the temporary group', () => {
    const { file, dept } = setup();
    const ids = ['/work/a', '/work/b', '/work/c', '/work/d', '/work/e'].map(dept);
    for (const id of ids) assignArea(file, file.departments.find((d) => d.id === id)!, T0);
    expect(file.departments.map((d) => d.area)).toEqual([0, 1, 2, 3, 4]);
  });

  it('temporary folders always work in the temporary group', () => {
    const file = emptyStaffFile(T0);
    const t = ensureDepartment(file, key('/home/u/Downloads', true), T0).dept;
    assignArea(file, t, T0);
    expect(t.area).toBe(4);
    expect(() => editDepartment(file, t.id, { area: 0 }, T0)).toThrow(/temporary/);
  });

  it('(WP12) temporary folders share one department: area 4, localized default name, lowest free seat', () => {
    const file = emptyStaffFile(T0);
    const a = ensureDepartment(file, key('/home/u/Downloads', true), T0);
    const b = ensureDepartment(file, key('/tmp/scratch-2', true), T0);
    expect(b).toEqual({ dept: a.dept, created: false });
    expect(file.departments).toHaveLength(1);
    expect(a.dept).toMatchObject({ id: 'd-temporary', projectKey: 'temporary', area: 4, temporary: true });
    expect(toDirectory(file, 'zh-CN', new Map()).departments[0]?.name).toBe('临时项目组');
    expect(toDirectory(file, 'en', new Map()).departments[0]).toMatchObject({ name: 'Temporary projects', folderName: 'Temporary projects' });
    editDepartment(file, a.dept.id, { name: 'Scratch desk' }, T0);
    expect(toDirectory(file, 'en', new Map()).departments[0]?.name).toBe('Scratch desk');
    // seats: bounded by how many work there at once, not by how many folders were used
    const d = a.dept.id;
    const s1 = bindStaff(file, { agentId: 'x1', departmentId: d, kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const s2 = bindStaff(file, { agentId: 'x2', departmentId: d, kind: 'staff', seed: 2 }, new Set([s1.id]), T0).staff;
    for (let i = 3; i < 10; i++) bindStaff(file, { agentId: `x${i}`, departmentId: d, kind: 'staff', seed: i }, new Set(), T0 + i * DAY_MS);
    expect(file.staff.map((s) => s.id)).toEqual([s1.id, s2.id]);
  });

  it('an area idle for 14 days (not pinned) goes to a new department only when needed', () => {
    const { file, dept } = setup();
    const all = ['/work/a', '/work/b', '/work/c', '/work/d'].map(dept).map((id) => file.departments.find((d) => d.id === id)!);
    for (const d of all) assignArea(file, d, T0);
    all[0]!.lastActiveAt = T0 - AREA_IDLE_MS - 1; // idle, but pinned
    all[0]!.pinned = true;
    all[1]!.lastActiveAt = T0 - AREA_IDLE_MS - 5; // idle the longest, not pinned
    all[2]!.lastActiveAt = T0 - AREA_IDLE_MS + HOUR; // not idle long enough
    const freshId = dept('/work/new');
    const fresh = file.departments.find((d) => d.id === freshId)!;
    assignArea(file, fresh, T0);
    expect(fresh.area).toBe(1);
    expect(all[1]!.area).toBeUndefined();
    // when it comes back, it is placed again (here: no free area, nothing idle → temporary group)
    all[1]!.lastActiveAt = T0;
    assignArea(file, all[1]!, T0);
    expect(all[1]!.area).toBe(4);
  });

  it('(WP12) moving a department without a place to a held area sends the holder to the temporary group, nobody else', () => {
    const { file, dept } = setup();
    const all = ['/work/a', '/work/b', '/work/c', '/work/d', '/work/e'].map(dept).map((id) => file.departments.find((d) => d.id === id)!);
    for (const d of all) assignArea(file, d, T0);
    const [a, b, c, d, e] = all as [StoredDepartment, StoredDepartment, StoredDepartment, StoredDepartment, StoredDepartment];
    expect(all.map((x) => x.area)).toEqual([0, 1, 2, 3, 4]);
    d.lastActiveAt = T0 - AREA_IDLE_MS - 1; // idle for 14 days: assignArea would hand its area away
    editDepartment(file, e.id, { area: 0 }, T0);
    expect([a, b, c, d, e].map((x) => x.area)).toEqual([4, 1, 2, 3, 0]);
    // a department not placed at all behaves the same
    delete b.area;
    editDepartment(file, b.id, { area: 2 }, T0);
    expect([a, b, c, d, e].map((x) => x.area)).toEqual([4, 2, 4, 3, 0]);
  });

  it('moving a department to a held area swaps the two', () => {
    const { file, dept } = setup();
    const [a, b] = ['/work/a', '/work/b'].map(dept).map((id) => file.departments.find((d) => d.id === id)!);
    assignArea(file, a!, T0);
    assignArea(file, b!, T0);
    editDepartment(file, b!.id, { area: 0, pinned: true }, T0);
    expect([a!.area, b!.area, b!.pinned]).toEqual([1, 0, true]);
    editDepartment(file, a!.id, { area: 3 }, T0);
    expect([a!.area, b!.area]).toEqual([3, 0]);
  });
});

describe('edits are validated', () => {
  it('(WP12) names and titles count code points on edit and on load: 40 astral characters survive a reload', () => {
    const { file, dept } = setup();
    const d = dept('/work/a');
    const s = bindStaff(file, { agentId: 'a', departmentId: d, kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const fox = '🦊'.repeat(40); // 40 code points, 80 UTF-16 units
    const rare = '𠀀'.repeat(40); // CJK Extension B
    editStaff(file, s.id, { name: fox, title: rare });
    editDepartment(file, d, { name: rare }, T0);
    expect(() => editStaff(file, s.id, { name: '🦊'.repeat(41) })).toThrow(/too long/);
    const back = parseStaffFile(JSON.stringify(file))!;
    expect(back.staff[0]).toMatchObject({ customName: fox, title: rare });
    expect(back.departments[0]?.customName).toBe(rare);
    expect(back).toEqual(file);
    // a nickname clipped to fit is cut by code points, never through a surrogate pair
    expect(uniqueCustomName(file, '🐼'.repeat(45))).toBe('🐼'.repeat(40));
    expect(uniqueCustomName(file, fox + '🦊')).toBe(`${'🦊'.repeat(38)} 2`);
  });

  it('staff patch: unknown keys, lengths, wardrobe ranges', () => {
    const { file, dept } = setup();
    const s = bindStaff(file, { agentId: 'a', departmentId: dept('/work/a'), kind: 'staff', seed: 1 }, new Set(), T0).staff;
    expect(() => editStaff(file, s.id, { nope: 1 })).toThrow(/INVALID_ARGS/);
    expect(() => editStaff(file, s.id, { name: 'x'.repeat(41) })).toThrow(/too long/);
    expect(() => editStaff(file, s.id, { name: '   ' })).toThrow(/empty/);
    expect(() => editStaff(file, s.id, { appearance: { hair: 99 } })).toThrow(/appearance/);
    expect(() => editStaff(file, s.id, { appearance: { hairStyle: 'mohawk' } })).toThrow(/appearance/);
    expect(() => editStaff(file, 'missing', { name: 'x' })).toThrow(/NOT_FOUND/);
    expect(() => editStaff(file, s.id, 'x')).toThrow(/INVALID_ARGS/);
    editStaff(file, s.id, { title: '对账专员', appearance: { hair: 3, hairStyle: 'bob', beard: false } });
    expect(s).toMatchObject({ title: '对账专员', appearance: { hair: 3, hairStyle: 'bob', beard: false } });
    editStaff(file, s.id, { title: null, appearance: null });
    expect(s.title).toBeUndefined();
    expect(s.appearance).toBeUndefined();
  });

  it('department patch: theme enum, area range, pinned type', () => {
    const { file, dept } = setup();
    const id = dept('/work/a');
    expect(() => editDepartment(file, id, { theme: 'space' }, T0)).toThrow(/theme/);
    expect(() => editDepartment(file, id, { area: 4 }, T0)).toThrow(/area/);
    expect(() => editDepartment(file, id, { area: 1.5 }, T0)).toThrow(/area/);
    expect(() => editDepartment(file, id, { pinned: 'yes' }, T0)).toThrow(/pinned/);
    expect(() => editDepartment(file, id, { color: 1 }, T0)).toThrow(/unknown/);
    editDepartment(file, id, { name: '财务部' }, T0);
    expect(toDirectory(file, 'en', new Map()).departments[0]).toMatchObject({ name: '财务部', folderName: 'a', theme: 'finance' });
    editDepartment(file, id, { name: null }, T0);
    expect(toDirectory(file, 'en', new Map()).departments[0]?.name).toBe('a');
  });
});

describe('directory output', () => {
  it('names and titles follow the locale; traits from the seed; present agent', () => {
    const { file, dept } = setup();
    const s = bindStaff(file, { agentId: 'a', departmentId: dept('/work/demo-finance'), kind: 'staff', seed: 42 }, new Set(), T0).staff;
    const zh = toDirectory(file, 'zh-CN', new Map([[s.id, 'a']]));
    const en = toDirectory(file, 'en', new Map());
    expect(zh.staff[0]).toMatchObject({ name: s.names['zh-CN'], title: '财务助理', titleSource: 'auto', presentAgentId: 'a', workDays: 0, recent: [] });
    expect(en.staff[0]).toMatchObject({ name: s.names.en, title: 'Finance assistant' });
    expect(en.staff[0]?.presentAgentId).toBeUndefined();
    expect(zh.recordingSince).toBe(T0);
  });

  it('(v0.3.0) says where each person is: bound to a session, or in the office without one', () => {
    const { file, dept } = setup();
    bindStaff(file, { agentId: 'a', departmentId: dept('/work/demo-finance'), kind: 'staff', seed: 42 }, new Set(), T0);
    const s = file.staff[0]!;
    expect(toDirectory(file, 'zh-CN', new Map([[s.id, 'a']])).staff[0]?.presence).toBe('bound');
    expect(toDirectory(file, 'zh-CN', new Map()).staff[0]?.presence).toBe('unbound');
  });
});

describe('migration', () => {
  it('present sessions keep their name and look; per department in creation order; nicknames become custom names', () => {
    const { file, dept } = setup();
    const fin = dept('/work/demo-finance');
    const docs = dept('/work/demo-docs');
    const map = migrate(
      file,
      [
        { agentId: 'later', departmentId: fin, createdAt: T0 - 2 * HOUR, displayName: '花花', avatarSeed: 222, nickname: '花花' },
        { agentId: 'first', departmentId: fin, createdAt: T0 - 5 * HOUR, displayName: '小橙', avatarSeed: 111 },
        { agentId: 'typed', departmentId: docs, createdAt: T0 - HOUR, displayName: 'Ledger bot', avatarSeed: 333 }
      ],
      'zh-CN',
      T0
    );
    const first = file.staff.find((s) => s.id === map.get('first'))!;
    const later = file.staff.find((s) => s.id === map.get('later'))!;
    const typed = file.staff.find((s) => s.id === map.get('typed'))!;
    expect(first).toMatchObject({ slot: 0, seed: 111, names: { 'zh-CN': '小橙' } });
    expect(first.customName).toBeUndefined();
    expect(isGeneratedName(first.names.en)).toBe(true);
    expect(later).toMatchObject({ slot: 1, seed: 222, customName: '花花' });
    expect(typed).toMatchObject({ slot: 0, customName: 'Ledger bot' });
    expect(file.bindings.first?.staffId).toBe(first.id);
    expect(file.recordingSince).toBe(T0);
  });
});

describe('migration (WP12): names stay unique', () => {
  it('clashing nicknames: the first keeps it, the next gets a visible suffix', () => {
    const { file, dept } = setup();
    const fin = dept('/work/demo-finance');
    const docs = dept('/work/demo-docs');
    const map = migrate(
      file,
      [
        { agentId: 'r1', departmentId: fin, createdAt: T0 - 4 * HOUR, displayName: 'Reviewer', avatarSeed: 1 },
        { agentId: 'r2', departmentId: docs, createdAt: T0 - 3 * HOUR, displayName: 'Reviewer', avatarSeed: 2 },
        { agentId: 'w1', departmentId: fin, createdAt: T0 - 2 * HOUR, displayName: '小午', avatarSeed: 3 },
        { agentId: 'w2', departmentId: fin, createdAt: T0 - HOUR, displayName: 'x', avatarSeed: 4, nickname: '小午' },
        { agentId: 'r3', departmentId: fin, createdAt: T0 - HOUR / 2, displayName: 'Reviewer', avatarSeed: 5 }
      ],
      'zh-CN',
      T0
    );
    const name = (id: string) => staffName(file.staff.find((s) => s.id === map.get(id))!, 'zh-CN');
    expect(['r1', 'r2', 'r3', 'w1', 'w2'].map(name)).toEqual(['Reviewer', 'Reviewer 2', 'Reviewer 3', '小午', '小午 2']);
    const all = file.staff.flatMap((s) => [s.customName ?? s.names['zh-CN']]);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('migration (WP12): per-folder temporary departments fold into the shared one', () => {
  function legacyTemp(file: StaffFile, root: string, createdAt: number): string {
    const d: StoredDepartment = {
      id: `d-old-${root.split('/').pop()}`,
      folderName: root.split('/').pop()!,
      projectKey: root,
      cwd: root,
      theme: 'general',
      themeSource: 'auto',
      area: 4,
      pinned: false,
      temporary: true,
      createdAt,
      lastActiveAt: createdAt + HOUR
    };
    file.departments.push(d);
    return d.id;
  }

  it('people move with their stats, seats renumbered, names unique, bindings and folders follow', () => {
    const { file, dept } = setup();
    const real = dept('/work/demo-finance');
    const dl = legacyTemp(file, '/home/u/Downloads', T0 - 2 * DAY_MS);
    const tmp = legacyTemp(file, '/tmp/scratch', T0 - DAY_MS);
    const keep = bindStaff(file, { agentId: 'r1', departmentId: real, kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const a = bindStaff(file, { agentId: 'a1', departmentId: dl, kind: 'staff', seed: 2 }, new Set(), T0).staff;
    const a2 = bindStaff(file, { agentId: 'a2', departmentId: dl, kind: 'staff', seed: 3 }, new Set([a.id]), T0).staff;
    const b = bindStaff(file, { agentId: 'b1', departmentId: tmp, kind: 'staff', seed: 4 }, new Set(), T0).staff;
    const bi = bindStaff(file, { agentId: 'b1/x', departmentId: tmp, kind: 'intern', internType: 'Explore', seed: 5 }, new Set(), T0).staff;
    expect(recordTurn(file, b.id, 'b1', { endedAt: T0 + 10, kind: 'sheet', summary: 'placeholder' })).toBe(true);
    file.cwdKeys['/home/u/Downloads/x'] = '/home/u/Downloads';
    file.cwdKeys['/tmp/scratch'] = '/tmp/scratch';
    file.cwdKeys['/work/demo-finance'] = '/work/demo-finance';
    const before = JSON.parse(JSON.stringify(file.staff)) as typeof file.staff;
    const lastActive = Math.max(...file.departments.filter((d) => d.temporary).map((d) => d.lastActiveAt));
    expect(lastActive).toBeLessThan(T0 + DAY_MS);

    expect(foldTemporaryDepartments(file, '/home/u', T0 + DAY_MS)).toBe(true);
    const shared = file.departments.find((d) => d.projectKey === 'temporary')!;
    expect(file.departments.map((d) => d.id)).toEqual([real, 'd-temporary']);
    expect(shared).toMatchObject({ area: 4, temporary: true, createdAt: T0 - 2 * DAY_MS, lastActiveAt: lastActive });
    // same people (ids, names, stats), now in the shared group, each kind of seat 0..n-1
    expect(file.staff.map((s) => s.id)).toEqual(before.map((s) => s.id));
    for (const s of file.staff) {
      const was = before.find((x) => x.id === s.id)!;
      expect({ ...s, departmentId: '', slot: 0 }).toEqual({ ...was, departmentId: '', slot: 0 });
    }
    expect(file.staff.find((s) => s.id === keep.id)).toMatchObject({ departmentId: real, slot: 0 });
    expect([a, a2, b].map((s) => [s.departmentId, s.slot])).toEqual([[shared.id, 0], [shared.id, 1], [shared.id, 2]]);
    expect([bi.departmentId, bi.slot]).toEqual([shared.id, 0]);
    expect(b).toMatchObject({ tasksDone: 1, kindCounts: { sheet: 1 } });
    for (const l of ['zh-CN', 'en'] as const) {
      const names = file.staff.map((s) => staffName(s, l));
      expect(new Set(names).size).toBe(names.length);
    }
    expect(file.cwdKeys).toEqual({ '/home/u/Downloads/x': 'temporary', '/tmp/scratch': 'temporary', '/work/demo-finance': '/work/demo-finance' });
    // bindings still lead to the same people
    expect(bindStaff(file, { agentId: 'b1', departmentId: shared.id, kind: 'staff', seed: 4 }, new Set(), T0 + 2 * DAY_MS).staff).toBe(b);
    expect(bindStaff(file, { agentId: 'a2', departmentId: shared.id, kind: 'staff', seed: 3 }, new Set(), T0 + 2 * DAY_MS).staff).toBe(a2);
    // a new temporary session alone takes seat 0; nobody new is hired
    expect(bindStaff(file, { agentId: 'n1', departmentId: shared.id, kind: 'staff', seed: 9 }, new Set(), T0 + 2 * DAY_MS)).toEqual({ staff: a, hired: false });
    expect(foldTemporaryDepartments(file, '/home/u', T0 + DAY_MS)).toBe(false);
    // the folded file round-trips
    expect(parseStaffFile(JSON.stringify(file))).toEqual(file);
  });

  it('folds into an existing shared group after its own seats', () => {
    const file = emptyStaffFile(T0);
    const shared = ensureDepartment(file, key('/home/u', true), T0).dept;
    const own = bindStaff(file, { agentId: 's1', departmentId: shared.id, kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const old = legacyTemp(file, '/home/u/Desktop/q4', T0);
    const moved = bindStaff(file, { agentId: 'o1', departmentId: old, kind: 'staff', seed: 2 }, new Set(), T0).staff;
    expect(foldTemporaryDepartments(file, '/home/u', T0)).toBe(true);
    expect(file.departments).toEqual([shared]);
    expect([own.slot, moved.slot, moved.departmentId]).toEqual([0, 1, shared.id]);
  });
});

describe('pruning', () => {
  it('forgets old bindings and counted marks', () => {
    const { file, dept } = setup();
    const s = bindStaff(file, { agentId: 'old', departmentId: dept('/work/a'), kind: 'staff', seed: 1 }, new Set(), T0).staff;
    file.counted.old = T0;
    expect(pruneFile(file, T0 + 10 * DAY_MS)).toBe(false);
    expect(pruneFile(file, T0 + 100 * DAY_MS)).toBe(true);
    expect(file.bindings).toEqual({});
    expect(file.counted).toEqual({});
    expect(file.countedFloor).toBe(T0); // the forgotten mark survives as the floor
    expect(file.staff).toEqual([s]); // people are never forgotten
  });

  it('(WP12) counted marks live as long as their binding; a replay or resumed transcript never counts twice', () => {
    const { file, dept } = setup();
    const s = bindStaff(file, { agentId: 'sess-a', departmentId: dept('/work/a'), kind: 'staff', seed: 1 }, new Set(), T0).staff;
    const turns = [1, 2, 3, 4, 5].map((i) => T0 + i * HOUR);
    for (const at of turns) expect(recordTurn(file, s.id, 'sess-a', { endedAt: at, kind: 'note' })).toBe(true);
    // 31 days later the binding still exists: its mark stays, a replay counts nothing
    expect(pruneFile(file, T0 + 31 * DAY_MS)).toBe(false);
    for (const at of turns) expect(recordTurn(file, s.id, 'sess-a', { endedAt: at, kind: 'note' })).toBe(false);
    expect(s.tasksDone).toBe(5);
    // the binding is pruned months later: the mark goes with it, into the floor
    pruneFile(file, T0 + 200 * DAY_MS);
    expect(file.bindings['sess-a']).toBeUndefined();
    expect(file.counted['sess-a']).toBeUndefined();
    expect(parseStaffFile(JSON.stringify(file))?.countedFloor).toBe(turns[4]); // saved
    // the transcript is replayed again (binds fresh): its old turns stay counted once
    const again = bindStaff(file, { agentId: 'sess-a', departmentId: dept('/work/a'), kind: 'staff', seed: 1 }, new Set(), T0 + 200 * DAY_MS).staff;
    for (const at of turns) expect(recordTurn(file, again.id, 'sess-a', { endedAt: at, kind: 'note' })).toBe(false);
    // `claude --resume` months later: the new turn counts, once
    const resumed = T0 + 201 * DAY_MS;
    expect(recordTurn(file, again.id, 'sess-a', { endedAt: resumed, kind: 'note' })).toBe(true);
    expect(recordTurn(file, again.id, 'sess-a', { endedAt: resumed, kind: 'note' })).toBe(false);
    expect(s.tasksDone + (again === s ? 0 : again.tasksDone)).toBe(6);
    // a brand-new session's turns count normally
    expect(recordTurn(file, s.id, 'sess-new', { endedAt: T0 + 202 * DAY_MS, kind: 'note' })).toBe(true);
  });
});
