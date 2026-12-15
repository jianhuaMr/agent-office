/**
 * The desktop widget "office island": a floating wooden slab with up to 6 mini desks
 * (two rows of three, everyone facing the viewer) and a tiny door on the right (the UI puts
 * its status chip in the top-left corner).
 */
import { TILE, type FurnitureDef, type SpotDef, type WorldDef } from './types';

const COLS = 12;
const ROWS = 5;

function buildWidget(): WorldDef {
  const spots: SpotDef[] = [];
  const furniture: FurnitureDef[] = [];
  const deskCols = [3, 6, 9];
  let i = 0;
  for (const row of [1, 3]) {
    for (const tx of deskCols) {
      const x = tx * TILE + 16;
      const y = row * TILE - 2;
      furniture.push({ kind: 'miniDesk', tx, ty: row, w: 2, h: 1, variant: i });
      furniture.push({ kind: 'chair', tx, ty: row - 1, w: 1, h: 1, block: false, facing: 'down', data: `${x},${y}` });
      spots.push({ id: `desk:${i}`, kind: 'desk', tx, ty: row - 1, x, y, facing: 'down', seat: 'deskBehind', pod: 0, desk: i });
      i++;
    }
  }
  furniture.push(
    { kind: 'miniDoor', tx: 11, ty: 0, w: 1, h: 1, block: false },
    { kind: 'plantSmall', tx: 0, ty: 0, w: 1, h: 1 },
    { kind: 'plantBush', tx: 11, ty: 4, w: 1, h: 1 }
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
    doorY: 2
  };
}

export const WIDGET_WORLD: WorldDef = buildWidget();
export const WIDGET_MAX_DESKS = 6;
