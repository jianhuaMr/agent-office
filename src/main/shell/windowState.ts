/**
 * Window geometry helpers + `<userData>/window-state.json` persistence. Electron-free.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  bounds?: Rect;
  maximized?: boolean;
  /** the "still running in the tray" hint was shown once */
  closeHintShown?: boolean;
}

/** Native widget size (engine island ≈ 200×100 + room for bubbles), multiplied by the scale. */
export const WIDGET_NATIVE = { width: 210, height: 110 } as const;
export const WIDGET_MARGIN = 16;

export function widgetSize(scale: number): { width: number; height: number } {
  const s = Math.min(3, Math.max(1, Math.round(Number.isFinite(scale) ? scale : 2)));
  return { width: WIDGET_NATIVE.width * s, height: WIDGET_NATIVE.height * s };
}

function isRect(v: unknown): v is Rect {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return ['x', 'y', 'width', 'height'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]));
}

export function readWindowState(file: string): WindowState {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const state: WindowState = {};
    if (isRect(raw.bounds) && raw.bounds.width >= 200 && raw.bounds.height >= 150) {
      state.bounds = {
        x: Math.round(raw.bounds.x),
        y: Math.round(raw.bounds.y),
        width: Math.round(raw.bounds.width),
        height: Math.round(raw.bounds.height)
      };
    }
    if (raw.maximized === true) state.maximized = true;
    if (raw.closeHintShown === true) state.closeHintShown = true;
    return state;
  } catch {
    return {};
  }
}

export function writeWindowState(file: string, state: WindowState): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
  } catch (err) {
    console.warn('[shell] could not save window state:', err instanceof Error ? err.message : err);
  }
}

export function intersectionArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** At least `minVisible`×`minVisible` px of `rect` lie inside one of the areas. */
export function isVisibleOnSomeArea(rect: Rect, areas: readonly Rect[], minVisible = 64): boolean {
  return areas.some((a) => {
    const w = Math.min(rect.x + rect.width, a.x + a.width) - Math.max(rect.x, a.x);
    const h = Math.min(rect.y + rect.height, a.y + a.height) - Math.max(rect.y, a.y);
    return w >= Math.min(minVisible, rect.width) && h >= Math.min(minVisible, rect.height);
  });
}

/** The area overlapping `rect` most, else the one whose centre is nearest. */
export function nearestArea(rect: Rect, areas: readonly Rect[]): Rect | undefined {
  let best: Rect | undefined;
  let bestOverlap = 0;
  for (const a of areas) {
    const o = intersectionArea(rect, a);
    if (o > bestOverlap) {
      bestOverlap = o;
      best = a;
    }
  }
  if (best) return best;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const a of areas) {
    const dx = Math.max(a.x - cx, 0, cx - (a.x + a.width));
    const dy = Math.max(a.y - cy, 0, cy - (a.y + a.height));
    const d = dx * dx + dy * dy;
    if (d < bestDist) {
      bestDist = d;
      best = a;
    }
  }
  return best;
}

/** Moves (and if needed shrinks) `rect` so it lies fully inside `area`. */
export function clampRectToArea(rect: Rect, area: Rect): Rect {
  const width = Math.min(rect.width, area.width);
  const height = Math.min(rect.height, area.height);
  const x = Math.min(Math.max(rect.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(rect.y, area.y), area.y + area.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** Bottom-right corner of the work area. */
export function defaultWidgetBounds(workArea: Rect, size: { width: number; height: number }, margin = WIDGET_MARGIN): Rect {
  return clampRectToArea(
    {
      x: workArea.x + workArea.width - size.width - margin,
      y: workArea.y + workArea.height - size.height - margin,
      width: size.width,
      height: size.height
    },
    workArea
  );
}

/** Widget bounds for the given saved bounds/scale on the current displays. */
export function resolveWidgetBounds(
  saved: Rect | undefined,
  scale: number,
  areas: readonly Rect[],
  primary: Rect
): Rect {
  const size = widgetSize(scale);
  if (!saved) return defaultWidgetBounds(primary, size);
  const rect = { x: saved.x, y: saved.y, ...size };
  const area = nearestArea(rect, areas) ?? primary;
  return clampRectToArea(rect, area);
}

/** Debounce helper (trailing). */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): ((...args: A) => void) & { flush(): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: A | null = null;
  const run = (): void => {
    timer = null;
    const args = lastArgs;
    lastArgs = null;
    if (args) fn(...args);
  };
  const wrapped = (...args: A): void => {
    lastArgs = args;
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, ms);
  };
  wrapped.flush = (): void => {
    if (timer) clearTimeout(timer);
    run();
  };
  wrapped.cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    lastArgs = null;
  };
  return wrapped;
}
