import { describe, expect, it } from 'vitest';
import { Seating } from '../../../../src/renderer/src/engine/sim/seating';
import { buildGrid } from '../../../../src/renderer/src/engine/world/pathfinding';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';

const newSeating = (): Seating => new Seating(OFFICE_WORLD, buildGrid(OFFICE_WORLD), true);

describe('desk assignment', () => {
  it('clusters agents of the same project in one pod', () => {
    const s = newSeating();
    const a = [0, 1, 2, 3].map((i) => s.assign({ id: `a${i}`, projectKey: '/p/a', kind: 'main' })!);
    const b = [0, 1, 2].map((i) => s.assign({ id: `b${i}`, projectKey: '/p/b', kind: 'main' })!);
    expect(new Set(a.map((x) => x.pod)).size).toBe(1);
    expect(new Set(b.map((x) => x.pod)).size).toBe(1);
    expect(a[0]!.pod).not.toBe(b[0]!.pod);
    for (const x of [...a, ...b]) expect(x.kind).toBe('desk');
  });

  it('is stable: the same agent keeps its desk, and gets it back after leaving', () => {
    const s = newSeating();
    const first = s.assign({ id: 'x', projectKey: '/p', kind: 'main' })!;
    expect(s.assign({ id: 'x', projectKey: '/p', kind: 'main' })).toBe(first);
    s.assign({ id: 'y', projectKey: '/p', kind: 'main' });
    s.release('x');
    expect(s.assign({ id: 'x', projectKey: '/p', kind: 'main' })!.id).toBe(first.id);
  });

  it('seats a subagent right beside its parent', () => {
    const s = newSeating();
    const parent = s.assign({ id: 'p', projectKey: '/p', kind: 'main' })!;
    const intern = s.assign({ id: 'i', projectKey: '/p', kind: 'subagent', parentId: 'p' })!;
    expect(intern.pod).toBe(parent.pod);
    expect(intern.kind).toBe('stool');
    // next to the parent's desk (same row side, within 2 tiles)
    expect(Math.abs(intern.x - parent.x)).toBeLessThanOrEqual(2 * 16 + 8);
    expect(Math.abs(intern.y - parent.y)).toBeLessThanOrEqual(16);
  });

  it('overflows desks → laptops → standing spots and never hands out a spot twice', () => {
    const s = newSeating();
    const got = [];
    for (let i = 0; i < 70; i++) {
      const spot = s.assign({ id: `n${i}`, projectKey: `/p/${i % 7}`, kind: 'main' });
      expect(spot, `agent ${i} got a spot`).not.toBeNull();
      got.push(spot!);
    }
    const ids = got.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    const tiles = got.map((x) => `${x.tx},${x.ty}`);
    expect(new Set(tiles).size).toBe(tiles.length);
    const kinds = got.map((x) => x.kind);
    // (v0.3.0) every desk but the user's own (the plan's mySeat), which is never handed out
    const desks = OFFICE_WORLD.spots.filter((x) => x.kind === 'desk' && x.id !== OFFICE_WORLD.mySeat).length;
    expect(kinds.slice(0, desks).every((k) => k === 'desk')).toBe(true);
    expect(ids).not.toContain(OFFICE_WORLD.mySeat);
    const firstLaptop = kinds.indexOf('laptop');
    const firstStand = kinds.indexOf('stand');
    expect(firstLaptop).toBe(desks);
    expect(firstStand).toBeGreaterThan(firstLaptop);
    expect(kinds.filter((k) => k === 'laptop').length).toBe(OFFICE_WORLD.spots.filter((x) => x.kind === 'laptop').length);
    // (WP11) the meeting room is never an overflow seat
    expect(kinds).not.toContain('meeting');
  });
});
