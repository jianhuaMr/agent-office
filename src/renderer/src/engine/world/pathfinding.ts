/** Walkability grid + A* (8-directional, no corner cutting). Pure. */
import { TILE, WALKABLE_TILES, type WorldDef } from './types';

export interface Grid {
  cols: number;
  rows: number;
  /** 1 = walkable */
  walk: Uint8Array;
}

export function buildGrid(world: WorldDef): Grid {
  const { cols, rows } = world;
  const walk = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    const row = world.tiles[y] ?? '';
    for (let x = 0; x < cols; x++) walk[y * cols + x] = WALKABLE_TILES.has(row[x] ?? ' ') ? 1 : 0;
  }
  for (const f of world.furniture) {
    if (f.block === false) continue;
    for (let y = f.ty; y < f.ty + f.h; y++) {
      for (let x = f.tx; x < f.tx + f.w; x++) {
        if (x >= 0 && y >= 0 && x < cols && y < rows) walk[y * cols + x] = 0;
      }
    }
  }
  return { cols, rows, walk };
}

export function isWalkable(g: Grid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < g.cols && y < g.rows && g.walk[y * g.cols + x] === 1;
}

export function tileOfPx(px: number): number {
  return Math.floor(px / TILE);
}

const SQRT2 = Math.SQRT2;
const DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, SQRT2],
  [1, -1, SQRT2],
  [-1, 1, SQRT2],
  [-1, -1, SQRT2]
];

export interface PathOptions {
  /** allow diagonal steps (never through blocked corners). default true */
  diagonal?: boolean;
  /** extra cost for entering a tile (e.g. tiles where someone sits). */
  extraCost?: (index: number) => number;
}

/**
 * A* from (sx,sy) to (tx,ty). Returns the list of tile indices from the start (inclusive)
 * to the target (inclusive), or null when unreachable. Start may be non-walkable (we only
 * require the target and intermediate tiles to be walkable).
 */
export function findPath(g: Grid, sx: number, sy: number, tx: number, ty: number, opts: PathOptions = {}): number[] | null {
  const { cols, rows } = g;
  if (sx < 0 || sy < 0 || sx >= cols || sy >= rows) return null;
  if (!isWalkable(g, tx, ty)) return null;
  const start = sy * cols + sx;
  const goal = ty * cols + tx;
  if (start === goal) return [start];
  const n = cols * rows;
  const gScore = new Float64Array(n).fill(Infinity);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  // binary heap of (f, index)
  const heapIdx: number[] = [];
  const heapF: number[] = [];
  const push = (i: number, f: number): void => {
    let k = heapIdx.length;
    heapIdx.push(i);
    heapF.push(f);
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heapF[p]! <= f) break;
      heapIdx[k] = heapIdx[p]!;
      heapF[k] = heapF[p]!;
      k = p;
    }
    heapIdx[k] = i;
    heapF[k] = f;
  };
  const pop = (): number => {
    const top = heapIdx[0]!;
    const lastI = heapIdx.pop()!;
    const lastF = heapF.pop()!;
    const len = heapIdx.length;
    if (len > 0) {
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        if (l >= len) break;
        const r = l + 1;
        const c = r < len && heapF[r]! < heapF[l]! ? r : l;
        if (heapF[c]! >= lastF) break;
        heapIdx[k] = heapIdx[c]!;
        heapF[k] = heapF[c]!;
        k = c;
      }
      heapIdx[k] = lastI;
      heapF[k] = lastF;
    }
    return top;
  };
  const h = (i: number): number => {
    const dx = Math.abs((i % cols) - tx);
    const dy = Math.abs(Math.floor(i / cols) - ty);
    return Math.max(dx, dy) + (SQRT2 - 1) * Math.min(dx, dy);
  };
  const diagonal = opts.diagonal !== false;
  gScore[start] = 0;
  push(start, h(start));
  while (heapIdx.length > 0) {
    const cur = pop();
    if (cur === goal) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cx = cur % cols;
    const cy = Math.floor(cur / cols);
    for (let d = 0; d < (diagonal ? 8 : 4); d++) {
      const [dx, dy, cost] = DIRS[d]!;
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isWalkable(g, nx, ny)) continue;
      if (dx !== 0 && dy !== 0 && (!isWalkable(g, cx + dx, cy) || !isWalkable(g, cx, cy + dy))) continue;
      const ni = ny * cols + nx;
      if (closed[ni]) continue;
      const ng = gScore[cur]! + cost + (opts.extraCost ? opts.extraCost(ni) : 0);
      if (ng < gScore[ni]!) {
        gScore[ni] = ng;
        came[ni] = cur;
        push(ni, ng + h(ni));
      }
    }
  }
  if (came[goal] === -1) return null;
  const out: number[] = [];
  for (let i = goal; i !== -1; i = came[i]!) {
    out.push(i);
    if (i === start) break;
  }
  out.reverse();
  return out[0] === start ? out : null;
}

/** BFS reachability set from a tile (for validation). */
export function reachableFrom(g: Grid, sx: number, sy: number): Uint8Array {
  const seen = new Uint8Array(g.cols * g.rows);
  const q: number[] = [sy * g.cols + sx];
  seen[q[0]!] = 1;
  while (q.length) {
    const i = q.shift()!;
    const x = i % g.cols;
    const y = Math.floor(i / g.cols);
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1]
    ] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (!isWalkable(g, nx, ny)) continue;
      const ni = ny * g.cols + nx;
      if (seen[ni]) continue;
      seen[ni] = 1;
      q.push(ni);
    }
  }
  return seen;
}
