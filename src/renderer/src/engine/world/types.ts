/** World (map) data model — pure data, no DOM. */

export const TILE = 16;

export type Facing = 'down' | 'up' | 'left' | 'right';

export type SpotKind =
  | 'door' // elevator / entrance (spawn + despawn)
  | 'desk' // main work seat (pods)
  | 'stool' // intern stool next to a desk
  | 'laptop' // overflow seat (meeting table, counter stools, beanbags)
  | 'stand' // overflow standing spot
  | 'idle' // lounge hang-out spot (coffee, water, books, window…)
  | 'sofa'; // resting seat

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
