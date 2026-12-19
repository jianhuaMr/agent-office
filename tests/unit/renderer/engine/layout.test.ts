import { describe, expect, it } from 'vitest';
import { worldFromLayout } from '../../../../src/renderer/src/engine/world/layout/build';
import type { LayoutItem, OfficeLayout } from '../../../../src/renderer/src/engine/world/layout/schema';
import { formatLayoutIssues, validateLayout, type LayoutIssue } from '../../../../src/renderer/src/engine/world/layout/validate';
import { OFFICE_LAYOUT, OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';

/* (v0.3.0) the floor plan as data: the office table is valid, and the validator catches each kind of mistake */

const clone = (): OfficeLayout => structuredClone(OFFICE_LAYOUT) as OfficeLayout;
const rules = (issues: readonly LayoutIssue[]): string[] => [...new Set(issues.map((i) => i.rule))].sort();

describe('the office layout table', () => {
  it('passes every rule', () => {
    const issues = validateLayout(OFFICE_LAYOUT);
    expect(issues, formatLayoutIssues(issues)).toEqual([]);
  });

  it('is what the engine uses', () => {
    expect(OFFICE_WORLD).toEqual(worldFromLayout(OFFICE_LAYOUT));
    expect(OFFICE_WORLD.furniture).toHaveLength(OFFICE_LAYOUT.furniture.length);
    expect(OFFICE_WORLD.spots).toBe(OFFICE_LAYOUT.spots);
  });

  it('every piece of furniture says what it is for', () => {
    for (const f of OFFICE_LAYOUT.furniture) expect(f.purpose.trim().length, f.id).toBeGreaterThan(3);
  });

  it('marks at least one main aisle, and every main aisle is two tiles wide', () => {
    const main = OFFICE_LAYOUT.aisles.filter((a) => a.main);
    expect(main.length).toBeGreaterThanOrEqual(1);
    for (const a of main) expect(Math.min(a.w, a.h), a.id).toBeGreaterThanOrEqual(2);
  });
});

describe('the layout validator catches', () => {
  it('furniture in a doorway', () => {
    const L = clone();
    const door = L.doors[0]!;
    const [x, y] = door.cells[0]!;
    L.furniture = [...L.furniture, { id: 'stray-plant', kind: 'plantSmall', tx: x, ty: y, w: 1, h: 1, purpose: 'test' }];
    const issues = validateLayout(L);
    expect(issues.some((i) => i.rule === 'door' && i.message.includes(door.id)), formatLayoutIssues(issues)).toBe(true);
  });

  it('a main aisle narrower than two tiles', () => {
    const L = clone();
    const a = L.aisles.find((x) => x.main)!;
    L.aisles = L.aisles.map((x) => (x === a ? { ...x, ...(x.w <= x.h ? { w: 1 } : { h: 1 }) } : x));
    expect(validateLayout(L).some((i) => i.rule === 'aisle' && i.message.includes('needs 2'))).toBe(true);
  });

  it('furniture standing in an aisle', () => {
    const L = clone();
    const a = L.aisles[0]!;
    L.furniture = [...L.furniture, { id: 'stray-bin', kind: 'trash', tx: a.tx, ty: a.ty + 1, w: 1, h: 1, purpose: 'test' }];
    expect(validateLayout(L).some((i) => i.rule === 'aisle' && i.message.includes('stray-bin'))).toBe(true);
  });

  it('a seat nobody can reach', () => {
    const L = clone();
    const desk = L.spots.find((s) => s.kind === 'desk')!;
    // wall the seat in: blocking pieces on every free neighbour of its approach tile
    const walls: LayoutItem[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const x = desk.tx + dx;
        const y = desk.ty + dy;
        walls.push({ id: `wall-${dx}-${dy}`, kind: 'trash', tx: x, ty: y, w: 1, h: 1, purpose: 'test' });
      }
    }
    L.furniture = [...L.furniture, ...walls];
    const issues = validateLayout(L);
    expect(issues.some((i) => i.rule === 'reach' && i.message.startsWith(desk.id)), formatLayoutIssues(issues)).toBe(true);
  });

  it('two pieces of furniture on the same tile (rugs aside)', () => {
    const L = clone();
    const desk = L.furniture.find((f) => f.kind === 'podDesk')!;
    L.furniture = [...L.furniture, { id: 'stray-shelf', kind: 'bookshelf', tx: desk.tx, ty: desk.ty, w: 2, h: 1, purpose: 'test' }];
    expect(validateLayout(L).some((i) => i.rule === 'overlap' && i.message.includes('stray-shelf'))).toBe(true);
    const rugOnly = clone();
    rugOnly.furniture = [...rugOnly.furniture, { id: 'extra-rug', kind: 'rug', tx: desk.tx, ty: desk.ty, w: 2, h: 2, block: false, purpose: 'test' }];
    expect(validateLayout(rugOnly).filter((i) => i.rule === 'overlap')).toEqual([]);
  });

  it('a piece of furniture without a purpose', () => {
    const L = clone();
    const f = L.furniture.find((x) => x.kind !== 'chair')!;
    L.furniture = L.furniture.map((x) => (x === f ? { ...x, purpose: ' ' } : x));
    expect(rules(validateLayout(L))).toEqual(['purpose']);
  });

  it('a chair drawn somewhere else than its seat, and a chair with no seat', () => {
    const L = clone();
    const chair = L.furniture.find((x) => x.kind === 'chair')!;
    L.furniture = L.furniture.map((x) => (x === chair ? { ...x, data: '1,1' } : x));
    expect(validateLayout(L).some((i) => i.rule === 'seat' && i.message.includes(chair.id))).toBe(true);
    const lone = clone();
    const free = lone.aisles[0]!;
    lone.aisles = [];
    lone.furniture = [...lone.furniture, { id: 'lone-chair', kind: 'chair', tx: free.tx, ty: free.ty, w: 1, h: 1, block: false, facing: 'down', data: '0,0', purpose: 'test' }];
    expect(validateLayout(lone).some((i) => i.rule === 'seat' && i.message.includes('nobody can sit on'))).toBe(true);
  });

  it('duplicate ids, broken references and a bad tile row', () => {
    const L = clone();
    const first = L.furniture[0]!;
    L.furniture = [...L.furniture, { ...first }];
    L.breakSpots = { ...L.breakSpots, coffee: ['idle:nowhere'] };
    L.tiles = [...L.tiles.slice(0, -1), L.tiles[L.tiles.length - 1]!.slice(1)];
    const r = rules(validateLayout(L));
    expect(r).toContain('id');
    expect(r).toContain('shape');
  });

  it('furniture outside the map or on a wall', () => {
    const L = clone();
    L.furniture = [...L.furniture, { id: 'off-map', kind: 'trash', tx: L.cols, ty: 5, w: 1, h: 1, purpose: 'test' }];
    expect(validateLayout(L).some((i) => i.rule === 'bounds' && i.message.includes('off-map'))).toBe(true);
    const onWall = clone();
    onWall.furniture = [...onWall.furniture, { id: 'in-wall', kind: 'trash', tx: 0, ty: 8, w: 1, h: 1, purpose: 'test' }];
    expect(validateLayout(onWall).some((i) => i.rule === 'bounds' && i.message.includes('in-wall'))).toBe(true);
  });
});
