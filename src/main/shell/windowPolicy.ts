/**
 * Pure window-behaviour decisions of the desktop shell (no Electron imports, unit-tested in
 * tests/unit/shell/windowPolicy.test.ts). windows.ts and index.ts apply them.
 */
import type { Rect } from './windowState';

export interface Point {
  x: number;
  y: number;
}

function contains(area: Rect, p: Point): boolean {
  return p.x >= area.x && p.x < area.x + area.width && p.y >= area.y && p.y < area.y + area.height;
}

function distanceSq(area: Rect, p: Point): number {
  const dx = p.x < area.x ? area.x - p.x : p.x >= area.x + area.width ? p.x - (area.x + area.width - 1) : 0;
  const dy = p.y < area.y ? area.y - p.y : p.y >= area.y + area.height ? p.y - (area.y + area.height - 1) : 0;
  return dx * dx + dy * dy;
}

/**
 * Work area a dragged widget is kept inside: the one under the cursor (else the nearest to it).
 * Clamping to the area the window overlaps most would pin the widget at the edge of its old
 * display, since each step starts from the clamped bounds; following the cursor lets it cross
 * onto another display (e.g. a tablet used as a second display).
 */
export function dragArea(cursor: Point, areas: readonly Rect[]): Rect | undefined {
  let best: Rect | undefined;
  let bestD = Number.POSITIVE_INFINITY;
  for (const a of areas) {
    if (contains(a, cursor)) return a;
    const d = distanceSq(a, cursor);
    if (d < bestD) {
      bestD = d;
      best = a;
    }
  }
  return best;
}

/**
 * The widget window closed. `closedByApp`: closeWidget()/dispose() (they let go of the window
 * before destroying it). Anything else (Cmd+W / Alt+F4 while it is focused, a script, the OS)
 * leaves settings saying the widget is on while none exists, so the setting follows the window:
 * true = turn `widget.enabled` off. Never while quitting: the widget must come back next start.
 */
export function widgetClosedOutsideApp(input: { closedByApp: boolean; quitting: boolean; disposed: boolean }): boolean {
  return !input.closedByApp && !input.quitting && !input.disposed;
}
