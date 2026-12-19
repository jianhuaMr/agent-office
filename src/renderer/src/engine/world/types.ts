/** World (map) data model — pure data, no DOM. */
import type { BreakSpot } from '../../../../shared/staff';

export const TILE = 16;

export type Facing = 'down' | 'up' | 'left' | 'right';

export type SpotKind =
  | 'door' // elevator / entrance (spawn + despawn)
  | 'desk' // main work seat (pods)
  | 'stool' // intern stool next to a desk
  | 'laptop' // (WP11) overflow work seat: the hot desk beside the temporary project group
  | 'stand' // overflow standing spot (synthetic, when everything else is full)
  | 'idle' // lounge hang-out spot (coffee, water, books, window…)
  | 'sofa' // resting seat
  | 'meeting'; // (WP11) meeting-room chair: only for real collaboration (WP11b), never overflow

/** how a character is drawn when it occupies the spot */
export type SeatKind =
  | 'deskBehind' // seated behind a desk, facing the viewer (legs hidden, hands on desk)
  | 'deskFront' // seated in front of a desk, back to the viewer
  | 'stool' // small stool, facing the viewer, laptop on lap
  | 'beanbag' // low seat, facing the viewer, laptop on lap
  | 'sofa' // sofa seat, facing the viewer
  | 'stand'; // standing

export type IdleProp = 'coffee' | 'water' | 'books' | 'window' | 'plant' | 'chat';

export interface SpotDef {
  id: string;
  kind: SpotKind;
  /** approach tile — must be walkable; unique per spot */
  tx: number;
  ty: number;
  /** feet / seat anchor in world px */
  x: number;
  y: number;
  facing: Facing;
  seat: SeatKind;
  /** desk / stool: pod index and desk index within the pod (0..3) */
  pod?: number;
  desk?: number;
  /** idle: what the character does there */
  prop?: IdleProp;
}

export interface PodDef {
  index: number;
  /** desk block footprint (tiles) */
  tx: number;
  ty: number;
  /** spot ids of the 4 desks (0 TL, 1 TR, 2 BL, 3 BR) */
  desks: string[];
  stools: string[];
  /** name plate centre (world px) */
  plateX: number;
  plateY: number;
  /** (v0.3.0) a long bench (one row of places) instead of a 2 × 2 pod */
  bench?: boolean;
}

export interface FurnitureDef {
  kind: string;
  /** footprint top-left tile */
  tx: number;
  ty: number;
  /** footprint size in tiles */
  w: number;
  h: number;
  /** blocks walking (default true for floor furniture) */
  block?: boolean;
  variant?: number;
  facing?: Facing;
  /** free-form extra data (e.g. rug colour) */
  data?: string;
}

export interface TileRect {
  tx: number;
  ty: number;
  w: number;
  h: number;
}

/**
 * (WP11) A department's theme props stand in fixed slots at the area's outer edge (never in an
 * aisle); each theme draws its own things into them. Slot footprints are fixed, so the walk grid
 * does not depend on the theme.
 *   tall  : 2×1, a tall piece (shelf, chart screen, easel, cabinets) at the far edge
 *   table : 2×1, a side table with small things on it
 *   small : 1×1, one small thing on the floor
 */
export type PropRole = 'tall' | 'table' | 'small';
export interface PropSlot extends TileRect {
  role: PropRole;
}

/**
 * (WP11) A department area (docs/OFFICE.md §3.3–§3.4): 0 top-left, 1 top-right, 2 bottom-left,
 * 3 bottom-right (permanent), 4 the temporary project group. `DepartmentInfo.area` indexes it.
 */
export interface AreaDef extends TileRect {
  index: number;
  /** pods[pod] holds the 4 desks */
  pod: number;
  /** desk spot ids by desk index 0..3 (0 TL, 1 TR, 2 BL, 3 BR); a person's desk = desks[slot] */
  desks: readonly string[];
  /** name plate centre x / top y (world px) */
  plateX: number;
  plateY: number;
  /** theme prop slots (empty for the temporary group, which has its rolling whiteboard) */
  props: readonly PropSlot[];
  rug: TileRect;
  /** which side the area's outer edge (props) is on */
  outer: 'left' | 'right';
}

export interface WorldDef {
  name: 'office' | 'widget';
  cols: number;
  rows: number;
  /** one string per row; see TILE_LEGEND */
  tiles: readonly string[];
  furniture: readonly FurnitureDef[];
  spots: readonly SpotDef[];
  pods: readonly PodDef[];
  /** id of the door spot */
  doorSpot: string;
  /** world px of the elevator door centre (where characters fade in/out) */
  doorX: number;
  doorY: number;
  /** (WP11) department areas by area index (office: 4 permanent + the temporary group) */
  areas: readonly AreaDef[];
  /** (WP11) idle / sofa spot ids by break preference (`StaffTraits.breakSpot`) */
  breakSpots: Readonly<Record<BreakSpot, readonly string[]>>;
  /** (WP11) the meeting room (its lights follow `setMeetingLights`), or null */
  meetingRoom: TileRect | null;
  /** (v0.3.0) ceiling light pools from the layout table; absent: one per pod (the widget) */
  ceiling?: readonly CeilingLightDef[];
  /** (v0.3.0) the seat reserved for the person using the computer (a desk spot in no area) */
  mySeat?: string;
  /** (v0.3.0) where a colleague who comes to me stands, facing my seat (world px) */
  visitSpots?: readonly { x: number; y: number }[];
  /** (v0.3.0) where synthetic standing desks go first when every seat is taken (tiles) */
  standingRow?: readonly (readonly [number, number])[];
}

/** (v0.3.0) a ceiling light pool (night), world px */
export interface CeilingLightDef {
  x: number;
  y: number;
  r: number;
  a: number;
  /** full only while someone at one of these spots really works (their desk lamp is on); null = always */
  spots: readonly string[] | null;
  /** brightness factor otherwise (default 0: off) */
  idle?: number;
  /** the meeting room's light: on only with `FrameInfo.meetingLights` */
  meeting?: boolean;
}

/** tile characters: walkable floors and blocking walls */
export const WALKABLE_TILES = new Set(['.', 'm', 'l', 't', 'd', 'i']);
export const TILE_LEGEND: Record<string, string> = {
  W: 'wall',
  G: 'glass wall',
  h: 'half wall',
  '.': 'wood floor',
  m: 'meeting carpet',
  l: 'lounge tiles',
  t: 'server floor',
  d: 'door mat',
  i: 'island floor',
  ' ': 'void'
};

export function tileAt(world: WorldDef, tx: number, ty: number): string {
  if (tx < 0 || ty < 0 || tx >= world.cols || ty >= world.rows) return ' ';
  return world.tiles[ty]?.[tx] ?? ' ';
}

export function spotById(world: WorldDef, id: string): SpotDef | undefined {
  return world.spots.find((s) => s.id === id);
}
