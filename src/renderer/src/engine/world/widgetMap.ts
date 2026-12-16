/**
 * The desktop widget "office island": a floating wooden slab with 6 mini desks (two rows of
 * three, everyone facing the viewer), a little elevator door on the right, and (WP8) a lounge
 * for whoever has no desk right now: a loveseat on the left (2 seats) and a coffee spot on the
 * right (1 standing spot). A small board top-left shows today's deliveries.
 *
 * Seating is decided by priority (sim/widgetSeats.ts): desks first, then the lounge, the rest is
 * folded into the "+N" chip.
 */
import { TILE, type FurnitureDef, type SpotDef, type WorldDef } from './types';

const COLS = 12;
const ROWS = 5;

/** world px of the loveseat sprite (top-left) */
export const WIDGET_SOFA = { x: 2, y: 22 } as const;

function buildWidget(): WorldDef {
  const spots: SpotDef[] = [];
  const furniture: FurnitureDef[] = [];
  const deskCols = [3, 6, 9];
  let i = 0;
  for (const row of [1, 4]) {
    for (const tx of deskCols) {
      const x = tx * TILE + 16;
      const y = row * TILE - 2;
      furniture.push({ kind: 'miniDesk', tx, ty: row, w: 2, h: 1, variant: i });
      furniture.push({ kind: 'chair', tx, ty: row - 1, w: 1, h: 1, block: false, facing: 'down', data: `${x},${y}` });
      spots.push({ id: `desk:${i}`, kind: 'desk', tx, ty: row - 1, x, y, facing: 'down', seat: 'deskBehind', pod: 0, desk: i });
      i++;
    }
  }
  // lounge: loveseat (laptop on the lap while working there) + coffee spot by the door
  furniture.push({ kind: 'loveseat', tx: 0, ty: 2, w: 2, h: 1 });
  spots.push(
    { id: 'sofa:0', kind: 'sofa', tx: 0, ty: 3, x: WIDGET_SOFA.x + 9, y: 44, facing: 'down', seat: 'beanbag' },
    { id: 'sofa:1', kind: 'sofa', tx: 1, ty: 3, x: WIDGET_SOFA.x + 25, y: 44, facing: 'down', seat: 'beanbag' },
    { id: 'idle:coffee', kind: 'idle', tx: 11, ty: 4, x: 11 * TILE + 8, y: 4 * TILE + 10, facing: 'down', seat: 'stand', prop: 'coffee' }
  );
  furniture.push(
    { kind: 'miniDoor', tx: 11, ty: 0, w: 1, h: 1, block: false },
    { kind: 'plantSmall', tx: 0, ty: 0, w: 1, h: 1 },
    { kind: 'todayBoard', tx: 1, ty: 0, w: 1, h: 1, block: false }
  );
  spots.push({ id: 'door', kind: 'door', tx: 11, ty: 0, x: 11 * TILE + 8, y: 6, facing: 'down', seat: 'stand' });
  return {
    name: 'widget',
    cols: COLS,
    rows: ROWS,
    tiles: Array.from({ length: ROWS }, () => 'i'.repeat(COLS)),
    furniture,
    spots,
    pods: [],
    doorSpot: 'door',
    doorX: 11 * TILE + 8,
    doorY: 2,
    areas: [],
    breakSpots: { sofa: ['sofa:0', 'sofa:1'], window: [], coffee: ['idle:coffee'], books: [], water: [] },
    meetingRoom: null
  };
}

export const WIDGET_WORLD: WorldDef = buildWidget();
export const WIDGET_MAX_DESKS = 6;
/** (WP8) visible places for agents without a desk: loveseat seats + the coffee spot */
export const WIDGET_LOUNGE_SPOTS = ['sofa:0', 'sofa:1', 'idle:coffee'] as const;
