/**
 * (WP12) staff.json persistence: atomic writes, debounce, flush, corrupt files kept aside, a
 * missing file = first run. Synthetic temp dirs only.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyStaffFile, parseStaffFile, parseStaffFileReport, STAFF_FILE } from '../../../../src/main/core/staff/file';
import { bindStaff, ensureDepartment } from '../../../../src/main/core/staff/logic';
import { staleTempFiles } from '../../../../src/main/core/staff/backups';
import { StaffStore, badFileName } from '../../../../src/main/core/staff/store';
import { tempDir } from '../helpers';

const T0 = Date.parse('2026-12-17T09:00:00.000Z');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function dir(): string {
  const d = tempDir('ao-staff-');
  dirs.push(d);
  return d;
}
const quiet = { log: () => {} };

describe('StaffStore', () => {
  it('a missing file is the first run; changes are written atomically after the debounce', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const store = await StaffStore.open({ filePath, now: () => T0, debounceMs: 30, ...quiet });
    expect(store.state).toBe('new');
    expect(store.data.recordingSince).toBe(T0);
    const dept = ensureDepartment(store.data, { projectKey: '/work/demo-finance', root: '/work/demo-finance', folderName: 'demo-finance', temporary: false }, T0).dept;
    bindStaff(store.data, { agentId: 'sess-a', departmentId: dept.id, kind: 'staff', seed: 7 }, new Set(), T0);
    store.changed();
    store.changed();
    expect(existsSync(filePath)).toBe(false); // debounced
    // the debounced write (temp file, fsync, rename) can take longer than the debounce on a slow disk
    await vi.waitFor(() => expect(existsSync(filePath)).toBe(true), { timeout: 5_000, interval: 10 });
    expect(readdirSync(d).filter((f) => f.includes('.tmp-'))).toEqual([]);
    const back = parseStaffFile(readFileSync(filePath, 'utf8'));
    expect(back?.staff).toHaveLength(1);
    expect(back?.bindings['sess-a']?.staffId).toBe(back?.staff[0]?.id);

    const again = await StaffStore.open({ filePath, ...quiet });
    expect(again.state).toBe('loaded');
    expect(again.data).toEqual(store.data);
  });

  it('flush writes at once; dispose flushes and stops writing', async () => {
    const d = dir();
    const filePath = join(d, 'nested', STAFF_FILE);
    const store = await StaffStore.open({ filePath, now: () => T0, debounceMs: 60_000, ...quiet });
    store.changed();
    await store.flush();
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.recordingSince).toBe(T0);
    store.data.recordingSince = T0 + 1;
    store.changed();
    await store.dispose();
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.recordingSince).toBe(T0 + 1);
    store.data.recordingSince = T0 + 2;
    store.changed();
    await store.flush();
    expect(parseStaffFile(readFileSync(filePath, 'utf8'))?.recordingSince).toBe(T0 + 1);
  });

  it('a corrupt file is kept as staff.json.bad-<time> and a fresh directory starts', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, '{ "version": 1, "staff": [ truncated');
    const now = T0 + 5_000;
    const store = await StaffStore.open({ filePath, now: () => now, ...quiet });
    expect(store.state).toBe('reset');
    expect(store.data).toEqual(emptyStaffFile(now));
    expect(existsSync(filePath)).toBe(false);
    expect(readFileSync(badFileName(filePath, now), 'utf8')).toContain('truncated');
    expect(badFileName(filePath, now)).toMatch(/staff\.json\.bad-20261217T090005Z$/);
  });

  it('a file of an unknown version counts as corrupt; an unreadable path does not crash', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, JSON.stringify({ version: 99, recordingSince: T0 }));
    expect((await StaffStore.open({ filePath, ...quiet })).state).toBe('reset');
    const asDir = join(d, 'isadir.json');
    mkdirSync(asDir);
    const s = await StaffStore.open({ filePath: asDir, now: () => T0, retryDelaysMs: [1], ...quiet });
    expect(s.state).toBe('unavailable'); // cannot be read: left alone
    expect(existsSync(asDir)).toBe(true);
  });

  it('(WP12) a read error is retried, not treated as corruption', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const good = emptyStaffFile(T0 - 1000);
    writeFileSync(filePath, JSON.stringify(good));
    let calls = 0;
    const readFile = async (p: string): Promise<string> => {
      if (++calls <= 2) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return readFileSync(p, 'utf8');
    };
    const s = await StaffStore.open({ filePath, readFile, retryDelaysMs: [1, 1, 1], ...quiet });
    expect(s.state).toBe('loaded');
    expect(s.data.recordingSince).toBe(T0 - 1000);
    expect(calls).toBe(3);
    expect(readdirSync(d)).toEqual([STAFF_FILE]); // no .bad- copy
  });

  it('(WP12) a staff.json that cannot be read is never overwritten: in memory, not saved', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const original = JSON.stringify(emptyStaffFile(T0 - 1000));
    writeFileSync(filePath, original);
    const logs: string[] = [];
    const s = await StaffStore.open({
      filePath,
      now: () => T0,
      readFile: async () => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      },
      retryDelaysMs: [1, 1],
      debounceMs: 1,
      log: (m) => logs.push(m)
    });
    expect(s.state).toBe('unavailable');
    expect(s.readOnly).toBe(true);
    s.data.recordingSince = T0;
    s.changed();
    await s.flush();
    await s.dispose();
    expect(readFileSync(filePath, 'utf8')).toBe(original);
    expect(readdirSync(d)).toEqual([STAFF_FILE]);
    expect(logs.join('\n')).toMatch(/EACCES.*not saved until it can be read/);
    // (v0.3.0) the log names the file, never its folder (the log file is kept on disk)
    expect(logs.join('\n')).not.toContain(d);
  });

  it('(v0.3.0) a failed write is logged with the file name and error code, not the full path', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const logs: string[] = [];
    const s = await StaffStore.open({
      filePath,
      now: () => T0,
      rename: async () => {
        throw Object.assign(new Error(`EPERM: operation not permitted, rename '${filePath}.tmp' -> '${filePath}'`), { code: 'EPERM' });
      },
      debounceMs: 1,
      log: (m) => logs.push(m)
    });
    s.data.recordingSince = T0;
    s.changed();
    await s.dispose();
    expect(logs.join('\n')).toContain(`cannot write ${STAFF_FILE} (EPERM)`);
    expect(logs.join('\n')).not.toContain(d);
  });

  it('(WP12) recover(): once the file can be read again, its data is loaded and saved from then on', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, JSON.stringify(emptyStaffFile(T0 - 1000)));
    let locked = true;
    const s = await StaffStore.open({
      filePath,
      now: () => T0,
      readFile: async (p) => {
        if (locked) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        return readFileSync(p, 'utf8');
      },
      retryDelaysMs: [1],
      debounceMs: 1,
      ...quiet
    });
    expect(s).toMatchObject({ state: 'unavailable', readOnly: true });
    expect(await s.recover()).toBe(false); // still locked: nothing changes
    expect(s.readOnly).toBe(true);
    locked = false;
    expect(await s.recover()).toBe(true);
    expect(s).toMatchObject({ state: 'loaded', readOnly: false });
    expect(s.data.recordingSince).toBe(T0 - 1000);
    expect(await s.recover()).toBe(false); // nothing left to recover
    s.data.recordingSince = T0 - 500;
    s.changed();
    await s.dispose();
    expect(JSON.parse(readFileSync(filePath, 'utf8')).recordingSince).toBe(T0 - 500);
  });

  it('(WP12) a corrupt file that cannot be moved aside is not overwritten either', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, '{ not json');
    const s = await StaffStore.open({
      filePath,
      rename: async () => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      },
      debounceMs: 1,
      ...quiet
    });
    expect(s.state).toBe('unavailable');
    s.changed();
    await s.dispose();
    expect(readFileSync(filePath, 'utf8')).toBe('{ not json');
  });

  it('(WP12) a .git probe that hangs gives up after the timeout as "could not be checked", not "no .git"', async () => {
    let stats = 0;
    const s = await StaffStore.open({
      filePath: '',
      statGit: () => {
        stats++;
        return new Promise(() => {});
      },
      gitProbeTimeoutMs: 20,
      ...quiet
    });
    const t = Date.now();
    expect(await s.hasGitEntry('/net-mount/slow')).toBe('unknown');
    expect(Date.now() - t).toBeLessThan(1000);
    // asked again while the first stat still hangs: that stat is reused, no second one is issued
    expect(await s.hasGitEntry('/net-mount/slow')).toBe('unknown');
    expect(stats).toBe(1);
  });

  it('a denied .git probe (EPERM / EACCES) is "could not be checked"; ENOENT / ENOTDIR is "no .git"', async () => {
    const fail = (code: string) => async (): Promise<never> => {
      throw Object.assign(new Error(code), { code });
    };
    for (const [code, want] of [
      ['EPERM', 'unknown'],
      ['EACCES', 'unknown'],
      ['ENOENT', false],
      ['ENOTDIR', false]
    ] as const) {
      const s = await StaffStore.open({ filePath: '', statGit: fail(code), ...quiet });
      expect(await s.hasGitEntry('/Users/u/Documents/ledger'), code).toBe(want);
    }
    // a stat that settled is not reused: the next call looks again
    let n = 0;
    const s = await StaffStore.open({ filePath: '', statGit: async () => (++n === 1 ? Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' })) : {}), ...quiet });
    expect(await s.hasGitEntry('/Users/u/Documents/ledger')).toBe('unknown');
    expect(await s.hasGitEntry('/Users/u/Documents/ledger')).toBe(true);
  });

  it('a crash between writing the temp file and the rename leaves staff.json as it was; the temp file goes at the next start', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const before = JSON.stringify(emptyStaffFile(T0 - 1000));
    writeFileSync(filePath, before);
    // the process "dies" right after the temp file is written: the rename never happens
    let crashed = 0;
    const s = await StaffStore.open({
      filePath,
      rename: async (from, to) => {
        if (to !== filePath) return renameSync(from, to);
        crashed++;
        throw Object.assign(new Error('simulated crash'), { code: 'EIO' });
      },
      ...quiet
    });
    s.data.recordingSince = T0;
    s.changed();
    await s.flush();
    expect(crashed).toBe(1);
    expect(readFileSync(filePath, 'utf8')).toBe(before);
    expect(readFileSync(`${filePath}.bak-1`, 'utf8')).toBe(before); // the backup step ran before the rename
    // a real crash cannot clean up after itself: leave a half-written temp file behind
    const orphan = `${STAFF_FILE}.tmp-4242-deadbeef`;
    writeFileSync(join(d, orphan), '{ "version": 1, "recordingSi');
    writeFileSync(join(d, `${STAFF_FILE}.bak-1.tmp-4242-deadbeef`), '{');
    writeFileSync(join(d, 'settings.json.tmp-4242-deadbeef'), '{'); // not ours
    const again = await StaffStore.open({ filePath, ...quiet });
    expect(again.state).toBe('loaded');
    expect(again.data.recordingSince).toBe(T0 - 1000);
    expect(readdirSync(d).sort()).toEqual(['settings.json.tmp-4242-deadbeef', STAFF_FILE, `${STAFF_FILE}.bak-1`]);
  });

  it('a temp file left by a crashed first write is removed too (staff.json never existed)', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(join(d, `${STAFF_FILE}.tmp-1-00000000`), '');
    const s = await StaffStore.open({ filePath, now: () => T0, ...quiet });
    expect(s.state).toBe('new');
    expect(readdirSync(d)).toEqual([]);
  });

  it('staleTempFiles: only temp files of this file and of its backups', () => {
    expect(
      staleTempFiles(
        ['staff.json', 'staff.json.tmp-1-ab', 'staff.json.bak-1', 'staff.json.bak-2.tmp-9-cd', 'staff.json.bad-20261217T090005Z', 'staff.jsonXtmp-1', 'settings.json.tmp-1-ab', 'acks.json.tmp-2-ef'],
        'staff.json'
      )
    ).toEqual(['staff.json.tmp-1-ab', 'staff.json.bak-2.tmp-9-cd']);
  });

  it('in memory when there is no path', async () => {
    const s = await StaffStore.open({ filePath: '', now: () => T0, ...quiet });
    s.changed();
    await s.flush();
    expect(s.state).toBe('new');
  });

  it('probes .git directories and files', async () => {
    const d = dir();
    mkdirSync(join(d, 'repo', '.git'), { recursive: true });
    mkdirSync(join(d, 'worktree'), { recursive: true });
    writeFileSync(join(d, 'worktree', '.git'), 'gitdir: ../repo/.git/worktrees/x\n');
    const s = await StaffStore.open({ filePath: '', ...quiet });
    expect(await s.hasGitEntry(join(d, 'repo'))).toBe(true);
    expect(await s.hasGitEntry(join(d, 'worktree'))).toBe(true);
    expect(await s.hasGitEntry(d)).toBe(false);
  });
});

describe('parseStaffFile', () => {
  it('drops bad entries, keeps the rest; one department per area', () => {
    const raw = {
      version: 1,
      recordingSince: T0,
      departments: [
        { id: 'd1', projectKey: '/work/a', folderName: 'a', cwd: '/work/a', theme: 'finance', themeSource: 'user', area: 0, pinned: true, temporary: false, createdAt: T0, lastActiveAt: T0 },
        { id: 'd2', projectKey: '/work/b', area: 0, theme: 'nope' },
        { id: '', projectKey: '/x' }
      ],
      staff: [
        { id: 's1', departmentId: 'd1', kind: 'staff', slot: 0, names: { 'zh-CN': '小午', en: 'Mochi' }, seed: 5, hiredAt: T0, days: ['2026-12-17', 'bad', '2026-12-17'], tasksDone: 3, kindCounts: { sheet: 2, bogus: 9 }, recent: [{ at: T0, kind: 'sheet', items: [{ path: '/work/a/x.xlsx' }] }, { at: 'x' }], appearance: { hair: 99, shirt: 2 } },
        { id: 's2', departmentId: 'missing', names: { 'zh-CN': 'a', en: 'b' } },
        { id: 's3', departmentId: 'd1', names: { 'zh-CN': '花花' } }
      ],
      bindings: { 'sess-a': { staffId: 's1', at: T0 }, 'sess-b': { staffId: 'gone', at: T0 } },
      counted: { 'sess-a': T0, bad: 'x' },
      cwdKeys: { '/work/a/sub': '/work/a' }
    };
    const f = parseStaffFile(JSON.stringify(raw))!;
    expect(f.departments.map((d) => [d.id, d.area, d.theme])).toEqual([
      ['d1', 0, 'finance'],
      ['d2', undefined, 'general']
    ]);
    expect(f.staff).toHaveLength(1);
    expect(f.staff[0]).toMatchObject({ days: ['2026-12-17'], kindCounts: { sheet: 2 }, appearance: { shirt: 2 }, recent: [{ at: T0, kind: 'sheet', items: [{ path: '/work/a/x.xlsx', name: 'x.xlsx', kind: 'sheet' }] }] });
    expect(f.bindings).toEqual({ 'sess-a': { staffId: 's1', at: T0 } });
    expect(f.counted).toEqual({ 'sess-a': T0 });
    expect(f.cwdKeys).toEqual({ '/work/a/sub': '/work/a' });
  });
  it('partial damage: one damaged record never takes the valid ones with it; the damage is counted', () => {
    const dept = (id: string, key: string) => ({ id, projectKey: key, folderName: key.split('/').pop(), cwd: key, theme: 'docs', themeSource: 'auto', pinned: false, temporary: false, createdAt: T0, lastActiveAt: T0 });
    const person = (id: string, departmentId: string, slot: number) => ({ id, departmentId, kind: 'staff', slot, names: { 'zh-CN': `测试${slot}`, en: `Tester ${slot}` }, seed: slot, hiredAt: T0, days: [], tasksDone: 0, kindCounts: {}, recent: [] });
    const raw = {
      version: 1,
      recordingSince: T0,
      departments: [dept('d1', '/work/alpha'), 'garbage', dept('d2', '/work/beta'), dept('d1', '/work/dupe')],
      staff: [person('s1', 'd1', 0), { id: 's2', departmentId: 'd1', names: 7 }, null, person('s3', 'd2', 1), person('s1', 'd2', 2)],
      bindings: { a: { staffId: 's1', at: T0 }, b: { staffId: 's2', at: T0 }, c: 'x', d: { staffId: 's3', at: T0 } },
      counted: { a: T0, b: -1 },
      cwdKeys: 'not a map'
    };
    const rep = parseStaffFileReport(JSON.stringify(raw))!;
    expect(rep.file.departments.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(rep.file.staff.map((s) => [s.id, s.departmentId])).toEqual([
      ['s1', 'd1'],
      ['s3', 'd2']
    ]);
    expect(rep.file.bindings).toEqual({ a: { staffId: 's1', at: T0 }, d: { staffId: 's3', at: T0 } });
    expect(rep.file.counted).toEqual({ a: T0 });
    expect(rep.file.cwdKeys).toEqual({});
    // departments 2 + staff 3 + bindings 2 + counted 1 + cwdKeys section 1
    expect(rep.dropped).toBe(9);
    expect(parseStaffFile(JSON.stringify(raw))).toEqual(rep.file);
    // a clean file reports nothing
    expect(parseStaffFileReport(JSON.stringify({ ...raw, departments: [dept('d1', '/work/alpha')], staff: [person('s1', 'd1', 0)], bindings: {}, counted: {}, cwdKeys: {} }))?.dropped).toBe(0);
  });

  it('partial damage on load: the valid records are kept and one line says how many were not (no content)', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const secret = 'PLACEHOLDER-CONTENT-THAT-MUST-NOT-BE-LOGGED';
    const raw = {
      version: 1,
      recordingSince: T0,
      departments: [{ id: 'd1', projectKey: '/work/alpha' }],
      staff: [
        { id: 's1', departmentId: 'd1', names: { 'zh-CN': '甲', en: 'Alpha' }, slot: 0 },
        { id: 's2', departmentId: 'd1', names: { 'zh-CN': secret } }
      ]
    };
    writeFileSync(filePath, JSON.stringify(raw));
    const logs: string[] = [];
    const s = await StaffStore.open({ filePath, log: (m) => logs.push(m) });
    expect(s.state).toBe('loaded');
    expect(s.data.staff.map((p) => p.id)).toEqual(['s1']);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^staff\.json: 1 damaged entries left out/);
    expect(logs[0]).not.toContain(secret);
    expect(logs[0]).not.toContain(d);
  });

  it('rejects what is not a staff file', () => {
    expect(parseStaffFile('nope')).toBeUndefined();
    expect(parseStaffFile('[]')).toBeUndefined();
    expect(parseStaffFile(JSON.stringify({ version: 1 }))).toBeUndefined();
  });
});

describe('StaffStore.flushSync (v0.3.0)', () => {
  it('writes pending changes at once, before the debounce, atomically (no temp file left)', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    const s = await StaffStore.open({ filePath, now: () => T0, debounceMs: 60_000, ...quiet });
    s.data.recordingSince = T0 - 42;
    s.changed();
    expect(existsSync(filePath)).toBe(false); // the debounced write has not run
    s.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8')).recordingSince).toBe(T0 - 42);
    expect(readdirSync(d)).toEqual([STAFF_FILE]);
    // nothing pending: nothing more to do, and dispose has nothing left either
    s.flushSync();
    await s.dispose();
    expect(JSON.parse(readFileSync(filePath, 'utf8')).recordingSince).toBe(T0 - 42);
  });

  it('an asynchronous write still running does not put its older content over the synchronous one', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let renames = 0;
    const s = await StaffStore.open({
      filePath,
      now: () => T0,
      debounceMs: 60_000,
      rename: async (from, to) => {
        renames++;
        await gate;
        renameSync(from, to);
      },
      ...quiet
    });
    s.data.recordingSince = T0 - 1;
    s.changed();
    const pending = s.flush(); // its temp file is written, its rename waits
    await new Promise((r) => setTimeout(r, 20));
    s.data.recordingSince = T0 - 2;
    s.changed();
    s.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8')).recordingSince).toBe(T0 - 2);
    release();
    await pending;
    expect(JSON.parse(readFileSync(filePath, 'utf8')).recordingSince).toBe(T0 - 2);
    expect(readdirSync(d)).toEqual([STAFF_FILE]);
    expect(renames).toBeLessThanOrEqual(1);
  });

  it('read-only and in-memory stores never write', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    writeFileSync(filePath, JSON.stringify(emptyStaffFile(T0 - 1000)));
    const ro = await StaffStore.open({
      filePath,
      now: () => T0,
      readFile: async () => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      },
      retryDelaysMs: [],
      ...quiet
    });
    ro.data.recordingSince = T0;
    ro.changed();
    ro.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8')).recordingSince).toBe(T0 - 1000);
    const mem = await StaffStore.open({ filePath: '', now: () => T0, ...quiet });
    mem.changed();
    expect(() => mem.flushSync()).not.toThrow();
  });
});
