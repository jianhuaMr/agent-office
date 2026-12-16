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
    for (let i = 0; i < 4; i++) staff.push(person(`t${i}`, 'tmp', i + 1, `ag-t${i}`));
    s.setStaff(directory([dept('fin', 0), dept('tmp', 4), dept('none', undefined)], staff));
    const got = ['ag-a', 'ag-b', 'ag-c', 'ag-t0', 'ag-t1', 'ag-t2', 'ag-t3'].map((id) => s.assign({ id, projectKey: '/p', kind: 'main' })!);
    expect(got.slice(0, 4).map((x) => x.id)).toEqual([...area(4)]);
    expect(got.slice(4).every((x) => x.kind === 'laptop')).toBe(true);
    expect(got.some((x) => x.kind === 'meeting')).toBe(false);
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
});
