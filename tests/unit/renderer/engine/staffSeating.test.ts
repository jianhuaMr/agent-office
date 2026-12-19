import { describe, expect, it } from 'vitest';
import { traitsOf, type DepartmentInfo, type StaffDirectory, type StaffInfo } from '../../../../src/shared/staff';
import { Seating } from '../../../../src/renderer/src/engine/sim/seating';
import { buildGrid } from '../../../../src/renderer/src/engine/world/pathfinding';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';

const newSeating = (): Seating => new Seating(OFFICE_WORLD, buildGrid(OFFICE_WORLD), true);

function dept(id: string, area: number | undefined): DepartmentInfo {
  return { id, name: id, folderName: id, projectKey: `/work/${id}`, cwd: `/work/${id}`, theme: 'general', themeSource: 'auto', area, pinned: false, temporary: area === 4, createdAt: 0, lastActiveAt: 0 };
}

function person(id: string, departmentId: string, slot: number, presentAgentId?: string, kind: 'staff' | 'intern' = 'staff'): StaffInfo {
  return {
    id,
    departmentId,
    kind,
    slot,
    name: id,
    customName: false,
    title: '',
    titleSource: 'auto',
    seed: slot + 1,
    traits: traitsOf(slot + 1),
    hiredAt: 0,
    workDays: 1,
    tasksDone: 0,
    kindCounts: {},
    recent: [],
    presentAgentId
  };
}

function directory(departments: DepartmentInfo[], staff: StaffInfo[]): StaffDirectory {
  return { departments, staff, recordingSince: 0 };
}

const area = (i: number): readonly string[] => OFFICE_WORLD.areas[i]!.desks;

describe('seating by staff (WP11)', () => {
  it("puts a person at desk `slot` of their department's area", () => {
    const s = newSeating();
    s.setStaff(directory([dept('fin', 0), dept('eng', 3)], [person('a', 'fin', 0, 'ag-a'), person('b', 'fin', 2, 'ag-b'), person('c', 'eng', 1, 'ag-c')]));
    expect(s.assign({ id: 'ag-a', projectKey: '/work/fin', kind: 'main' })!.id).toBe(area(0)[0]);
    expect(s.assign({ id: 'ag-b', projectKey: '/work/fin', kind: 'main' })!.id).toBe(area(0)[2]);
    expect(s.assign({ id: 'ag-c', projectKey: '/work/eng', kind: 'main' })!.id).toBe(area(3)[1]);
  });

  it('learns the binding from the snapshot (staffId) as well as from presentAgentId', () => {
    const s = newSeating();
    s.setStaff(directory([dept('fin', 1)], [person('a', 'fin', 3)]));
    expect(s.assign({ id: 'x', projectKey: '/work/fin', kind: 'main', staffId: 'a' })!.id).toBe(area(1)[3]);
    const t = newSeating();
    t.setStaff(directory([dept('fin', 1)], [person('a', 'fin', 3)]));
    t.bindAgents(new Map([['y', 'a']]));
    expect(t.assign({ id: 'y', projectKey: '/work/fin', kind: 'main' })!.id).toBe(area(1)[3]);
  });

  it('sends slot >= 4, departments without an area and the temporary group to the temporary desks, then the hot desk', () => {
    const s = newSeating();
    const staff = [person('a', 'fin', 4, 'ag-a'), person('b', 'tmp', 0, 'ag-b'), person('c', 'none', 0, 'ag-c')];
    const n = area(4).length;
    for (let i = 0; i < n; i++) staff.push(person(`t${i}`, 'tmp', i + 1, `ag-t${i}`));
    s.setStaff(directory([dept('fin', 0), dept('tmp', 4), dept('none', undefined)], staff));
    const got = ['ag-a', 'ag-b', 'ag-c', ...staff.slice(3).map((p) => p.presentAgentId!)].map((id) => s.assign({ id, projectKey: '/p', kind: 'main' })!);
    expect(got.slice(0, n).map((x) => x.id)).toEqual([...area(4)]);
    expect(got.slice(n).length).toBeGreaterThanOrEqual(1);
    expect(got.slice(n).every((x) => x.kind === 'laptop')).toBe(true);
    expect(got.some((x) => x.kind === 'meeting')).toBe(false);
  });

  it('gives people without a desk of their own a table (the temporary desks, then the bar), then each one a standing desk of their own', () => {
    const s = newSeating();
    const staff: StaffInfo[] = [];
    for (let i = 0; i < 24; i++) staff.push(person(`t${i}`, 'tmp', i, `ag-t${i}`));
    s.setStaff(directory([dept('tmp', 4)], staff));
    const got = staff.map((p) => s.assign({ id: p.presentAgentId!, projectKey: '/p', kind: 'main' })!);
    // the temporary desks, then every bar seat
    const n = area(4).length;
    const bar = OFFICE_WORLD.spots.filter((x) => x.kind === 'laptop').length;
    expect(n + bar).toBeLessThan(staff.length);
    expect(got.slice(0, n).map((x) => x.id)).toEqual([...area(4)]);
    expect(got.slice(n, n + bar).every((x) => x.kind === 'laptop')).toBe(true);
    // then standing desks: first the floor plan's standing row, never a bare corridor tile next to another
    const extra = got.slice(n + bar);
    expect(extra.every((x) => x.id.startsWith('extra:') && x.kind === 'stand')).toBe(true);
    // the standing row first, every place of it, in its order; only then anywhere else
    const row = OFFICE_WORLD.standingRow!;
    expect(row.length).toBeGreaterThan(0);
    expect(extra.length).toBeGreaterThan(row.length);
    expect(extra.slice(0, row.length).map((x) => [x.tx, x.ty])).toEqual(row.map(([x, y]) => [x, y]));
    const onRow = (x: { tx: number; ty: number }): boolean => row.some(([rx, ry]) => rx === x.tx && ry === x.ty);
    expect(extra.slice(row.length).some(onRow)).toBe(false);
    expect(new Set(got.map((x) => x.id)).size).toBe(got.length);
    for (let a = 0; a < extra.length; a++) {
      for (let b = a + 1; b < extra.length; b++) {
        // each standing desk is 26 px wide: two never touch
        const near = Math.abs(extra[a]!.tx - extra[b]!.tx) < 2 && extra[a]!.ty === extra[b]!.ty;
        expect(near, `${extra[a]!.id} × ${extra[b]!.id}`).toBe(false);
      }
    }
  });

  it('keeps the desk while its owner is away on a break, and never gives an absent person’s desk to someone unbound', () => {
    const s = newSeating();
    s.setStaff(directory([dept('fin', 0)], [person('a', 'fin', 0, 'ag-a'), person('b', 'fin', 1)]));
    const desk = s.assign({ id: 'ag-a', projectKey: '/work/fin', kind: 'main' })!;
    s.reserveTemp('ag-a', ['sofa'], (free) => free[0]);
    expect(s.homeOf('ag-a')!.id).toBe(desk.id);
    expect(s.isFree(desk.id)).toBe(false);
    // b is absent: desk 1 of area 0 stays theirs (personal things on it), an unbound agent sits elsewhere
    const u = s.assign({ id: 'u', projectKey: '/work/fin', kind: 'main' })!;
    expect(u.id).not.toBe(area(0)[1]);
    expect(s.ownerOfDesk(area(0)[1]!)?.id).toBe('b');
  });

  it('seats an intern on the stool beside the supervisor', () => {
    const s = newSeating();
    s.setStaff(directory([dept('fin', 2)], [person('a', 'fin', 1, 'ag-a'), person('i', 'fin', 0, 'ag-i', 'intern')]));
    const boss = s.assign({ id: 'ag-a', projectKey: '/work/fin', kind: 'main' })!;
    const intern = s.assign({ id: 'ag-i', projectKey: '/work/fin', kind: 'subagent', parentId: 'ag-a' })!;
    expect(intern.kind).toBe('stool');
    expect(intern.pod).toBe(boss.pod);
    expect(intern.desk).toBe(boss.desk);
  });

  it('moves people with their department (area swap) and re-seats whoever sat at an owner’s desk unbound', () => {
    const s = newSeating();
    s.setStaff(directory([dept('fin', 0), dept('eng', 1)], [person('a', 'fin', 0, 'ag-a'), person('b', 'eng', 0, 'ag-b')]));
    s.assign({ id: 'ag-a', projectKey: '/work/fin', kind: 'main' });
    s.assign({ id: 'ag-b', projectKey: '/work/eng', kind: 'main' });
    const moved = s.setStaff(directory([dept('fin', 1), dept('eng', 0)], [person('a', 'fin', 0, 'ag-a'), person('b', 'eng', 0, 'ag-b')]));
    expect(new Set(moved)).toEqual(new Set(['ag-a', 'ag-b']));
    expect(s.homeOf('ag-a')!.id).toBe(area(1)[0]);
    expect(s.homeOf('ag-b')!.id).toBe(area(0)[0]);
    expect(new Set(s.heldSpots()).size).toBe(2);
  });

  it('an agent seated before its binding arrives walks to its own desk; the unbound one there makes room', () => {
    const s = newSeating();
    s.setStaff(directory([dept('fin', 0)], []));
    // nothing owned yet: two unbound agents start in the temporary group
    expect(s.assign({ id: 'u1', projectKey: '/work/fin', kind: 'main' })!.id).toBe(area(4)[0]);
    s.assign({ id: 'u2', projectKey: '/work/fin', kind: 'main' });
    const moved = s.setStaff(directory([dept('fin', 0)], [person('a', 'fin', 2, 'u2')]));
    expect(moved).toContain('u2');
    expect(s.homeOf('u2')!.id).toBe(area(0)[2]);
    expect(s.homeOf('u1')!.id).toBe(area(4)[0]);
  });

  it('without a directory it keeps the old project grouping over all desks', () => {
    const s = newSeating();
    const a = [0, 1, 2].map((i) => s.assign({ id: `a${i}`, projectKey: '/p/a', kind: 'main' })!);
    expect(new Set(a.map((x) => x.pod)).size).toBe(1);
    expect(a[0]!.pod).toBe(0);
  });

  describe('interns follow their lead', () => {
    const stoolOf = (deskId: string): string => deskId.replace('desk:', 'stool:');

    it('when the department swaps areas', () => {
      const s = newSeating();
      const staff = [person('a', 'fin', 1, 'ag-a'), person('b', 'eng', 1, 'ag-b')];
      s.setStaff(directory([dept('fin', 0), dept('eng', 2)], staff));
      s.assign({ id: 'ag-a', projectKey: '/work/fin', kind: 'main' });
      s.assign({ id: 'ag-b', projectKey: '/work/eng', kind: 'main' });
      expect(s.assign({ id: 'ag-i', projectKey: '/work/fin', kind: 'subagent', parentId: 'ag-a' })!.id).toBe(stoolOf(area(0)[1]!));
      expect(s.assign({ id: 'ag-j', projectKey: '/work/eng', kind: 'subagent', parentId: 'ag-b' })!.id).toBe(stoolOf(area(2)[1]!));
      const moved = s.setStaff(directory([dept('fin', 2), dept('eng', 0)], staff));
      expect(s.homeOf('ag-a')!.id).toBe(area(2)[1]);
      expect(s.homeOf('ag-i')!.id).toBe(stoolOf(area(2)[1]!));
      expect(s.homeOf('ag-j')!.id).toBe(stoolOf(area(0)[1]!));
      expect(moved).toEqual(expect.arrayContaining(['ag-a', 'ag-b', 'ag-i', 'ag-j']));
    });

    it('when the lead is bound late (snapshot staffId arrives after both sat down)', () => {
      const s = newSeating();
      s.setStaff(directory([dept('fin', 1)], [person('a', 'fin', 2)]));
      const before = s.assign({ id: 'ag-a', projectKey: '/work/fin', kind: 'main' })!;
      expect(area(1)).not.toContain(before.id);
      const i0 = s.assign({ id: 'ag-i', projectKey: '/work/fin', kind: 'subagent', parentId: 'ag-a' })!;
      expect(i0.id).toBe(stoolOf(before.id));
      const moved = s.bindAgents(new Map([['ag-a', 'a']]));
      expect(s.homeOf('ag-a')!.id).toBe(area(1)[2]);
      expect(s.homeOf('ag-i')!.id).toBe(stoolOf(area(1)[2]!));
      expect(moved).toContain('ag-i');
      // nobody is left on the old stool
      expect(s.isFree(i0.id)).toBe(true);
    });

    it('when the department gains an area', () => {
      const s = newSeating();
      const staff = [person('a', 'fin', 0, 'ag-a')];
      s.setStaff(directory([dept('fin', undefined)], staff));
      const before = s.assign({ id: 'ag-a', projectKey: '/work/fin', kind: 'main' })!;
      expect(area(4)).toContain(before.id);
      s.assign({ id: 'ag-i', projectKey: '/work/fin', kind: 'subagent', parentId: 'ag-a' });
      const moved = s.setStaff(directory([dept('fin', 3)], staff));
      expect(s.homeOf('ag-a')!.id).toBe(area(3)[0]);
      expect(s.homeOf('ag-i')!.id).toBe(stoolOf(area(3)[0]!));
      expect(moved).toContain('ag-i');
    });

    it('when an unbound lead makes room for the owner of the desk they sat at', () => {
      // without a directory an unbound lead and their intern take desk 0 of area 0
      const s = newSeating();
      const x = s.assign({ id: 'x', projectKey: '/p/x', kind: 'main' })!;
      expect(x.id).toBe(area(0)[0]);
      expect(s.assign({ id: 'x-i', projectKey: '/p/x', kind: 'subagent', parentId: 'x' })!.id).toBe(stoolOf(x.id));
      // the directory now gives that desk to a person
      const moved = s.setStaff(directory([dept('fin', 0)], [person('b', 'fin', 0)]));
      const home = s.homeOf('x')!;
      expect(home.id).not.toBe(x.id);
      expect(home.kind).toBe('desk');
      expect(s.homeOf('x-i')!.id).toBe(stoolOf(home.id));
      expect(moved).toEqual(expect.arrayContaining(['x', 'x-i']));
      expect(s.isFree(stoolOf(x.id))).toBe(true);
    });
  });
});

describe("the user's desk (v0.3.0, the floor plan's mySeat)", () => {
  const MINE = OFFICE_WORLD.mySeat!;
  const desks = OFFICE_WORLD.spots.filter((x) => x.kind === 'desk').length;

  /** more agents than there are seats: every free desk is handed out, then the bar and standing desks */
  function crowd(s: Seating, n = desks + 12): (string | undefined)[] {
    const out: (string | undefined)[] = [];
    for (let i = 0; i < n; i++) out.push(s.assign({ id: `ag-${i}`, projectKey: `/work/p${i % 3}`, kind: 'main' })?.id);
    for (let i = 0; i < 6; i++) out.push(s.assign({ id: `sub-${i}`, projectKey: '/work/p0', kind: 'subagent', parentId: `ag-${i}` })?.id);
    return out;
  }

  it('is a desk of the plan', () => {
    expect(MINE).toBeTruthy();
    expect(OFFICE_WORLD.spots.find((x) => x.id === MINE)?.kind).toBe('desk');
  });

  it('is never picked as "any free desk" without a staff directory', () => {
    const s = newSeating();
    const got = crowd(s);
    expect(got.filter((x) => x?.startsWith('desk:')).length).toBe(desks - 1);
    expect(got).not.toContain(MINE);
    expect(s.isFree(MINE)).toBe(true);
  });

  it('is never picked with a directory, nor after the user\'s figure is removed (reserve(null))', () => {
    const s = newSeating();
    s.setStaff(directory([dept('fin', 0), dept('tmp', 4)], [person('a', 'fin', 0, 'ag-0'), person('b', 'tmp', 0, 'ag-1')]));
    s.reserve(MINE);
    s.reserve(null);
    expect(crowd(s)).not.toContain(MINE);
    expect(s.isFree(MINE)).toBe(true);
  });
});
