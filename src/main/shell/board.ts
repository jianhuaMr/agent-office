/**
 * Board mode (UI name 副屏模式, docs/BOARD.md): the office, read-only and chrome-free, on a chosen
 * display. Pure logic, Electron-free (unit-tested): which display, how to find it again after a
 * reconnect, and the off / shown / waiting state machine. boardController.ts runs the effects.
 *
 * The board is its own window; the main window is never turned into it. When its display goes
 * away the window is destroyed (no background work), and it comes back by itself when the display
 * returns. Nothing here guesses: when two displays could be the saved one, neither is used.
 */
import type { BoardDisplayRef, BoardPhase, BoardSettings, BoardStatus } from '@shared/types';
import { clampRectToArea, intersectionArea, type Rect } from './windowState';

export interface DisplayInfo {
  id: number;
  label: string;
  bounds: Rect;
  workArea: Rect;
  scaleFactor: number;
  internal: boolean;
  primary: boolean;
}

export type MatchHow = 'id' | 'label+size' | 'label';

export function displayRef(d: DisplayInfo): BoardDisplayRef {
  return { id: d.id, label: d.label, width: d.bounds.width, height: d.bounds.height, scaleFactor: d.scaleFactor };
}

export function sameRef(a: BoardDisplayRef | undefined, b: BoardDisplayRef | undefined): boolean {
  return !!a && !!b && a.id === b.id && a.label === b.label && a.width === b.width && a.height === b.height && a.scaleFactor === b.scaleFactor;
}

export function sameRect(a: Rect | undefined, b: Rect | undefined): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * Re-find a saved display among the connected ones:
 *   1. the same id (and the same label when both have one)                 -> 'id'
 *   2. exactly one non-primary display with the same label and size        -> 'label+size'
 *   3. exactly one non-primary display with the same label (size changed)  -> 'label'
 * Two or more candidates at a tier is no match there (never guess). Tiers 2 and 3 never pick the
 * primary display and need a non-empty label: a saved second display must not turn into the
 * screen the user works on.
 */
export function matchDisplay(saved: BoardDisplayRef, displays: readonly DisplayInfo[]): { display: DisplayInfo; how: MatchHow } | null {
  const byId = displays.find((d) => d.id === saved.id);
  if (byId && (!byId.label || !saved.label || byId.label === saved.label)) return { display: byId, how: 'id' };
  if (!saved.label) return null;
  const sameLabel = displays.filter((d) => !d.primary && d.label === saved.label);
  const sized = sameLabel.filter((d) => d.bounds.width === saved.width && d.bounds.height === saved.height && d.scaleFactor === saved.scaleFactor);
  if (sized.length === 1) return { display: sized[0]!, how: 'label+size' };
  if (sized.length > 1) return null;
  if (sameLabel.length === 1) return { display: sameLabel[0]!, how: 'label' };
  return null;
}

/** The display the board would use if nothing was chosen: non-primary, external first, then larger, then lower id. */
export function bestCandidate(displays: readonly DisplayInfo[]): DisplayInfo | null {
  const list = displays.filter((d) => !d.primary);
  list.sort(
    (a, b) =>
      Number(a.internal) - Number(b.internal) ||
      b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height ||
      a.id - b.id
  );
  return list[0] ?? null;
}

/**
 * Where turning the board on puts it: the display the user picked (any, also the only one), else
 * the saved display when it is connected, else the best second display, else none: the board
 * never opens on the only display unless the user picked it.
 */
export function chooseBoardDisplay(displays: readonly DisplayInfo[], saved: BoardDisplayRef | undefined, requestedId?: number): DisplayInfo | null {
  if (requestedId !== undefined) return displays.find((d) => d.id === requestedId) ?? null;
  if (saved) {
    const m = matchDisplay(saved, displays);
    if (m) return m.display;
  }
  return bestCandidate(displays);
}

/** The board covers the display's work area (fill style: no native full screen, no Space change). */
export function boardWindowBounds(d: DisplayInfo): Rect {
  const a = d.workArea;
  return { x: Math.round(a.x), y: Math.round(a.y), width: Math.round(a.width), height: Math.round(a.height) };
}

/**
 * The main window lies mostly (more than half its area) on the board's display: a rect for it on
 * the primary work area (same size, shrunk only if it does not fit, centred), else null. Null too
 * when the board is on the primary display itself (there is nowhere else to go). `size`: the size
 * to keep when it differs from `main` (a maximized window keeps its normal size).
 */
export function relocateMainForBoard(
  main: Rect,
  board: DisplayInfo,
  displays: readonly DisplayInfo[],
  size: { width: number; height: number } = main
): Rect | null {
  if (board.primary) return null;
  const area = main.width * main.height;
  if (!(area > 0) || intersectionArea(main, board.bounds) * 2 <= area) return null;
  const primary = displays.find((d) => d.primary && d.id !== board.id);
  if (!primary) return null;
  const a = primary.workArea;
  const w = Math.min(size.width, a.width);
  const h = Math.min(size.height, a.height);
  return clampRectToArea({ x: a.x + Math.round((a.width - w) / 2), y: a.y + Math.round((a.height - h) / 2), width: w, height: h }, a);
}

/**
 * How the main window is moved off the board's display (`relocateMainForBoard` gave a rect):
 * - visible, maximized: unmaximize, move, maximize again (it stays maximized);
 * - not maximized (visible or hidden): just move it (setBounds never shows a window);
 * - hidden and maximized: leave it alone until it is shown. maximize() shows a hidden window,
 *   so the board must not call it: the shell remembers the rect and showMain() moves it there
 *   and maximizes it then (docs/BOARD.md §0: the board never interrupts).
 */
export function relocateMainPlan(w: { visible: boolean; maximized: boolean }): 'move' | 'moveMaximized' | 'onShow' {
  if (!w.maximized) return 'move';
  return w.visible ? 'moveMaximized' : 'onShow';
}

/** The widget is hidden while the board is shown on the display the widget is on. */
export function widgetHiddenByBoard(widgetDisplayId: number | undefined, boardDisplayId: number | undefined | null): boolean {
  return widgetDisplayId !== undefined && boardDisplayId !== undefined && boardDisplayId !== null && widgetDisplayId === boardDisplayId;
}

/**
 * Hiding the widget for the board, on every board / display / placement change. The widget is
 * shown again only when the board is what hid it (`hiddenByBoard`): a widget hidden for any other
 * reason (the app hidden with Cmd+H or another app's "Hide Others") stays hidden on display events.
 */
export function boardHidingStep(w: { underBoard: boolean; visible: boolean; hiddenByBoard: boolean }): {
  action: 'hide' | 'show' | 'none';
  hiddenByBoard: boolean;
} {
  if (w.underBoard) return w.visible ? { action: 'hide', hiddenByBoard: true } : { action: 'none', hiddenByBoard: w.hiddenByBoard };
  if (w.hiddenByBoard) return { action: w.visible ? 'none' : 'show', hiddenByBoard: false };
  return { action: 'none', hiddenByBoard: false };
}

/**
 * The widget was dragged and released on `dropDisplayId`. On the board's display it would be
 * hidden at once (or, worse, stay over the board until the next display event hides it out of
 * reach): it goes back to where the drag began instead, so it never disappears from under the
 * pointer. Anywhere else the drop is stored as usual.
 */
export function widgetDropPlan(dropDisplayId: number, boardDisplayId: number | null): 'place' | 'snapBack' {
  return widgetHiddenByBoard(dropDisplayId, boardDisplayId) ? 'snapBack' : 'place';
}

/* ------------------------------------------------------------------ state machine */

export interface BoardState {
  phase: BoardPhase;
  /** the display it is on / waits for (kept while off, for the next time it is turned on) */
  target?: BoardDisplayRef;
  /** while shown: the display id and window rect it was put at */
  shownOn?: number;
  shownRect?: Rect;
}

export type BoardEvent =
  /** app launch, with the stored settings */
  | { type: 'start'; settings: BoardSettings | undefined; displays: readonly DisplayInfo[] }
  /**
   * tray / settings / IPC: turn on (optionally on the display with `requestedId`). `auto`: the user
   * picked "automatic" in Settings: the best second display, not the saved one (a plain enter from
   * the tray or at start keeps the saved display)
   */
  | { type: 'enter'; displays: readonly DisplayInfo[]; requestedId?: number; auto?: boolean }
  /** Esc, tray, settings: turn off */
  | { type: 'leave' }
  /** displays were added / removed / changed (see the controller for the timing) */
  | { type: 'displays'; displays: readonly DisplayInfo[] }
  /** the board window was closed by someone else (Cmd+W, Alt+F4, the window manager) */
  | { type: 'windowClosed' };

export type BoardEffect =
  | { type: 'open'; display: DisplayInfo; rect: Rect }
  | { type: 'move'; display: DisplayInfo; rect: Rect }
  | { type: 'close' }
  | { type: 'persist'; patch: { enabled?: boolean; display?: BoardDisplayRef } }
  | { type: 'status'; reason?: 'no-display' };

export interface BoardStepResult {
  state: BoardState;
  effects: BoardEffect[];
}

export const INITIAL_BOARD_STATE: BoardState = { phase: 'off' };

function shownAt(target: BoardDisplayRef, d: DisplayInfo, rect: Rect): BoardState {
  return { phase: 'shown', target, shownOn: d.id, shownRect: rect };
}

/** Follow the target on the current displays: stay, move, go waiting, or come back. */
function followDisplays(s: BoardState, displays: readonly DisplayInfo[]): BoardStepResult {
  if (s.phase === 'off' || !s.target) return { state: s, effects: [] };
  const m = matchDisplay(s.target, displays);
  if (!m) {
    if (s.phase === 'waiting') return { state: s, effects: [] };
    return { state: { phase: 'waiting', target: s.target }, effects: [{ type: 'close' }, { type: 'status' }] };
  }
  const ref = displayRef(m.display);
  const rect = boardWindowBounds(m.display);
  const persist: BoardEffect[] = sameRef(ref, s.target) ? [] : [{ type: 'persist', patch: { display: ref } }];
  if (s.phase === 'waiting') {
    return { state: shownAt(ref, m.display, rect), effects: [{ type: 'open', display: m.display, rect }, ...persist, { type: 'status' }] };
  }
  if (s.shownOn === m.display.id && sameRect(s.shownRect, rect)) {
    return { state: { ...s, target: ref }, effects: persist };
  }
  return { state: shownAt(ref, m.display, rect), effects: [{ type: 'move', display: m.display, rect }, ...persist, { type: 'status' }] };
}

/**
 * One transition (docs/BOARD.md §3):
 *
 *   from           event                        to       effects
 *   off            enter, a display chosen      shown    persist{enabled, display}, open, status
 *   off            enter, no display            off      status{no-display}
 *   shown          enter, another display       shown    move, persist, status
 *                  (enter with auto: the best second display, the saved one is ignored)
 *   waiting        enter, a display chosen      shown    persist, open, status
 *   shown/waiting  leave                        off      close (if shown), persist{enabled:false}, status
 *   shown          displays, same id and rect   shown    (persist when the ref changed)
 *   shown          displays, moved / new id     shown    move, persist{display}, status
 *   shown          displays, not found          waiting  close, status (stays enabled)
 *   waiting        displays, found              shown    open, persist{display}, status
 *   waiting        displays, not found          waiting  -
 *   shown          windowClosed                 off      persist{enabled:false}, status
 *   -              start, enabled               shown / waiting as for `displays`
 */
export function boardStep(s: BoardState, e: BoardEvent): BoardStepResult {
  switch (e.type) {
    case 'start': {
      const target = e.settings?.display;
      if (!e.settings?.enabled) return { state: { phase: 'off', ...(target ? { target } : {}) }, effects: [] };
      if (!target) {
        // turned on without a display (a hand-edited settings file): as if turned on now
        const r = boardStep({ phase: 'off' }, { type: 'enter', displays: e.displays });
        if (r.state.phase !== 'off') return r;
        return { state: { phase: 'off' }, effects: [{ type: 'persist', patch: { enabled: false } }, { type: 'status' }] };
      }
      const r = followDisplays({ phase: 'waiting', target }, e.displays);
      return r.effects.length > 0 ? r : { state: r.state, effects: [{ type: 'status' }] };
    }
    case 'enter': {
      const d = chooseBoardDisplay(e.displays, e.auto ? undefined : s.target, e.requestedId);
      if (!d) {
        if (s.phase === 'off') return { state: s, effects: [{ type: 'status', reason: 'no-display' }] };
        return { state: s, effects: [{ type: 'status' }] };
      }
      const ref = displayRef(d);
      const rect = boardWindowBounds(d);
      const persist: BoardEffect = { type: 'persist', patch: { enabled: true, display: ref } };
      if (s.phase === 'shown') {
        if (s.shownOn === d.id && sameRect(s.shownRect, rect)) {
          return { state: { ...s, target: ref }, effects: sameRef(ref, s.target) ? [] : [persist] };
        }
        return { state: shownAt(ref, d, rect), effects: [{ type: 'move', display: d, rect }, persist, { type: 'status' }] };
      }
      return { state: shownAt(ref, d, rect), effects: [persist, { type: 'open', display: d, rect }, { type: 'status' }] };
    }
    case 'leave': {
      if (s.phase === 'off') return { state: s, effects: [] };
      const effects: BoardEffect[] = s.phase === 'shown' ? [{ type: 'close' }] : [];
      effects.push({ type: 'persist', patch: { enabled: false } }, { type: 'status' });
      return { state: { phase: 'off', ...(s.target ? { target: s.target } : {}) }, effects };
    }
    case 'displays':
      return followDisplays(s, e.displays);
    case 'windowClosed': {
      if (s.phase !== 'shown') return { state: s, effects: [] };
      return {
        state: { phase: 'off', ...(s.target ? { target: s.target } : {}) },
        effects: [
          { type: 'persist', patch: { enabled: false } },
          { type: 'status' }
        ]
      };
    }
  }
}

/**
 * The rect the board window is put at when its page is ready to show: where the state machine
 * wants it now, not where it was opened. A move (another display picked in Settings, a display
 * that settled) can arrive while the page is still loading; going back to the open-time rect
 * would leave the window on the old place while the status names the new one, and later
 * identical display events would count as "no change".
 */
export function boardRectOnShow(s: BoardState, openedRect: Rect): Rect {
  return s.phase === 'shown' && s.shownRect ? s.shownRect : openedRect;
}

/**
 * The board window closed. `closedByApp`: the controller let go of it before destroying it (turned
 * off, display gone, dispose). Anything else is the user (Cmd+W, Alt+F4, the window manager) and
 * turns board mode off, saved, unless the app is quitting: before-quit, a Windows log off / shut
 * down (the window's 'session-end'), an update restart. Quitting is not closing (docs/BOARD.md §2).
 */
export function boardClosedByUser(input: { closedByApp: boolean; quitting: boolean; disposed: boolean }): boolean {
  return !input.closedByApp && !input.quitting && !input.disposed;
}

/** What the UI is told about the board. */
export function boardStatusOf(s: BoardState, reason?: 'no-display'): BoardStatus {
  return { phase: s.phase, ...(s.target && s.phase !== 'off' ? { display: s.target } : {}), ...(reason ? { reason } : {}) };
}

/**
 * (v0.3.0) The connected display a plain "turn on" would use while the board is off: the saved
 * display as matchDisplay finds it. Undefined when on, when none is saved or when it is not
 * connected (turning on then takes the best second display, the same as "automatic").
 */
export function savedDisplayId(s: Pick<BoardState, 'phase' | 'target'>, displays: readonly DisplayInfo[]): number | undefined {
  if (s.phase !== 'off' || !s.target) return undefined;
  return matchDisplay(s.target, displays)?.display.id;
}

/** Whether turning the board on now would find a display (the tray item is disabled otherwise). */
export function canEnterBoard(displays: readonly DisplayInfo[], saved: BoardDisplayRef | undefined): boolean {
  return chooseBoardDisplay(displays, saved) !== null;
}

/**
 * Whether the tray item can be used: always while on (shown or waiting: it turns the board off),
 * else only when turning it on would find a display. This changes with the displays also while
 * the board is off, when `boardStep` has no effects: the controller tells the shell about every
 * display change (`onDisplays`) so the tray menu is rebuilt in every phase.
 */
export function boardAvailable(s: Pick<BoardState, 'phase' | 'target'>, displays: readonly DisplayInfo[]): boolean {
  return s.phase !== 'off' || canEnterBoard(displays, s.target);
}

/** One log line per display (docs/BOARD.md §6: what to look at when a display is not found again). */
export function describeDisplays(displays: readonly DisplayInfo[]): string {
  return displays
    .map(
      (d) =>
        `#${d.id} "${d.label}" ${d.bounds.width}x${d.bounds.height}@${d.scaleFactor} at ${d.bounds.x},${d.bounds.y}` +
        ` work ${d.workArea.x},${d.workArea.y} ${d.workArea.width}x${d.workArea.height}${d.primary ? ' primary' : ''}${d.internal ? ' internal' : ''}`
    )
    .join('; ');
}
