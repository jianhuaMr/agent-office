/**
 * The floor plan as data (docs/OFFICE.md §3.7): one typed table holds every tile, piece of
 * furniture, seat, team cluster, room, door, aisle, rest / reading spot and ceiling light. The
 * engine builds its `WorldDef` from it (`build.ts`); `validate.ts` checks it (unit tests, and at
 * engine start in development). Moving furniture means editing the table, not code.
 *
 * Coordinates: tiles (`tx`, `ty`, 16 world px each) for footprints and approach tiles; world px
 * (`x`, `y`) for seat anchors, name plates and lights.
 */
import type { BreakSpot } from '../../../../../shared/staff';
import type { FurnitureDef, SpotDef, TileRect } from '../types';

/** a tile: [tx, ty] */
export type Cell = readonly [number, number];

/**
 * One piece of furniture. `purpose` says why it is in the room (the product rule "every piece of
 * furniture must justify itself"): what it is for, or which seat / light / sign it serves.
 */
export interface LayoutItem extends FurnitureDef {
  /** unique in the table */
  id: string;
  purpose: string;
}

/** a named part of the floor (informational, and the meeting room's rectangle) */
export interface LayoutRoom extends TileRect {
  id: string;
  purpose: string;
}

/**
 * A door or doorway. `cells` are the opening itself; `clear` the tiles that must stay free on
 * both sides so the opening can be used. Neither may hold furniture (rugs aside) or a seat.
 */
export interface LayoutDoor {
  id: string;
  kind: 'entrance' | 'room' | 'emergency';
  cells: readonly Cell[];
  clear: readonly Cell[];
  purpose: string;
}

/**
 * A walkway. A `main` aisle must be at least 2 tiles wide across its run (min(w, h) >= 2); every
 * aisle must be walkable floor with no furniture (rugs aside) and no seat in it.
 */
export interface LayoutAisle extends TileRect {
  id: string;
  main: boolean;
  purpose: string;
}

/**
 * A team cluster: a pod of desks (or a bench) and the department area around it. Its desk block
 * is a furniture item (`deskBlock`); its desks and helper seats are spots of the table; its theme
 * prop slots are the `areaProp` items whose `variant` is this team's index.
 */
export interface LayoutTeam {
  /** `DepartmentInfo.area`: 0..3 permanent areas, 4 the temporary project group */
  index: number;
  /** id of the `podDesk` furniture item */
  deskBlock: string;
  /** a long bench (one row of places) instead of a 2 × 2 pod */
  bench?: boolean;
  /** desk spot ids by desk index (pod: 0 TL, 1 TR, 2 BL, 3 BR; bench: west to east) */
  desks: readonly string[];
  /** helper seats (stool spots) */
  stools: readonly string[];
  /** the department area (where the plate, the desks and the props are) */
  area: TileRect;
  rug: TileRect;
  /** name plate centre x / top y (world px) */
  plate: { x: number; y: number };
  /** which side the theme props stand on */
  outer: 'left' | 'right';
  purpose: string;
}

/**
 * A ceiling light pool (night). `spots`: lit only while one of these is occupied (null: always);
 * `team`: shorthand for the desks and helper seats of that team.
 */
export interface LayoutLight {
  x: number;
  y: number;
  r: number;
  a: number;
  spots?: readonly string[] | null;
  team?: number;
  /** brightness factor while none of the spots is occupied (default 0: off) */
  idle?: number;
  /** on only while the meeting room's lights are on */
  meeting?: boolean;
  purpose: string;
}

export interface OfficeLayout {
  name: 'office';
  cols: number;
  rows: number;
  /** one string per row, one character per tile (`TILE_LEGEND`) */
  tiles: readonly string[];
  /** the elevator spot (spawn / despawn) and the elevator door's centre (world px) */
  entrance: { spot: string; doorX: number; doorY: number };
  rooms: readonly LayoutRoom[];
  doors: readonly LayoutDoor[];
  aisles: readonly LayoutAisle[];
  /** in drawing order (sorting by depth keeps this order among equals) */
  furniture: readonly LayoutItem[];
  /** every seat and spot (desks, helper seats, hot seats, meeting chairs, sofas, idle spots, door) */
  spots: readonly SpotDef[];
  teams: readonly LayoutTeam[];
  breakSpots: Readonly<Record<BreakSpot, readonly string[]>>;
  /** id of the room the meeting lights follow */
  meetingRoom: string | null;
  ceiling: readonly LayoutLight[];
  /**
   * The seat reserved for the person using the computer ("my" seat): an ordinary desk of a team,
   * the same furniture as the others, never handed to a colleague (not in its area's desks).
   */
  mySeat?: string;
  /** where a colleague who comes to me stands, facing my seat (world px) */
  visitSpots?: readonly { x: number; y: number }[];
  /** where synthetic standing desks go first when every seat is taken (tiles) */
  standingRow?: readonly Cell[];
}
