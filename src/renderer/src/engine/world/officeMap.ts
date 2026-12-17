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
      if (ACTIVE.servers && x >= SERVER.x0 && x <= SERVER.x1 && y >= SERVER.y0 && y <= SERVER.y1) t = 't';
      else if (y <= 4 && x >= 2 && x <= 4) t = 'd';
      else if (x === 26 && y >= 3 && y <= 8) t = 'G';
      else if (x >= 26 && y === 11) t = 'G';
      else if (x >= MEET.x0 && y >= MEET.y0 && y <= MEET.y1) t = 'm';
      else if (x >= 26 && y >= 12) t = ACTIVE.ref ? '.' : 'l';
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
  /** one long bench (12 × 1 tiles at L,T): four places side by side, their sitters in front */
  bench?: boolean;
}

/** area index → layout. Top areas put their tall prop against the back wall, bottom areas against the front. */
const CLASSIC_AREAS: readonly AreaSpec[] = [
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


/** everything that differs between office layouts (the rest of the map is shared) */
interface Layout {
  areas: readonly AreaSpec[];
  /** hot desks (4 seats each): top-left tile of each */
  hot: readonly (readonly [number, number])[];
  /** the temporary group's rolling whiteboard (null: none) */
  board: readonly [number, number] | null;
  /** the server racks of the old server room */
  servers: boolean;
  /** 'u': three sofas around a table, open to the north */
  lounge: 'classic' | 'u';
  /** idle spots at the back-wall windows (tile x) */
  windows: readonly number[];
  extras: readonly FurnitureDef[];
  /** the reference plan: pantry wall, bar and café tables on the west side, the east side below
   * the meeting room all lounge, the temporary group at one long bench */
  ref?: boolean;
}

const CLASSIC: Layout = {
  areas: CLASSIC_AREAS,
  hot: [
    [4, 19],
    [2, 6],
    [2, 9]
  ],
  board: [6, 12],
  servers: true,
  lounge: 'classic',
  windows: [7, 10, 23],
  extras: [
    { kind: 'plantSmall', tx: 16, ty: 20, w: 1, h: 1 },
    { kind: 'trash', tx: 17, ty: 20, w: 1, h: 1 }
  ]
};

// ---- TEMP (mock-ups, not committed): ?layout=1..4
const grid = (props: (L: number, T: number, outer: 'left' | 'right', p: number) => PropSlot[], tempL = 3): AreaSpec[] => {
  const at = (L: number, T: number, outer: 'left' | 'right', p: number): AreaSpec => ({ L, T, rect: [L - 3, T - 3, 9, 7], outer, props: props(L, T, outer, p) });
  return [at(12, 8, 'left', 0), at(19, 8, 'right', 1), at(12, 14, 'left', 2), at(19, 14, 'right', 3), { L: tempL, T: 14, rect: [tempL - 2, 11, 7, 7], outer: 'left', props: [] }];
};
const sideProp = (role: PropSlot['role']) => (L: number, T: number, outer: 'left' | 'right'): PropSlot[] => [
  { role, tx: outer === 'left' ? L - 3 : L + 5, ty: T + 1, w: 2, h: 1 }
];
const CORNER: FurnitureDef[] = [
  { kind: 'plantTall', tx: 1, ty: 20, w: 1, h: 1 },
  { kind: 'trash', tx: 2, ty: 20, w: 1, h: 1 }
];
const MOCKS: Record<string, Layout> = {
  '1': { areas: grid(() => []), hot: [[1, 6], [1, 9]], board: null, servers: false, lounge: 'u', windows: [7, 10, 23], extras: CORNER },
  '2': { areas: grid(sideProp('tall')), hot: [[1, 6], [1, 9], [3, 18]], board: null, servers: false, lounge: 'u', windows: [7, 10, 23], extras: [{ kind: 'plantTall', tx: 1, ty: 20, w: 1, h: 1 }, { kind: 'trash', tx: 8, ty: 20, w: 1, h: 1 }] },
  '3': { areas: grid(sideProp('table')), hot: [[6, 3], [10, 3], [20, 3]], board: null, servers: false, lounge: 'u', windows: [], extras: [...CORNER, { kind: 'plantBush', tx: 1, ty: 7, w: 1, h: 1 }] },
  '5': {
    areas: [...grid(() => []).slice(0, 4), { L: 12, T: 19, rect: [11, 17, 14, 4], outer: 'left', props: [], bench: true }],
    hot: [],
    board: null,
    servers: false,
    lounge: 'u',
    windows: [7, 10, 23],
    extras: [
      { kind: 'plantBush', tx: 1, ty: 7, w: 1, h: 1 },
      { kind: 'plantTall', tx: 1, ty: 20, w: 1, h: 1 },
      { kind: 'trash', tx: 8, ty: 20, w: 1, h: 1 },
      { kind: 'plantTall', tx: 36, ty: 12, w: 1, h: 1 }
    ],
    ref: true
  },
  '4': { areas: grid(() => []), hot: [[3, 18], [12, 18], [19, 18]], board: null, servers: false, lounge: 'u', windows: [7, 10, 23], extras: [{ kind: 'plantTall', tx: 1, ty: 20, w: 1, h: 1 }, { kind: 'trash', tx: 8, ty: 20, w: 1, h: 1 }, { kind: 'plantBush', tx: 1, ty: 7, w: 1, h: 1 }] }
};
export const LAYOUT_MOCK: string = (() => {
  try {
    return new URLSearchParams((globalThis as { location?: { search: string } }).location?.search ?? '').get('layout') ?? '';
  } catch {
    return '';
  }
})();
const ACTIVE: Layout = MOCKS[LAYOUT_MOCK] ?? CLASSIC;
// ---- /TEMP

function buildAreas(spots: SpotDef[], furniture: FurnitureDef[]): { pods: PodDef[]; areas: AreaDef[] } {
  const pods: PodDef[] = [];
  const areas: AreaDef[] = [];
  ACTIVE.areas.forEach((spec, p) => {
    const { L, T } = spec;
    const desks: string[] = [];
    const stools: string[] = [];
    if (spec.bench) {
      // four places side by side (48 px each); the sitters in front, the interns behind the bench
      furniture.push({ kind: 'podDesk', tx: L, ty: T, w: 12, h: 1, variant: p });
      const stoolX = [6, 48, 144, 186];
      for (let d = 0; d < 4; d++) {
        const seatX = L * TILE + 24 + d * 48;
        const seatY = (T + 1) * TILE + 6;
        const id = `desk:${p * 4 + d}`;
        desks.push(id);
        spots.push({ id, kind: 'desk', tx: L + 1 + d * 3, ty: T + 1, x: seatX, y: seatY, facing: 'up', seat: 'deskFront', pod: p, desk: d });
        furniture.push({ kind: 'chair', tx: L + 1 + d * 3, ty: T + 1, w: 1, h: 1, block: false, facing: 'up', data: `${seatX},${seatY}`, variant: p * 4 + d });
        const sid = `stool:${p * 4 + d}`;
        stools.push(sid);
        const sx = L * TILE + stoolX[d]!;
        spots.push({ id: sid, kind: 'stool', tx: Math.floor(sx / TILE), ty: T - 1, x: sx, y: T * TILE - 2, facing: 'down', seat: 'deskBehind', pod: p, desk: d });
      }
      const plateX = (L + 6) * TILE;
      const plateY = (T - 1) * TILE - 15;
      pods.push({ index: p, tx: L, ty: T, desks, stools, plateX, plateY, bench: true });
      const [rx, ry, rw, rh] = spec.rect;
      areas.push({ index: p, tx: rx, ty: ry, w: rw, h: rh, pod: p, desks, plateX, plateY, props: [], rug: { tx: L, ty: T, w: 0, h: 0 }, outer: spec.outer });
      return;
    }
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
    ...(ACTIVE.ref
      ? ([
          { kind: 'whiteboard', tx: 28, ty: 0, w: 4, h: 3, block: false },
          { kind: 'tv', tx: 33, ty: 0, w: 3, h: 3, block: false }
        ] satisfies FurnitureDef[])
      : ([
          { kind: 'whiteboard', tx: 28, ty: 0, w: 7, h: 3, block: false },
          { kind: 'picture', tx: 35, ty: 0, w: 2, h: 3, block: false },
          // the lounge's window corner looks out of the east wall
          { kind: 'sideWindow', tx: 37, ty: 14, w: 1, h: 4, block: false }
        ] satisfies FurnitureDef[]))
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
  if (ACTIVE.board) furniture.push({ kind: 'rollingBoard', tx: ACTIVE.board[0], ty: ACTIVE.board[1], w: 2, h: 1 });
  // hot desks for people without a desk of their own: one by the temporary group, two more in the
  // lobby (laptop:4..11), so ~16 people work at a table before anyone needs a standing desk
  const HOT = ACTIVE.hot;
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
  if (ACTIVE.ref) {
    // west side: the pantry against its own piece of wall, a bar in front of it (3 hot seats),
    // two café tables below (2 hot seats each)
    furniture.push(
      { kind: 'pantryWall', tx: 1, ty: 9, w: 7, h: 3 },
      { kind: 'counter', tx: 1, ty: 12, w: 5, h: 1 },
      { kind: 'waterCooler', tx: 6, ty: 12, w: 1, h: 1 },
      { kind: 'hotDesk', tx: 1, ty: 14, w: 5, h: 1 }
    );
    const hotSeat = (tx: number, ty: number, x: number, y: number, seat: SpotDef['seat']): void => {
      spots.push({ id: `laptop:${laptop++}`, kind: 'laptop', tx, ty, x, y, facing: seat === 'deskFront' ? 'up' : 'down', seat });
    };
    for (const tx of [1, 3, 5]) {
      const x = tx * TILE + 8;
      const y = 15 * TILE + 6;
      hotSeat(tx, 15, x, y, 'deskFront');
      furniture.push({ kind: 'barStool', tx, ty: 15, w: 1, h: 1, block: false, data: `${x},${y}` });
    }
    for (const [tx, ty] of [
      [2, 18],
      [5, 20]
    ] as const) {
      furniture.push({ kind: 'cafeTable', tx, ty, w: 1, h: 1 });
      hotSeat(tx - 1, ty, (tx - 1) * TILE + 7, ty * TILE + 11, 'stool');
      hotSeat(tx + 1, ty, (tx + 1) * TILE + 9, ty * TILE + 11, 'stool');
    }
  }
  if (ACTIVE.servers) for (let i = 0; i < 3; i++) furniture.push({ kind: 'serverRack', tx: SERVER.x0 + i, ty: SERVER.y0, w: 1, h: 1, variant: i });

  // shared bits in the aisles' corners (never in the way)
  furniture.push(...ACTIVE.extras);

  // ---- meeting room (WP11b meetings only: its chairs are never overflow seats)
  furniture.push(
    { kind: 'meetingTable', tx: ACTIVE.ref ? 28 : 29, ty: 6, w: 7, h: 2 },
    ACTIVE.ref ? { kind: 'bookshelf', tx: 35, ty: 9, w: 2, h: 1 } : { kind: 'plantTall', tx: 36, ty: 3, w: 1, h: 1 },
    { kind: 'plantSmall', tx: 27, ty: 3, w: 1, h: 1 }
  );
  const meetX = ACTIVE.ref ? [29, 31, 33] : [30, 32, 34];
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
  if (!ACTIVE.ref) furniture.push({ kind: 'bookshelf', tx: 27, ty: 12, w: 2, h: 1 }, { kind: 'waterCooler', tx: 30, ty: 12, w: 1, h: 1 }, { kind: 'counter', tx: 32, ty: 12, w: 5, h: 1 });
  const sofaSeats: string[] = [];
  if (ACTIVE.lounge === 'u') {
    // three sofas around the table, open to the north: one walks in past the counter
    furniture.push(
      { kind: 'rug', tx: 28, ty: 15, w: 8, h: 6, block: false, variant: 9 },
      { kind: 'sofaSide', tx: 28, ty: 16, w: 2, h: 3, data: 'e' },
      { kind: 'sofaSide', tx: 34, ty: 16, w: 2, h: 3, data: 'w' },
      { kind: 'sofaBack', tx: 30, ty: 19, w: 4, h: 1 },
      { kind: 'coffeeTable', tx: 31, ty: 17, w: 2, h: 1 },
      { kind: 'floorLamp', tx: 27, ty: 19, w: 1, h: 1 },
      { kind: 'plantBush', tx: 36, ty: 19, w: 1, h: 1 }
    );
    if (!ACTIVE.ref) for (let ty = 14; ty <= 20; ty++) furniture.push({ kind: 'planter', tx: 26, ty, w: 1, h: 1, variant: ty });
    const seat = (x: number, y: number, tx: number, ty: number, facing: 'down' | 'up', kind: SpotDef['seat']): void => {
      const id = `sofa:${sofaSeats.length}`;
      sofaSeats.push(id);
      spots.push({ id, kind: 'sofa', tx, ty, x, y, facing, seat: kind });
    };
    for (let i = 0; i < 3; i++) seat(28 * TILE + 19, (16 + i) * TILE + 10, 30, 16 + i, 'down', 'sofa');
    for (let i = 0; i < 3; i++) seat(34 * TILE + 13, (16 + i) * TILE + 10, 33, 16 + i, 'down', 'sofa');
    for (let i = 0; i < 3; i++) seat(30 * TILE + 2 + 14 + i * 16, 19 * TILE + 5, 30 + i, 18, 'up', 'deskFront');
  } else {
    furniture.push(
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
    sofaSeats.push('sofa:0', 'sofa:1', 'sofa:2', 'sofa:3');
  }

  // idle hang-out spots
  const east = !ACTIVE.ref;
  spots.push(
    ...(east
      ? ([
          { id: 'idle:coffee', kind: 'idle', tx: 36, ty: 13, x: 36 * TILE + 6, y: 13 * TILE + 8, facing: 'up', seat: 'stand', prop: 'coffee' },
          { id: 'idle:water', kind: 'idle', tx: 30, ty: 13, x: 30 * TILE + 8, y: 13 * TILE + 8, facing: 'up', seat: 'stand', prop: 'water' },
          { id: 'idle:books', kind: 'idle', tx: 28, ty: 13, x: 28 * TILE + 2, y: 13 * TILE + 8, facing: 'up', seat: 'stand', prop: 'books' },
          // window corner (east wall) + the back-wall windows
          { id: 'idle:window0', kind: 'idle', tx: 36, ty: 16, x: 36 * TILE + 9, y: 16 * TILE + 8, facing: 'right', seat: 'stand', prop: 'window' },
          { id: 'idle:window1', kind: 'idle', tx: 36, ty: 15, x: 36 * TILE + 9, y: 15 * TILE + 6, facing: 'right', seat: 'stand', prop: 'window' }
        ] satisfies SpotDef[])
      : ([
          // behind the bar, at the machine; at the cooler; at the meeting room's shelf
          { id: 'idle:coffee', kind: 'idle', tx: 4, ty: 13, x: 4 * TILE + 12, y: 13 * TILE + 8, facing: 'up', seat: 'stand', prop: 'coffee' },
          { id: 'idle:water', kind: 'idle', tx: 6, ty: 13, x: 6 * TILE + 8, y: 13 * TILE + 8, facing: 'up', seat: 'stand', prop: 'water' },
          { id: 'idle:books', kind: 'idle', tx: 35, ty: 10, x: 35 * TILE + 14, y: 10 * TILE + 8, facing: 'up', seat: 'stand', prop: 'books' }
        ] satisfies SpotDef[])),
    ...ACTIVE.windows.map((tx, i): SpotDef => ({ id: `idle:window${i + 2}`, kind: 'idle', tx, ty: 3, x: tx === 7 ? 7 * TILE : tx === 10 ? 10 * TILE + 8 : tx * TILE + 4, y: 3 * TILE + 8, facing: 'up', seat: 'stand', prop: 'window' })),
    ...(ACTIVE.lounge === 'u'
      ? ([
          { id: 'idle:chat0', kind: 'idle', tx: 31, ty: 14, x: 31 * TILE + 10, y: 14 * TILE + 8, facing: 'right', seat: 'stand', prop: 'chat' },
          { id: 'idle:chat1', kind: 'idle', tx: 32, ty: 14, x: 32 * TILE + 12, y: 14 * TILE + 8, facing: 'left', seat: 'stand', prop: 'chat' }
        ] satisfies SpotDef[])
      : ([
          { id: 'idle:chat0', kind: 'idle', tx: 34, ty: 16, x: 34 * TILE + 10, y: 16 * TILE + 8, facing: 'right', seat: 'stand', prop: 'chat' },
          { id: 'idle:chat1', kind: 'idle', tx: 35, ty: 17, x: 35 * TILE + 8, y: 17 * TILE + 6, facing: 'up', seat: 'stand', prop: 'chat' }
        ] satisfies SpotDef[]))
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
      sofa: sofaSeats,
      window: [...(ACTIVE.ref ? [] : ['idle:window0', 'idle:window1']), ...ACTIVE.windows.map((_, i) => `idle:window${i + 2}`)],
      coffee: ['idle:coffee'],
      books: ['idle:books'],
      water: ['idle:water']
    },
    meetingRoom: { tx: MEET.x0, ty: MEET.y0, w: MEET.x1 - MEET.x0 + 1, h: MEET.y1 - MEET.y0 + 1 }
  };
}

export const OFFICE_WORLD: WorldDef = buildOffice();
