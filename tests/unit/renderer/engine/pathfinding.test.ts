import { describe, expect, it } from 'vitest';
import { buildGrid, findPath, isWalkable, reachableFrom } from '../../../../src/renderer/src/engine/world/pathfinding';
import type { FurnitureDef, WorldDef } from '../../../../src/renderer/src/engine/world/types';

function world(rows: string[], furniture: FurnitureDef[] = []): WorldDef {
  return { name: 'office', cols: rows[0]!.length, rows: rows.length, tiles: rows, furniture, spots: [], pods: [], doorSpot: 'door', doorX: 8, doorY: 8, areas: [], breakSpots: { sofa: [], window: [], coffee: [], books: [], water: [] }, meetingRoom: null };
}

const idx = (w: WorldDef, x: number, y: number): number => y * w.cols + x;
const xy = (w: WorldDef, i: number): [number, number] => [i % w.cols, Math.floor(i / w.cols)];

describe('A* pathfinding', () => {
  it('finds a shortest path on an open floor', () => {
    const w = world(['......', '......', '......']);
    const p = findPath(buildGrid(w), 0, 0, 5, 0)!;
    expect(p).not.toBeNull();
    expect(p[0]).toBe(idx(w, 0, 0));
    expect(p[p.length - 1]).toBe(idx(w, 5, 0));
    expect(p.length).toBe(6);
  });

  it('routes around walls and never steps on blocked tiles', () => {
    const w = world(['.....', '.WWW.', '.W...', '.W.W.', '...W.']);
    const g = buildGrid(w);
    const p = findPath(g, 2, 2, 0, 0)!;
    expect(p).not.toBeNull();
    for (const i of p) {
      const [x, y] = xy(w, i);
      expect(isWalkable(g, x, y), `step ${x},${y}`).toBe(true);
    }
    // consecutive steps are neighbours and never cut a blocked corner
    for (let k = 1; k < p.length; k++) {
      const [ax, ay] = xy(w, p[k - 1]!);
      const [bx, by] = xy(w, p[k]!);
      expect(Math.max(Math.abs(ax - bx), Math.abs(ay - by))).toBe(1);
      if (ax !== bx && ay !== by) {
        expect(isWalkable(g, bx, ay) && isWalkable(g, ax, by)).toBe(true);
      }
    }
  });

  it('treats blocking furniture as walls', () => {
    const w = world(['.....', '.....', '.....'], [{ kind: 'crate', tx: 1, ty: 0, w: 1, h: 3 }]);
    const g = buildGrid(w);
    expect(isWalkable(g, 1, 1)).toBe(false);
    expect(findPath(g, 0, 1, 4, 1)).toBeNull();
    const open = world(['.....', '.....', '.....'], [{ kind: 'rug', tx: 1, ty: 0, w: 1, h: 3, block: false }]);
    expect(findPath(buildGrid(open), 0, 1, 4, 1)).not.toBeNull();
  });

  it('returns null when the target is unreachable or blocked', () => {
    const w = world(['..W..', '..W..', '..W..']);
    const g = buildGrid(w);
    expect(findPath(g, 0, 0, 4, 0)).toBeNull();
    expect(findPath(g, 0, 0, 2, 1)).toBeNull();
    const r = reachableFrom(g, 0, 0);
    expect(r[idx(w, 1, 2)]).toBe(1);
    expect(r[idx(w, 3, 0)]).toBe(0);
  });

  it('start === target is a one-step path', () => {
    const w = world(['...']);
    expect(findPath(buildGrid(w), 1, 0, 1, 0)).toEqual([idx(w, 1, 0)]);
  });
});
