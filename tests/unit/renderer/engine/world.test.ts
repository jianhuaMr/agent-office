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

  it('has 4 pods × 4 desks, ≥ 8 laptop spots, standing spots and lounge spots', () => {
    const w = OFFICE_WORLD;
    expect(w.pods).toHaveLength(4);
    for (const p of w.pods) {
      expect(p.desks).toHaveLength(4);
      for (const d of p.desks) expect(w.spots.find((s) => s.id === d)?.kind).toBe('desk');
      expect(p.stools.length).toBeGreaterThanOrEqual(2);
    }
    const count = (k: string): number => w.spots.filter((s) => s.kind === k).length;
    expect(count('desk')).toBe(16);
    expect(count('laptop')).toBeGreaterThanOrEqual(8);
    expect(count('stand')).toBeGreaterThanOrEqual(8);
    expect(count('sofa')).toBeGreaterThanOrEqual(2);
    expect(count('idle')).toBeGreaterThanOrEqual(4);
  });
});

describe('widget map', () => {
  it('is valid and has the mini desks', () => {
    checkWorld(WIDGET_WORLD);
    expect(WIDGET_WORLD.spots.filter((s) => s.kind === 'desk')).toHaveLength(WIDGET_MAX_DESKS);
  });
});
