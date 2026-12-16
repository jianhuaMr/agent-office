import { describe, expect, it } from 'vitest';
import { buildGrid, isWalkable, reachableFrom } from '../../../../src/renderer/src/engine/world/pathfinding';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import { TILE, WALKABLE_TILES, type WorldDef } from '../../../../src/renderer/src/engine/world/types';
import { WIDGET_MAX_DESKS, WIDGET_WORLD } from '../../../../src/renderer/src/engine/world/widgetMap';

function checkWorld(w: WorldDef): void {
  expect(w.tiles).toHaveLength(w.rows);
  for (const row of w.tiles) expect(row).toHaveLength(w.cols);
  const g = buildGrid(w);
  const door = w.spots.find((s) => s.id === w.doorSpot)!;
  expect(door).toBeDefined();
  expect(isWalkable(g, door.tx, door.ty)).toBe(true);
  const reach = reachableFrom(g, door.tx, door.ty);
  const ids = new Set<string>();
  const tiles = new Map<number, string>();
  for (const s of w.spots) {
    expect(ids.has(s.id), `duplicate id ${s.id}`).toBe(false);
    ids.add(s.id);
    // approach tile walkable + reachable from the door
    expect(isWalkable(g, s.tx, s.ty), `${s.id} approach ${s.tx},${s.ty} walkable`).toBe(true);
    expect(reach[s.ty * w.cols + s.tx], `${s.id} reachable from the door`).toBe(1);
    // no two spots share an approach tile
    const key = s.ty * w.cols + s.tx;
    expect(tiles.has(key), `${s.id} shares tile with ${tiles.get(key)}`).toBe(false);
    tiles.set(key, s.id);
    // anchor inside the world
    expect(s.x).toBeGreaterThanOrEqual(0);
    expect(s.y).toBeGreaterThanOrEqual(0);
    expect(s.x).toBeLessThanOrEqual(w.cols * TILE);
    expect(s.y).toBeLessThanOrEqual(w.rows * TILE);
  }
  for (const f of w.furniture) {
    expect(f.tx).toBeGreaterThanOrEqual(0);
    expect(f.ty).toBeGreaterThanOrEqual(0);
    expect(f.tx + f.w).toBeLessThanOrEqual(w.cols);
    expect(f.ty + f.h).toBeLessThanOrEqual(w.rows);
  }
  for (const row of w.tiles) for (const ch of row) expect('WGh.mltdi '.includes(ch), `tile '${ch}'`).toBe(true);
  expect(WALKABLE_TILES.has('.')).toBe(true);
}

describe('office map', () => {
  it('is valid: every spot reachable from the elevator, no shared spot tiles', () => {
    checkWorld(OFFICE_WORLD);
  });

  it('is about 38 × 23 tiles (WP11: tightened from 44 × 26 so the auto fit grows ≥ 12 %)', () => {
    expect(OFFICE_WORLD.cols).toBeLessThanOrEqual(38);
    expect(OFFICE_WORLD.rows).toBeLessThanOrEqual(23);
    // 1440 × 900 at DPR 1, width-bound: at least 12 % larger than the old 704 px wide map
    expect(1440 / (OFFICE_WORLD.cols * TILE) / (1440 / (44 * TILE))).toBeGreaterThanOrEqual(1.12);
  });

  it('has 4 department pods + the temporary group (4 desks each), hot-desk seats and lounge spots', () => {
    const w = OFFICE_WORLD;
    expect(w.pods).toHaveLength(5);
    for (const p of w.pods) {
      expect(p.desks).toHaveLength(4);
      for (const d of p.desks) expect(w.spots.find((s) => s.id === d)?.kind).toBe('desk');
      expect(p.stools.length).toBeGreaterThanOrEqual(2);
    }
    const count = (k: string): number => w.spots.filter((s) => s.kind === k).length;
    expect(count('desk')).toBe(20);
    expect(count('laptop')).toBeGreaterThanOrEqual(4);
    expect(count('sofa')).toBeGreaterThanOrEqual(3);
    expect(count('idle')).toBeGreaterThanOrEqual(4);
    expect(count('meeting')).toBe(6);
  });

  it('defines the 5 areas: desks of their own pod, plate and theme props inside the area, rug around the pod', () => {
    const w = OFFICE_WORLD;
    expect(w.areas).toHaveLength(5);
    const inside = (r: { tx: number; ty: number; w: number; h: number }, x: number, y: number): boolean => x >= r.tx && x < r.tx + r.w && y >= r.ty && y < r.ty + r.h;
    w.areas.forEach((a, i) => {
      expect(a.index).toBe(i);
      expect(a.desks).toEqual(w.pods[a.pod]!.desks);
      for (const d of a.desks) {
        const s = w.spots.find((x) => x.id === d)!;
        expect(inside(a, s.tx, s.ty), `${d} in area ${i}`).toBe(true);
      }
      expect(inside(a, Math.floor(a.plateX / TILE), Math.floor((a.plateY + 6) / TILE)), `plate of area ${i}`).toBe(true);
      for (const p of a.props) {
        expect(inside(a, p.tx, p.ty) && inside(a, p.tx + p.w - 1, p.ty + p.h - 1), `prop ${p.role} of area ${i}`).toBe(true);
        // props stand at the outer edge, never between the two columns of areas (the middle aisle)
        expect(a.outer === 'left' ? p.tx <= a.tx + 1 : p.tx + p.w - 1 >= a.tx + a.w - 2).toBe(true);
      }
      const pod = w.pods[a.pod]!;
      expect(a.rug.tx).toBeLessThanOrEqual(pod.tx - 1);
      expect(a.rug.tx + a.rug.w).toBeGreaterThanOrEqual(pod.tx + 5);
    });
    expect(w.areas.slice(0, 4).every((a) => a.props.length === 3)).toBe(true);
    // the four permanent areas sit in a 2 × 2 grid: 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right
    const [a0, a1, a2, a3] = w.areas;
    expect(a0!.tx).toBeLessThan(a1!.tx);
    expect(a2!.tx).toBeLessThan(a3!.tx);
    expect(a0!.ty).toBeLessThan(a2!.ty);
    expect(a1!.ty).toBeLessThan(a3!.ty);
  });

  it('lists break spots by preference, each an existing lounge spot of the right kind', () => {
    const w = OFFICE_WORLD;
    for (const [pref, ids] of Object.entries(w.breakSpots)) {
      expect(ids.length, pref).toBeGreaterThanOrEqual(1);
      for (const id of ids) {
        const s = w.spots.find((x) => x.id === id);
        expect(s, id).toBeDefined();
        if (pref === 'sofa') expect(s!.kind).toBe('sofa');
        else expect(s!.prop, id).toBe(pref);
      }
    }
  });
});

describe('widget map', () => {
  it('is valid and has the mini desks', () => {
    checkWorld(WIDGET_WORLD);
    expect(WIDGET_WORLD.spots.filter((s) => s.kind === 'desk')).toHaveLength(WIDGET_MAX_DESKS);
  });
});
