/**
 * Checks a layout table (schema.ts). Run by the unit tests and, in development builds, when the
 * engine module loads (world/officeMap.ts). Returns every problem found; [] = valid.
 *
 * Rules:
 *  - shape: one row string per row, `cols` characters each, known tile characters only
 *  - ids: furniture, spot, room, door and aisle ids are unique; every reference resolves
 *  - purpose: every piece of furniture, team, room, door, aisle and light says what it is for
 *  - bounds: every footprint inside the map; floor furniture on floor tiles, wall pieces on walls
 *  - overlap: no two pieces of furniture share a tile (rugs aside; a wall piece never overlaps
 *    another wall piece)
 *  - doors: every door tile and every tile it needs kept clear is walkable, holds no furniture
 *    (rugs aside) and no seat
 *  - aisles: walkable, no furniture (rugs aside) and no seat; a main aisle is >= 2 tiles wide
 *  - reachability: every spot's approach tile is reachable from the entrance (so every seat is
 *    reachable from every other seat: one connected floor), on the engine's own walk grid
 *  - seats: approach tiles are unique; a chair / bar stool on a seat's tile is anchored where
 *    the seat is; teams' desks are desk spots, their helper seats stool spots; the plate stands
 *    in the team's area; my seat is a desk of a team
 */
import { buildGrid, isWalkable, reachableFrom } from '../pathfinding';
import { TILE, TILE_LEGEND, WALKABLE_TILES, type TileRect } from '../types';
import { worldFromLayout } from './build';
import type { Cell, OfficeLayout } from './schema';

/** furniture that lies flat on the floor (others may stand on it) */
const FLOOR_KINDS: ReadonlySet<string> = new Set(['rug', 'studyRug', 'cables']);
/** chairs and stools: drawn where their seat is (data "x,y") */
const SEAT_FURNITURE: ReadonlySet<string> = new Set(['chair', 'barStool']);

export interface LayoutIssue {
  rule: 'shape' | 'id' | 'purpose' | 'bounds' | 'overlap' | 'door' | 'aisle' | 'reach' | 'seat' | 'team';
  message: string;
}

function cells(r: TileRect): Cell[] {
  const out: Cell[] = [];
  for (let y = r.ty; y < r.ty + r.h; y++) for (let x = r.tx; x < r.tx + r.w; x++) out.push([x, y]);
  return out;
}

export function validateLayout(L: OfficeLayout): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  const add = (rule: LayoutIssue['rule'], message: string): void => void issues.push({ rule, message });
  const tile = (x: number, y: number): string => (x < 0 || y < 0 || x >= L.cols || y >= L.rows ? ' ' : (L.tiles[y]?.[x] ?? ' '));
  const key = (x: number, y: number): number => y * L.cols + x;

  // ---- shape
  if (L.tiles.length !== L.rows) add('shape', `${L.tiles.length} tile rows for ${L.rows} rows`);
  L.tiles.forEach((row, y) => {
    if (row.length !== L.cols) add('shape', `row ${y} has ${row.length} tiles, not ${L.cols}`);
    for (const ch of row) if (!(ch in TILE_LEGEND)) add('shape', `row ${y}: unknown tile '${ch}'`);
  });

  // ---- ids and purposes
  const unique = (what: string, ids: readonly string[]): void => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) add('id', `duplicate ${what} id ${id}`);
      seen.add(id);
    }
  };
  unique('furniture', L.furniture.map((f) => f.id));
  unique('spot', L.spots.map((s) => s.id));
  unique('room', L.rooms.map((r) => r.id));
  unique('door', L.doors.map((d) => d.id));
  unique('aisle', L.aisles.map((a) => a.id));
  const named: [string, { purpose: string }][] = [
    ...L.furniture.map((f): [string, { purpose: string }] => [`furniture ${f.id}`, f]),
    ...L.teams.map((t): [string, { purpose: string }] => [`team ${t.index}`, t]),
    ...L.rooms.map((r): [string, { purpose: string }] => [`room ${r.id}`, r]),
    ...L.doors.map((d): [string, { purpose: string }] => [`door ${d.id}`, d]),
    ...L.aisles.map((a): [string, { purpose: string }] => [`aisle ${a.id}`, a]),
    ...L.ceiling.map((c, i): [string, { purpose: string }] => [`light ${i}`, c])
  ];
  for (const [what, x] of named) if (!x.purpose || !x.purpose.trim()) add('purpose', `${what} has no purpose`);

  const spotById = new Map(L.spots.map((s) => [s.id, s]));
  const furnById = new Map(L.furniture.map((f) => [f.id, f]));

  // ---- bounds, floor / wall placement
  const wallTile = (ch: string): boolean => !WALKABLE_TILES.has(ch);
  const isWallPiece = (f: { tx: number; ty: number; w: number; h: number; block?: boolean }): boolean =>
    f.block === false && cells(f).every(([x, y]) => wallTile(tile(x, y)));
  for (const f of L.furniture) {
    if (f.tx < 0 || f.ty < 0 || f.w < 1 || f.h < 1 || f.tx + f.w > L.cols || f.ty + f.h > L.rows) {
      add('bounds', `${f.id} (${f.tx},${f.ty} ${f.w}x${f.h}) is outside the ${L.cols}x${L.rows} map`);
      continue;
    }
    if (isWallPiece(f)) continue;
    for (const [x, y] of cells(f)) if (wallTile(tile(x, y))) add('bounds', `${f.id} stands on a wall at ${x},${y}`);
  }

  // ---- overlap
  const owner = new Map<number, string>();
  for (const f of L.furniture) {
    if (FLOOR_KINDS.has(f.kind)) continue;
    for (const [x, y] of cells(f)) {
      const k = key(x, y);
      const other = owner.get(k);
      if (other) add('overlap', `${f.id} overlaps ${other} at ${x},${y}`);
      else owner.set(k, f.id);
    }
  }

  // ---- the engine's own walk grid
  const world = (() => {
    try {
      return worldFromLayout(L);
    } catch (err) {
      add('id', err instanceof Error ? err.message : String(err));
      return null;
    }
  })();
  if (!world) return issues;
  const grid = buildGrid(world);
  const seatAt = new Map<number, string>();
  for (const s of L.spots) {
    const k = key(s.tx, s.ty);
    const other = seatAt.get(k);
    if (other) add('seat', `${s.id} shares its approach tile ${s.tx},${s.ty} with ${other}`);
    else seatAt.set(k, s.id);
  }
  /** a tile that must stay clear: walkable, no furniture (rugs aside), no seat */
  const blockedBy = (x: number, y: number, allowSpot?: (id: string) => boolean): string | null => {
    if (!isWalkable(grid, x, y)) return owner.get(key(x, y)) ?? `the '${tile(x, y)}' tile`;
    const f = owner.get(key(x, y));
    if (f) return f;
    const s = seatAt.get(key(x, y));
    if (s && !(allowSpot?.(s) ?? false)) return `seat ${s}`;
    return null;
  };

  // ---- doors
  for (const d of L.doors) {
    if (d.cells.length === 0) add('door', `door ${d.id} has no cells`);
    for (const [x, y] of [...d.cells, ...d.clear]) {
      const b = blockedBy(x, y, (id) => spotById.get(id)?.kind === 'door');
      if (b) add('door', `door ${d.id}: ${x},${y} is blocked by ${b}`);
    }
  }

  // ---- aisles
  for (const a of L.aisles) {
    if (a.main && Math.min(a.w, a.h) < 2) add('aisle', `main aisle ${a.id} is ${Math.min(a.w, a.h)} tile(s) wide (needs 2)`);
    for (const [x, y] of cells(a)) {
      const b = blockedBy(x, y);
      if (b) add('aisle', `aisle ${a.id}: ${x},${y} is blocked by ${b}`);
    }
  }

  // ---- reachability (8 directions, no corner cutting: as the people walk)
  const entrance = spotById.get(L.entrance.spot);
  if (!entrance) add('id', `no entrance spot ${L.entrance.spot}`);
  else {
    const reach = reachableFrom(grid, entrance.tx, entrance.ty);
    for (const s of L.spots) {
      if (!isWalkable(grid, s.tx, s.ty)) add('reach', `${s.id}: approach tile ${s.tx},${s.ty} is not walkable`);
      else if (reach[key(s.tx, s.ty)] !== 1) add('reach', `${s.id} cannot be reached from the entrance`);
      if (s.x < 0 || s.y < 0 || s.x > L.cols * TILE || s.y > L.rows * TILE) add('bounds', `${s.id}: anchor ${s.x},${s.y} is outside the map`);
    }
  }

  // ---- seats and the furniture they sit on
  for (const f of L.furniture) {
    if (!SEAT_FURNITURE.has(f.kind)) continue;
    const s = seatAt.get(key(f.tx, f.ty));
    const sp = s ? spotById.get(s) : undefined;
    if (!sp) {
      add('seat', `${f.id} is a seat nobody can sit on (no spot at ${f.tx},${f.ty})`);
      continue;
    }
    if (f.data !== `${sp.x},${sp.y}`) add('seat', `${f.id} is drawn at ${f.data ?? '?'} but ${sp.id} sits at ${sp.x},${sp.y}`);
  }

  // ---- teams
  const inside = (r: TileRect, x: number, y: number): boolean => x >= r.tx && x < r.tx + r.w && y >= r.ty && y < r.ty + r.h;
  for (const t of L.teams) {
    const block = furnById.get(t.deskBlock);
    if (!block || block.kind !== 'podDesk') add('team', `team ${t.index}: desk block ${t.deskBlock} is not a podDesk`);
    for (const d of t.desks) if (spotById.get(d)?.kind !== 'desk') add('team', `team ${t.index}: ${d} is not a desk spot`);
    for (const d of t.stools) if (spotById.get(d)?.kind !== 'stool') add('team', `team ${t.index}: ${d} is not a helper seat`);
    if (!inside(t.area, Math.floor(t.plate.x / TILE), Math.floor((t.plate.y + 6) / TILE))) add('team', `team ${t.index}: its name plate is outside its area`);
  }
  if (L.mySeat && !L.teams.some((t) => t.desks.includes(L.mySeat!))) add('team', `my seat ${L.mySeat} is not a desk of any team`);
  for (const [pref, ids] of Object.entries(L.breakSpots)) for (const id of ids) if (!spotById.has(id)) add('id', `break spot ${pref}: no spot ${id}`);
  for (const [i, c] of L.ceiling.entries()) for (const id of c.spots ?? []) if (!spotById.has(id)) add('id', `light ${i}: no spot ${id}`);
  if (L.meetingRoom && !L.rooms.some((r) => r.id === L.meetingRoom)) add('id', `no meeting room ${L.meetingRoom}`);
  for (const r of L.rooms) if (r.tx < 0 || r.ty < 0 || r.tx + r.w > L.cols || r.ty + r.h > L.rows) add('bounds', `room ${r.id} is outside the map`);
  for (const [x, y] of L.standingRow ?? []) if (!isWalkable(grid, x, y)) add('bounds', `standing row tile ${x},${y} is not walkable`);
  return issues;
}

/** one line per problem (the dev-start report and test failure messages) */
export function formatLayoutIssues(issues: readonly LayoutIssue[]): string {
  return issues.map((i) => `[${i.rule}] ${i.message}`).join('\n');
}
