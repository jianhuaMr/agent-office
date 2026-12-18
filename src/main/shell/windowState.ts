/**
 * Window geometry helpers + `<userData>/window-state.json` persistence. Electron-free.
 *
 * Widget placement (docs/WIDGET.md §2, §8): the widget is stored as "display id + anchored
 * corner + offset" (`WidgetPlacement`), not absolute bounds, because its size changes with the
 * form and content: it always grows / shrinks away from the anchored corner, so it never jumps.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WidgetAnchor, WidgetForm, WidgetPlacement } from '@shared/types';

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

/**
 * Native size of the mini-office form (engine island + bubbles + the 14px caption strip),
 * multiplied by the scale. Must match the engine's widget scene (WP8b).
 */
export const WIDGET_NATIVE = { width: 210, height: 124 } as const;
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

/** The main window's minimum size (its BrowserWindow minWidth / minHeight). */
export const MAIN_MIN_SIZE = { width: 960, height: 600 } as const;

/**
 * Where the main window should be, given the displays' work areas:
 *  - on no display → moved (and if needed shrunk) onto the primary work area;
 *  - larger than the work area it is on (left on a larger display, or its display became
 *    smaller, e.g. a tablet used as a second display) → shrunk and moved into that area;
 *  - otherwise unchanged (a window the user left hanging over an edge stays there).
 */
export function fitMainWindow(rect: Rect, areas: readonly Rect[], primary: Rect): Rect {
  if (!isVisibleOnSomeArea(rect, areas)) return clampRectToArea(rect, primary);
  const area = nearestArea(rect, areas) ?? primary;
  return rect.width > area.width || rect.height > area.height ? clampRectToArea(rect, area) : rect;
}

/**
 * Displays changing (added / removed / metrics): what happens to the main window at once. Only
 * the rescue: a window on no display goes onto the primary work area. Shrinking a window that is
 * larger than its display waits until the displays have been quiet for `DISPLAY_SETTLE_MS`
 * (`fitMainWindow` then): while waking from sleep or while a display connects, a display can report
 * a smaller mode or work area for a moment, and shrinking (and saving) at once would lose the
 * window's size for good.
 */
export function rescueMainWindow(rect: Rect, areas: readonly Rect[], primary: Rect): Rect {
  return isVisibleOnSomeArea(rect, areas) ? rect : clampRectToArea(rect, primary);
}

/** A display that connects sends several events and its work area settles late (ms). */
export const DISPLAY_SETTLE_MS = 1500;

/**
 * Bounds the main window opens with: the saved bounds while they are still on a display (made
 * to fit it, `fitMainWindow`), else a default size (no position: centred) from the primary work
 * area, between the minimum size and 1440x900.
 */
export function initialMainBounds(
  saved: Rect | undefined,
  areas: readonly Rect[],
  primary: Rect
): { x?: number; y?: number; width: number; height: number } {
  if (saved && isVisibleOnSomeArea(saved, areas)) return fitMainWindow(saved, areas, primary);
  return {
    width: Math.min(1440, Math.max(MAIN_MIN_SIZE.width, primary.width - 80)),
    height: Math.min(900, Math.max(MAIN_MIN_SIZE.height, primary.height - 80))
  };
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

/* ------------------------------------------------------------------ widget placement (WP8) */

export interface DisplayArea {
  id: number;
  workArea: Rect;
}

/** Edge / corner snap distance in CSS px (drag end). */
export const SNAP_PX = 12;

export interface Size {
  width: number;
  height: number;
}

const isRight = (a: WidgetAnchor): boolean => a.endsWith('right');
const isBottom = (a: WidgetAnchor): boolean => a.startsWith('bottom');

/** The corner of `area` whose quadrant holds the centre of `rect`. */
export function anchorOf(rect: Rect, area: Rect): WidgetAnchor {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const right = cx >= area.x + area.width / 2;
  const bottom = cy >= area.y + area.height / 2;
  return `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}`;
}

/** Placement of `rect` on `display`, measured from `anchor` (default: the nearest corner). */
export function placementFromRect(rect: Rect, display: DisplayArea, anchor: WidgetAnchor = anchorOf(rect, display.workArea)): WidgetPlacement {
  const a = display.workArea;
  const offsetX = isRight(anchor) ? a.x + a.width - (rect.x + rect.width) : rect.x - a.x;
  const offsetY = isBottom(anchor) ? a.y + a.height - (rect.y + rect.height) : rect.y - a.y;
  return { displayId: display.id, anchor, offsetX: Math.round(offsetX), offsetY: Math.round(offsetY) };
}

/** Window rect for a placement and a window size inside `area` (clamped to it). */
export function rectFromPlacement(p: Pick<WidgetPlacement, 'anchor' | 'offsetX' | 'offsetY'>, size: Size, area: Rect): Rect {
  const x = isRight(p.anchor) ? area.x + area.width - p.offsetX - size.width : area.x + p.offsetX;
  const y = isBottom(p.anchor) ? area.y + area.height - p.offsetY - size.height : area.y + p.offsetY;
  return clampRectToArea({ x, y, width: size.width, height: size.height }, area);
}

/**
 * The display a placement lives on: its own display when connected, otherwise the primary one
 * (same corner + offset there; the stored placement is kept, so the widget goes back when the
 * display returns).
 */
export function displayForPlacement(
  p: Pick<WidgetPlacement, 'displayId'> | undefined,
  displays: readonly DisplayArea[],
  primaryId: number
): { display: DisplayArea; fallback: boolean } {
  const own = p?.displayId !== undefined ? displays.find((d) => d.id === p.displayId) : undefined;
  if (own) return { display: own, fallback: false };
  const primary = displays.find((d) => d.id === primaryId) ?? displays[0];
  if (!primary) return { display: { id: primaryId, workArea: { x: 0, y: 0, width: 1280, height: 800 } }, fallback: true };
  return { display: primary, fallback: p?.displayId !== undefined };
}

/** The display overlapping `rect` most (else the nearest), for a rect the user dragged. */
export function displayForRect(rect: Rect, displays: readonly DisplayArea[]): DisplayArea | undefined {
  const area = nearestArea(
    rect,
    displays.map((d) => d.workArea)
  );
  return displays.find((d) => d.workArea === area);
}

/** Snap a rect to the work-area edges it is within `threshold` px of (and keep it inside). */
export function snapToEdges(rect: Rect, area: Rect, threshold = SNAP_PX): Rect {
  const r = clampRectToArea(rect, area);
  let { x, y } = r;
  if (x - area.x <= threshold) x = area.x;
  else if (area.x + area.width - (x + r.width) <= threshold) x = area.x + area.width - r.width;
  if (y - area.y <= threshold) y = area.y;
  else if (area.y + area.height - (y + r.height) <= threshold) y = area.y + area.height - r.height;
  return { x, y, width: r.width, height: r.height };
}

/** Resize `rect` to `size` keeping its `anchor` corner fixed, clamped to `area`. */
export function resizeAnchored(rect: Rect, size: Size, anchor: WidgetAnchor, area: Rect): Rect {
  const width = Math.round(size.width);
  const height = Math.round(size.height);
  const x = isRight(anchor) ? rect.x + rect.width - width : rect.x;
  const y = isBottom(anchor) ? rect.y + rect.height - height : rect.y;
  return clampRectToArea({ x, y, width, height }, area);
}

/** A renderer-reported widget size, sanitized (finite, at least 24 px, at most the work area). */
export function sanitizeWidgetSize(width: unknown, height: unknown, area: Rect): Size | null {
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width <= 0 || height <= 0 || width > 10_000 || height > 10_000) return null;
  return {
    width: Math.min(area.width, Math.max(24, Math.ceil(width))),
    height: Math.min(area.height, Math.max(24, Math.ceil(height)))
  };
}

/** Size used before the renderer reports its content size (it does right after loading). */
export function initialWidgetSize(form: WidgetForm, scale: number): Size {
  if (form === 'office') return widgetSize(scale);
  if (form === 'pill') return { width: 200, height: 36 };
  return { width: 240, height: 92 };
}

/**
 * First enable (`placed === false`, docs/WIDGET.md §8): with several displays the mini office in
 * the bottom-right corner of a secondary display; with one display the roster in the
 * bottom-right corner of the primary display (above the taskbar: work area). (v0.3.0) Never the
 * display the board is shown on (`avoidId`, docs/BOARD.md): the board would cover it.
 */
export function firstPlacement(
  displays: readonly DisplayArea[],
  primaryId: number,
  avoidId?: number
): { placement: WidgetPlacement; form: WidgetForm } {
  const secondary = displays.find((d) => d.id !== primaryId && d.id !== avoidId);
  const target = secondary ?? displayForPlacement(undefined, displays, primaryId).display;
  return {
    placement: { displayId: target.id, anchor: 'bottom-right', offsetX: WIDGET_MARGIN, offsetY: WIDGET_MARGIN },
    form: secondary ? 'office' : 'roster'
  };
}

/** Legacy (<= 0.1.5) absolute bounds -> placement on the display they are on. */
export function migrateLegacyBounds(bounds: Rect, displays: readonly DisplayArea[], primaryId: number): WidgetPlacement {
  const display = displayForRect(bounds, displays) ?? displayForPlacement(undefined, displays, primaryId).display;
  return placementFromRect(clampRectToArea(bounds, display.workArea), display);
}

export interface WidgetPlacementInput {
  placed: boolean;
  form: WidgetForm;
  placement?: WidgetPlacement;
  bounds?: Rect;
}

/**
 * Where the widget goes when it opens. `patch` is what should be persisted (first enable or a
 * legacy migration), undefined when the stored placement is used as is.
 */
export function resolvePlacement(
  w: WidgetPlacementInput,
  displays: readonly DisplayArea[],
  primaryId: number,
  /** (v0.3.0) the board's display: a first placement does not pick it */
  avoidId?: number
): { placement: WidgetPlacement; form: WidgetForm; patch?: { placed: true; placement: WidgetPlacement; form?: WidgetForm } } {
  if (w.placement) {
    if (w.placed) return { placement: w.placement, form: w.form };
    return { placement: w.placement, form: w.form, patch: { placed: true, placement: w.placement } };
  }
  if (w.bounds) {
    // upgraded from a version with the office-only widget: keep its spot and form
    const placement = migrateLegacyBounds(w.bounds, displays, primaryId);
    return { placement, form: w.form, patch: { placed: true, placement } };
  }
  if (w.placed) {
    const placement = { ...firstPlacement(displays, primaryId, avoidId).placement };
    return { placement, form: w.form, patch: { placed: true, placement } };
  }
  const first = firstPlacement(displays, primaryId, avoidId);
  return { placement: first.placement, form: first.form, patch: { placed: true, placement: first.placement, form: first.form } };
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
