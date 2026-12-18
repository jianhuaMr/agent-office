/**
 * The office map (docs/OFFICE.md §3.2–§3.3) as data: tile strings + furniture list + named spots
 * + department areas. 38 × 22 tiles (was 44 × 26): every area kept, the dead floor removed, so
 * the auto-fit scale — and with it the people — grows by ~16–18 %.
 *
 *     0         8        16 17       25 26        37
 *   0 ┌──────────────── back wall: elevator · windows · info screen ─────────┐
 *   3 │ elevator │ area 0      │ area 1      │ meeting room (glass)         │
 *     │ lobby    │ top-left    │ top-right   │  (lights off when unused)    │
 *  10 │          ├──── main aisle ───────────┤                              │
 *  12 │ temporary│ area 2      │ area 3      ├────── glass ─────────────────┤
 *     │ project  │ bottom-left │ bottom-right│ lounge: shelf · water ·      │
 *     │ group    │             │             │ coffee · sofa · window corner│
 *  19 │ servers · hot desk     │             │                              │
 *       (two more hot desks in the lobby, rows 6 and 9)
 *  21 └──────────────────────────────────────────────────────────────────────┘
 *
 * Areas 0–3 are the permanent department areas (`DepartmentInfo.area`), area 4 the temporary
 * project group. Each has a pod of 4 desks (+ 4 intern stools), a name plate, a rug and (0–3)
 * three theme prop slots at its outer edge.
 */
import { TILE, type AreaDef, type FurnitureDef, type PodDef, type PropSlot, type SpotDef, type WorldDef } from './types';

export const OFFICE_COLS = 38;
export const OFFICE_ROWS = 22;
const COLS = OFFICE_COLS;
const ROWS = OFFICE_ROWS;

const rep = (c: string, n: number): string => c.repeat(n);

/** meeting room: floor cols 27..36, rows 3..10; west glass at col 26 (door rows 9..10); glass row 11 */
const MEET = { x0: 27, x1: 36, y0: 3, y1: 10 } as const;
/** server closet floor (cols 1..3, rows 19..20) */
const SERVER = { x0: 1, x1: 3, y0: 19, y1: 20 } as const;

function buildTiles(): string[] {
  const rows: string[] = [];
  for (let y = 0; y < ROWS; y++) {
    if (y <= 2 || y === ROWS - 1) {
      rows.push(rep('W', COLS));
      continue;
    }
    let row = 'W';
    for (let x = 1; x < COLS - 1; x++) {
      let t = '.';
      if (x >= SERVER.x0 && x <= SERVER.x1 && y >= SERVER.y0 && y <= SERVER.y1) t = 't';
      else if (y <= 4 && x >= 2 && x <= 4) t = 'd';
      else if (x === 26 && y >= 3 && y <= 8) t = 'G';
      else if (x >= 26 && y === 11) t = 'G';
      else if (x >= MEET.x0 && y >= MEET.y0 && y <= MEET.y1) t = 'm';
      else if (x >= 26 && y >= 12) t = 'l';
      row += t;
    }
    rows.push(row + 'W');
  }
  return rows;
}

interface AreaSpec {
  /** pod top-left tile (4 × 2 desk block) */
  L: number;
  T: number;
  rect: [number, number, number, number];
  outer: 'left' | 'right';
  /** prop slots, far edge first */
  props: PropSlot[];
}

/** area index → layout. Top areas put their tall prop against the back wall, bottom areas against the front. */
const AREAS: readonly AreaSpec[] = [
  {
    L: 11,
    T: 6,
    rect: [8, 3, 9, 7],
    outer: 'left',
    props: [
      { role: 'tall', tx: 8, ty: 4, w: 2, h: 1 },
      { role: 'table', tx: 8, ty: 6, w: 2, h: 1 },
      { role: 'small', tx: 8, ty: 8, w: 1, h: 1 }
    ]
  },
  {
    L: 19,
    T: 6,
    rect: [17, 3, 9, 7],
    outer: 'right',
    props: [
      { role: 'tall', tx: 24, ty: 4, w: 2, h: 1 },
      { role: 'table', tx: 24, ty: 6, w: 2, h: 1 },
      { role: 'small', tx: 25, ty: 8, w: 1, h: 1 }
    ]
  },
  {
    L: 11,
    T: 15,
    rect: [8, 12, 9, 8],
    outer: 'left',
    props: [
      { role: 'tall', tx: 8, ty: 18, w: 2, h: 1 },
      { role: 'table', tx: 8, ty: 16, w: 2, h: 1 },
      { role: 'small', tx: 8, ty: 14, w: 1, h: 1 }
    ]
  },
  {
    L: 19,
    T: 15,
    rect: [17, 12, 9, 8],
    outer: 'right',
    props: [
      { role: 'tall', tx: 24, ty: 18, w: 2, h: 1 },
      { role: 'table', tx: 24, ty: 16, w: 2, h: 1 },
      { role: 'small', tx: 25, ty: 14, w: 1, h: 1 }
    ]
  },
  // temporary project group (bottom-left, where the server room was): rolling whiteboard instead of theme props
  { L: 2, T: 15, rect: [1, 12, 7, 7], outer: 'left', props: [] }
];

function buildAreas(spots: SpotDef[], furniture: FurnitureDef[]): { pods: PodDef[]; areas: AreaDef[] } {
  const pods: PodDef[] = [];
  const areas: AreaDef[] = [];
  AREAS.forEach((spec, p) => {
    const { L, T } = spec;
    const desks: string[] = [];
    const stools: string[] = [];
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
      furniture.push({ kind: 'chair', tx: approachX, ty: approachY, w: 1, h: 1, block: false, facing: top ? 'down' : 'up', data: `${seatX},${seatY}`, variant: p * 4 + d });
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
    const plateX = (L + 2) * TILE;
    const plateY = (T - 1) * TILE - 27;
    pods.push({ index: p, tx: L, ty: T, desks, stools, plateX, plateY });
    for (const slot of spec.props) furniture.push({ kind: 'areaProp', tx: slot.tx, ty: slot.ty, w: slot.w, h: slot.h, variant: p, data: slot.role });
    const [rx, ry, rw, rh] = spec.rect;
    areas.push({
      index: p,
      tx: rx,
      ty: ry,
      w: rw,
      h: rh,
      pod: p,
      desks,
      plateX,
      plateY,
      props: spec.props,
      rug: { tx: L - 1, ty: T - 1, w: 6, h: 4 },
      outer: spec.outer
    });
  });
  return { pods, areas };
}

function buildOffice(): WorldDef {
  const spots: SpotDef[] = [];
  const furniture: FurnitureDef[] = [];

  // ---- back wall (rows 0..2): elevator, exit sign, clock, windows, the info screen, the meeting whiteboard
  furniture.push(
    { kind: 'exitSign', tx: 1, ty: 0, w: 1, h: 3, block: false },
    { kind: 'elevator', tx: 2, ty: 0, w: 3, h: 3, block: false },
    { kind: 'clock', tx: 5, ty: 0, w: 1, h: 3, block: false },
    { kind: 'window', tx: 6, ty: 0, w: 2, h: 3, block: false, variant: 0 },
    { kind: 'window', tx: 10, ty: 0, w: 2, h: 3, block: false, variant: 1 },
    { kind: 'window', tx: 12, ty: 0, w: 2, h: 3, block: false, variant: 2 },
    { kind: 'infoScreen', tx: 14, ty: 0, w: 6, h: 3, block: false },
    { kind: 'window', tx: 20, ty: 0, w: 2, h: 3, block: false, variant: 3 },
    { kind: 'window', tx: 22, ty: 0, w: 2, h: 3, block: false, variant: 4 },
    { kind: 'whiteboard', tx: 28, ty: 0, w: 7, h: 3, block: false },
    { kind: 'picture', tx: 35, ty: 0, w: 2, h: 3, block: false },
    // the lounge's window corner looks out of the east wall
    { kind: 'sideWindow', tx: 37, ty: 14, w: 1, h: 4, block: false }
  );

  // ---- lobby
  furniture.push(
    { kind: 'plantTall', tx: 1, ty: 3, w: 1, h: 1 },
    { kind: 'plantBush', tx: 5, ty: 3, w: 1, h: 1 },
    { kind: 'coatRack', tx: 1, ty: 4, w: 1, h: 1 }
  );

  // ---- department areas + the temporary project group
  const { pods, areas } = buildAreas(spots, furniture);

  // temporary group: rolling whiteboard (lists the departments working here), hot desk, server closet
  furniture.push({ kind: 'rollingBoard', tx: 6, ty: 12, w: 2, h: 1 });
  // hot desks for people without a desk of their own: one by the temporary group, two more in the
  // lobby (laptop:4..11), so ~16 people work at a table before anyone needs a standing desk
  const HOT: readonly [number, number][] = [
    [4, 19],
    [2, 6],
    [2, 9]
  ];
  let laptop = 0;
  for (const [hx, hy] of HOT) {
    furniture.push({ kind: 'hotDesk', tx: hx, ty: hy, w: 4, h: 1 });
    for (let i = 0; i < 4; i++) {
      const tx = hx + i;
      const x = tx * TILE + 8;
      const y = (hy + 1) * TILE + 6;
      spots.push({ id: `laptop:${laptop++}`, kind: 'laptop', tx, ty: hy + 1, x, y, facing: 'up', seat: 'deskFront' });
      furniture.push({ kind: 'barStool', tx, ty: hy + 1, w: 1, h: 1, block: false, data: `${x},${y}` });
    }
  }
  for (let i = 0; i < 3; i++) furniture.push({ kind: 'serverRack', tx: SERVER.x0 + i, ty: SERVER.y0, w: 1, h: 1, variant: i });

  // shared bits in the aisles' corners (never in the way)
  furniture.push({ kind: 'plantSmall', tx: 16, ty: 20, w: 1, h: 1 }, { kind: 'trash', tx: 17, ty: 20, w: 1, h: 1 });

  // ---- meeting room (WP11b meetings only: its chairs are never overflow seats)
  furniture.push(
    { kind: 'meetingTable', tx: 29, ty: 6, w: 7, h: 2 },
    { kind: 'plantTall', tx: 36, ty: 3, w: 1, h: 1 },
    { kind: 'plantSmall', tx: 27, ty: 3, w: 1, h: 1 }
  );
  const meetX = [30, 32, 34];
  meetX.forEach((tx, i) => {
    const x = tx * TILE + 8;
    spots.push({ id: `meeting:${i}`, kind: 'meeting', tx, ty: 5, x, y: 6 * TILE - 2, facing: 'down', seat: 'deskBehind' });
    furniture.push({ kind: 'chair', tx, ty: 5, w: 1, h: 1, block: false, facing: 'down', data: `${x},${6 * TILE - 2}` });
  });
  meetX.forEach((tx, i) => {
    const x = tx * TILE + 8;
    spots.push({ id: `meeting:${3 + i}`, kind: 'meeting', tx, ty: 8, x, y: 8 * TILE + 6, facing: 'up', seat: 'deskFront' });
    furniture.push({ kind: 'chair', tx, ty: 8, w: 1, h: 1, block: false, facing: 'up', data: `${x},${8 * TILE + 6}` });
  });

  // ---- lounge
  furniture.push(
    { kind: 'bookshelf', tx: 27, ty: 12, w: 2, h: 1 },
    { kind: 'waterCooler', tx: 30, ty: 12, w: 1, h: 1 },
    { kind: 'counter', tx: 32, ty: 12, w: 5, h: 1 },
    { kind: 'rug', tx: 27, ty: 16, w: 6, h: 5, block: false, variant: 9 },
    { kind: 'sofa', tx: 28, ty: 17, w: 4, h: 1 },
    { kind: 'coffeeTable', tx: 29, ty: 19, w: 2, h: 1 },
    { kind: 'floorLamp', tx: 27, ty: 17, w: 1, h: 1 },
    { kind: 'beanbag', tx: 33, ty: 19, w: 1, h: 1, block: false, variant: 0 },
    { kind: 'highTable', tx: 35, ty: 16, w: 1, h: 1 },
    { kind: 'plantBush', tx: 36, ty: 19, w: 1, h: 1 },
    { kind: 'plantSmall', tx: 36, ty: 18, w: 1, h: 1 }
  );
  for (let ty = 14; ty <= 17; ty++) furniture.push({ kind: 'planter', tx: 26, ty, w: 1, h: 1, variant: ty });

  // sofa: 3 seats facing the viewer, + the beanbag
  const sofaX0 = 28 * TILE + 2;
  for (let i = 0; i < 3; i++) {
    spots.push({ id: `sofa:${i}`, kind: 'sofa', tx: 28 + i, ty: 18, x: sofaX0 + 6 + 8 + i * 16, y: 17 * TILE + 12, facing: 'down', seat: 'sofa' });
  }
  spots.push({ id: 'sofa:3', kind: 'sofa', tx: 33, ty: 19, x: 33 * TILE + 8, y: 19 * TILE + 12, facing: 'down', seat: 'beanbag' });

  // idle hang-out spots
  spots.push(
    { id: 'idle:coffee', kind: 'idle', tx: 36, ty: 13, x: 36 * TILE + 6, y: 13 * TILE + 8, facing: 'up', seat: 'stand', prop: 'coffee' },
    { id: 'idle:water', kind: 'idle', tx: 30, ty: 13, x: 30 * TILE + 8, y: 13 * TILE + 8, facing: 'up', seat: 'stand', prop: 'water' },
    { id: 'idle:books', kind: 'idle', tx: 28, ty: 13, x: 28 * TILE + 2, y: 13 * TILE + 8, facing: 'up', seat: 'stand', prop: 'books' },
    // window corner (east wall) + the back-wall windows
    { id: 'idle:window0', kind: 'idle', tx: 36, ty: 16, x: 36 * TILE + 9, y: 16 * TILE + 8, facing: 'right', seat: 'stand', prop: 'window' },
    { id: 'idle:window1', kind: 'idle', tx: 36, ty: 15, x: 36 * TILE + 9, y: 15 * TILE + 6, facing: 'right', seat: 'stand', prop: 'window' },
    { id: 'idle:window2', kind: 'idle', tx: 7, ty: 3, x: 7 * TILE, y: 3 * TILE + 8, facing: 'up', seat: 'stand', prop: 'window' },
    { id: 'idle:window3', kind: 'idle', tx: 10, ty: 3, x: 10 * TILE + 8, y: 3 * TILE + 8, facing: 'up', seat: 'stand', prop: 'window' },
    { id: 'idle:window4', kind: 'idle', tx: 23, ty: 3, x: 23 * TILE + 4, y: 3 * TILE + 8, facing: 'up', seat: 'stand', prop: 'window' },
    { id: 'idle:chat0', kind: 'idle', tx: 34, ty: 16, x: 34 * TILE + 10, y: 16 * TILE + 8, facing: 'right', seat: 'stand', prop: 'chat' },
    { id: 'idle:chat1', kind: 'idle', tx: 35, ty: 17, x: 35 * TILE + 8, y: 17 * TILE + 6, facing: 'up', seat: 'stand', prop: 'chat' }
  );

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
    doorY: 3 * TILE - 3,
    areas,
    breakSpots: {
      sofa: ['sofa:0', 'sofa:1', 'sofa:2', 'sofa:3'],
      window: ['idle:window0', 'idle:window1', 'idle:window2', 'idle:window3', 'idle:window4'],
      coffee: ['idle:coffee'],
      books: ['idle:books'],
      water: ['idle:water']
    },
    meetingRoom: { tx: MEET.x0, ty: MEET.y0, w: MEET.x1 - MEET.x0 + 1, h: MEET.y1 - MEET.y0 + 1 }
  };
}

export const OFFICE_WORLD: WorldDef = buildOffice();
