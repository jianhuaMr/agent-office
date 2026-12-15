/**
 * The office map (DESIGN §4.2) as data: tile strings + furniture list + named spots.
 *
 *  ┌ entrance/elevator ┬──── open workspace (4 pods × 4 desks) ────┬ meeting room (glass) ┐
 *  │                   │                                           ├──────────────────────┤
 *  ├ server corner     │                                           │ lounge (sofa, coffee)│
 *  └───────────────────┴───────────────────────────────────────────┴──────────────────────┘
 */
import { TILE, type FurnitureDef, type PodDef, type SpotDef, type WorldDef } from './types';

const COLS = 44;
const ROWS = 26;

const rep = (c: string, n: number): string => c.repeat(n);

function buildTiles(): string[] {
  const rows: string[] = [];
  for (let y = 0; y < ROWS; y++) {
    if (y <= 2 || y === ROWS - 1) {
      rows.push(rep('W', COLS));
      continue;
    }
    let left: string;
    if (y === 17) left = rep('h', 6) + rep('.', 21);
    else if (y >= 18) left = rep('t', 6) + rep('.', 21);
    else if (y <= 4) left = '.' + 'ddd' + rep('.', 23);
    else left = rep('.', 27);
    let right: string;
    if (y <= 11) right = (y === 9 || y === 10 ? '.' : 'G') + rep('m', 14);
    else if (y === 12) right = rep('G', 15);
    else right = rep('l', 15);
    rows.push('W' + left + right + 'W');
  }
  return rows;
}

/** pod desk blocks: footprint top-left (tx, ty), 4×2 tiles */
const POD_ORIGINS: readonly [number, number][] = [
  [10, 7],
  [19, 7],
  [10, 17],
  [19, 17]
];

function buildPods(spots: SpotDef[], furniture: FurnitureDef[]): PodDef[] {
  const pods: PodDef[] = [];
  POD_ORIGINS.forEach(([L, T], p) => {
    const desks: string[] = [];
    const stools: string[] = [];
    furniture.push({ kind: 'rug', tx: L - 1, ty: T - 1, w: 6, h: 4, block: false, variant: p });
    furniture.push({ kind: 'podDesk', tx: L, ty: T, w: 4, h: 2, variant: p });
    for (let d = 0; d < 4; d++) {
      const top = d < 2;
      const right = d % 2 === 1;
      const seatX = (L + (right ? 2 : 0)) * TILE + 16;
      const seatY = top ? T * TILE - 2 : (T + 2) * TILE + 6;
      const approachX = right ? L + 3 : L;
      const approachY = top ? T - 1 : T + 2;
      const id = `desk:${p * 4 + d}`;
      desks.push(id);
      spots.push({ id, kind: 'desk', tx: approachX, ty: approachY, x: seatX, y: seatY, facing: top ? 'down' : 'up', seat: top ? 'deskBehind' : 'deskFront', pod: p, desk: d });
      furniture.push({ kind: 'chair', tx: approachX, ty: approachY, w: 1, h: 1, block: false, facing: top ? 'down' : 'up', data: `${seatX},${seatY}` });
      const stoolTx = right ? L + 4 : L - 1;
      const sid = `stool:${p * 4 + d}`;
      stools.push(sid);
      spots.push({
        id: sid,
        kind: 'stool',
        tx: stoolTx,
        ty: approachY,
        x: stoolTx * TILE + 8 + (right ? -2 : 2),
        y: top ? T * TILE + 3 : (T + 2) * TILE + 8,
        facing: 'down',
        seat: 'stool',
        pod: p,
        desk: d
      });
    }
    pods.push({ index: p, tx: L, ty: T, desks, stools, plateX: (L + 2) * TILE, plateY: (T - 1) * TILE - 27 });
  });
  return pods;
}

function buildOffice(): WorldDef {
  const spots: SpotDef[] = [];
  const furniture: FurnitureDef[] = [];

  // ---- back wall decor (rows 0..2 are wall) ----
  furniture.push(
    { kind: 'elevator', tx: 2, ty: 0, w: 3, h: 3, block: false },
    { kind: 'clock', tx: 6, ty: 0, w: 1, h: 3, block: false },
    { kind: 'window', tx: 7, ty: 0, w: 2, h: 3, block: false, variant: 0 },
    { kind: 'window', tx: 11, ty: 0, w: 2, h: 3, block: false, variant: 1 },
    { kind: 'tv', tx: 15, ty: 0, w: 3, h: 3, block: false },
    { kind: 'window', tx: 20, ty: 0, w: 2, h: 3, block: false, variant: 2 },
    { kind: 'window', tx: 24, ty: 0, w: 2, h: 3, block: false, variant: 3 },
    { kind: 'whiteboard', tx: 31, ty: 0, w: 6, h: 3, block: false },
    { kind: 'picture', tx: 39, ty: 0, w: 2, h: 3, block: false }
  );

  // ---- entrance ----
  furniture.push(
    { kind: 'plantTall', tx: 1, ty: 3, w: 1, h: 1 },
    { kind: 'plantBush', tx: 5, ty: 3, w: 1, h: 1 },
    { kind: 'coatRack', tx: 1, ty: 8, w: 1, h: 1 },
    { kind: 'bench', tx: 1, ty: 11, w: 2, h: 1 }
  );

  // ---- pods ----
  const pods = buildPods(spots, furniture);

  // ---- workspace decor ----
  furniture.push(
    { kind: 'plantBush', tx: 8, ty: 13, w: 1, h: 1 },
    { kind: 'plantTall', tx: 26, ty: 3, w: 1, h: 1 },
    { kind: 'printer', tx: 15, ty: 23, w: 2, h: 1 },
    { kind: 'cabinet', tx: 17, ty: 23, w: 1, h: 1 },
    { kind: 'cabinet', tx: 18, ty: 23, w: 1, h: 1 },
    { kind: 'plantSmall', tx: 8, ty: 23, w: 1, h: 1 },
    { kind: 'plantTall', tx: 27, ty: 23, w: 1, h: 1 },
    { kind: 'trash', tx: 14, ty: 23, w: 1, h: 1 },
    { kind: 'plantSmall', tx: 16, ty: 13, w: 1, h: 1 },
    { kind: 'trash', tx: 17, ty: 13, w: 1, h: 1 }
  );

  // ---- server corner ----
  furniture.push(
    { kind: 'serverRack', tx: 1, ty: 18, w: 1, h: 1, variant: 0 },
    { kind: 'serverRack', tx: 2, ty: 18, w: 1, h: 1, variant: 1 },
    { kind: 'serverRack', tx: 3, ty: 18, w: 1, h: 1, variant: 2 },
    { kind: 'serverRack', tx: 4, ty: 18, w: 1, h: 1, variant: 3 },
    { kind: 'crate', tx: 6, ty: 18, w: 1, h: 1 },
    { kind: 'cables', tx: 1, ty: 19, w: 5, h: 2, block: false },
    { kind: 'fan', tx: 1, ty: 23, w: 1, h: 1 }
  );

  // ---- meeting room ----
  furniture.push(
    { kind: 'meetingTable', tx: 32, ty: 6, w: 7, h: 2 },
    { kind: 'plantTall', tx: 42, ty: 3, w: 1, h: 1 },
    { kind: 'plantSmall', tx: 29, ty: 3, w: 1, h: 1 }
  );
  const meetX = [33, 35, 37];
  meetX.forEach((tx, i) => {
    const x = tx * TILE + 8;
    spots.push({ id: `laptop:${i}`, kind: 'laptop', tx, ty: 5, x, y: 6 * TILE - 2, facing: 'down', seat: 'deskBehind' });
    furniture.push({ kind: 'chair', tx, ty: 5, w: 1, h: 1, block: false, facing: 'down', data: `${x},${6 * TILE - 2}` });
  });
  meetX.forEach((tx, i) => {
    const x = tx * TILE + 8;
    spots.push({ id: `laptop:${3 + i}`, kind: 'laptop', tx, ty: 8, x, y: 8 * TILE + 6, facing: 'up', seat: 'deskFront' });
    furniture.push({ kind: 'chair', tx, ty: 8, w: 1, h: 1, block: false, facing: 'up', data: `${x},${8 * TILE + 6}` });
  });

  // ---- lounge ----
  furniture.push(
    { kind: 'bookshelf', tx: 29, ty: 13, w: 2, h: 1 },
    { kind: 'plantBush', tx: 31, ty: 13, w: 1, h: 1 },
    { kind: 'waterCooler', tx: 35, ty: 13, w: 1, h: 1 },
    { kind: 'counter', tx: 37, ty: 13, w: 6, h: 1 },
    { kind: 'rug', tx: 31, ty: 17, w: 7, h: 6, block: false, variant: 9 },
    { kind: 'rug', tx: 5, ty: 13, w: 22, h: 2, block: false, variant: 10 },
    { kind: 'sofa', tx: 33, ty: 19, w: 4, h: 1 },
    { kind: 'coffeeTable', tx: 34, ty: 21, w: 2, h: 1 },
    { kind: 'floorLamp', tx: 32, ty: 19, w: 1, h: 1 },
    { kind: 'plantTall', tx: 37, ty: 19, w: 1, h: 1 },
    { kind: 'beanbag', tx: 40, ty: 19, w: 1, h: 1, block: false, variant: 0 },
    { kind: 'beanbag', tx: 41, ty: 22, w: 1, h: 1, block: false, variant: 1 },
    { kind: 'plantBush', tx: 42, ty: 17, w: 1, h: 1 },
    { kind: 'plantSmall', tx: 29, ty: 24, w: 1, h: 1 },
    { kind: 'plantTall', tx: 42, ty: 24, w: 1, h: 1 }
  );
  for (let ty = 15; ty <= 20; ty++) furniture.push({ kind: 'planter', tx: 28, ty, w: 1, h: 1, variant: ty });

  spots.push(
    { id: 'laptop:6', kind: 'laptop', tx: 38, ty: 14, x: 38 * TILE + 8, y: 14 * TILE + 6, facing: 'up', seat: 'deskFront' },
    { id: 'laptop:7', kind: 'laptop', tx: 39, ty: 14, x: 39 * TILE + 8, y: 14 * TILE + 6, facing: 'up', seat: 'deskFront' },
    { id: 'laptop:8', kind: 'laptop', tx: 40, ty: 19, x: 40 * TILE + 8, y: 19 * TILE + 12, facing: 'down', seat: 'beanbag' },
    { id: 'laptop:9', kind: 'laptop', tx: 41, ty: 22, x: 41 * TILE + 8, y: 22 * TILE + 12, facing: 'down', seat: 'beanbag' }
  );
  furniture.push(
    { kind: 'barStool', tx: 38, ty: 14, w: 1, h: 1, block: false, data: `${38 * TILE + 8},${14 * TILE + 6}` },
    { kind: 'barStool', tx: 39, ty: 14, w: 1, h: 1, block: false, data: `${39 * TILE + 8},${14 * TILE + 6}` }
  );

  // sofa: 3 seats, facing the viewer
  const sofaX0 = 33 * TILE + 2;
  for (let i = 0; i < 3; i++) {
    spots.push({ id: `sofa:${i}`, kind: 'sofa', tx: 33 + i, ty: 20, x: sofaX0 + 6 + 8 + i * 16, y: 19 * TILE + 12, facing: 'down', seat: 'sofa' });
  }

  // idle hang-out spots
  spots.push(
    { id: 'idle:coffee', kind: 'idle', tx: 41, ty: 14, x: 41 * TILE + 8, y: 14 * TILE + 8, facing: 'up', seat: 'stand', prop: 'coffee' },
    { id: 'idle:water', kind: 'idle', tx: 35, ty: 14, x: 35 * TILE + 8, y: 14 * TILE + 8, facing: 'up', seat: 'stand', prop: 'water' },
    { id: 'idle:books', kind: 'idle', tx: 30, ty: 14, x: 30 * TILE + 2, y: 14 * TILE + 8, facing: 'up', seat: 'stand', prop: 'books' },
    { id: 'idle:window0', kind: 'idle', tx: 8, ty: 3, x: 8 * TILE, y: 3 * TILE + 8, facing: 'up', seat: 'stand', prop: 'window' },
    { id: 'idle:window1', kind: 'idle', tx: 21, ty: 3, x: 21 * TILE, y: 3 * TILE + 8, facing: 'up', seat: 'stand', prop: 'window' },
    { id: 'idle:window2', kind: 'idle', tx: 25, ty: 3, x: 25 * TILE, y: 3 * TILE + 8, facing: 'up', seat: 'stand', prop: 'window' },
    { id: 'idle:chat0', kind: 'idle', tx: 38, ty: 17, x: 38 * TILE + 10, y: 17 * TILE + 8, facing: 'right', seat: 'stand', prop: 'chat' },
    { id: 'idle:chat1', kind: 'idle', tx: 39, ty: 17, x: 39 * TILE + 6, y: 17 * TILE + 8, facing: 'left', seat: 'stand', prop: 'chat' }
  );

  // overflow standing spots (beyond desks + laptop seats)
  const standCols = [9, 12, 15, 18, 21, 24];
  standCols.forEach((tx, i) => {
    spots.push({ id: `stand:${i}`, kind: 'stand', tx, ty: 12, x: tx * TILE + 8, y: 12 * TILE + 10, facing: 'down', seat: 'stand' });
  });
  standCols.forEach((tx, i) => {
    spots.push({ id: `stand:${6 + i}`, kind: 'stand', tx, ty: 21, x: tx * TILE + 8, y: 21 * TILE + 12, facing: 'down', seat: 'stand' });
  });

  spots.push({ id: 'door', kind: 'door', tx: 3, ty: 3, x: 3 * TILE + 8, y: 3 * TILE + 4, facing: 'down', seat: 'stand' });

  return {
    name: 'office',
    cols: COLS,
    rows: ROWS,
    tiles: buildTiles(),
    furniture,
    spots,
    pods,
    doorSpot: 'door',
    doorX: 3 * TILE + 8,
    doorY: 3 * TILE - 3
  };
}

export const OFFICE_WORLD: WorldDef = buildOffice();
