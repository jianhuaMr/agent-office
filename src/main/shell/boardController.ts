/**
 * Board mode, Electron side (docs/BOARD.md): owns the board window and runs the pure state machine
 * of ./board.ts on screen events.
 *
 * - The board is a frameless window over the chosen display's work area, normal level, shown with
 *   showInactive() (it never takes focus on its own, also when it comes back by itself). Page zoom
 *   is disabled, so a zoom shortcut in another window cannot blur its whole-pixel rendering.
 *   Background throttling is off while it is shown (an unfocused page must still paint every
 *   change) and on while it is hidden.
 * - It is destroyed (not hidden) when the board is turned off or its display goes away: no
 *   renderer, engine or timer runs while it is not shown. No polling, no keep-awake.
 * - Timing: `display-removed` is handled at once (the window goes before the OS can move it onto
 *   another screen); `display-added` / `display-metrics-changed` wait for a quiet 1.5 s (a display
 *   that connects sends several events, and its work area settles late).
 * - Every display event is logged with each display's id, label and size (`[shell] board: …`), so
 *   whether a display keeps its id across reconnects can be read from the log.
 *
 * E2E (AGENT_OFFICE_E2E=1): `globalThis.__aoBoardFakeDisplays(list | null, event)` replaces the
 * display list this controller sees and replays a screen event; `__aoBoardState()` returns the state.
 */
import { BrowserWindow, screen, type Display } from 'electron';
import type { BoardDisplayOption, BoardStatus } from '@shared/types';
import type { SettingsStore } from '../contracts';
import { loadRendererPage, preloadPath } from '../paths';
import {
  boardAvailable,
  boardClosedByUser,
  boardRectOnShow,
  boardStatusOf,
  boardStep,
  describeDisplays,
  INITIAL_BOARD_STATE,
  relocateMainForBoard,
  relocateMainPlan,
  savedDisplayId,
  type BoardEffect,
  type BoardEvent,
  type BoardState,
  type DisplayInfo
} from './board';
import { hardenWindow } from './windows';
import { HEARTBEAT_E2E, RendererGuard } from './rendererGuard';
import { keepThrottlingInStep } from './throttling';
import { debounce, DISPLAY_SETTLE_MS } from './windowState';

const BG = '#1b1820';
const E2E = process.env.AGENT_OFFICE_E2E === '1';
/** (v0.3.0) the board's page: E2E may shorten its heartbeat (recovery.ts heartbeatTimingFromEnv) */
const BOARD_QUERY = E2E ? { e2e: '1', ...(HEARTBEAT_E2E ? { hb: String(HEARTBEAT_E2E.beatMs) } : {}) } : undefined;
/** a connecting display sends several events and its work area settles late */
export const BOARD_DISPLAY_DEBOUNCE_MS = DISPLAY_SETTLE_MS;

type ScreenEvent = 'display-added' | 'display-removed' | 'display-metrics-changed';

export interface BoardControllerDeps {
  settings: SettingsStore;
  /** the main window, if open (moved off the board's display when the board opens over it) */
  mainWindow: () => BrowserWindow | null;
  /** the main window is hidden and maximized: move it to `rect` (normal bounds) when it is next shown */
  moveMainOnShow?: (rect: { x: number; y: number; width: number; height: number }) => void;
  /** the board's state changed (broadcast, tray, widget) */
  onStatus: (status: BoardStatus) => void;
  /**
   * the displays changed (any phase, also while off): whether the board can be turned on may have
   * changed, which the tray item and the Settings display list show
   */
  onDisplays?: () => void;
  log: (line: string) => void;
}

function toInfo(d: Display, primaryId: number): DisplayInfo {
  return {
    id: d.id,
    label: d.label ?? '',
    bounds: { ...d.bounds },
    workArea: { ...d.workArea },
    scaleFactor: d.scaleFactor,
    internal: d.internal === true,
    primary: d.id === primaryId
  };
}

export class BoardController {
  private state: BoardState = INITIAL_BOARD_STATE;
  private win: BrowserWindow | null = null;
  private reason: 'no-display' | undefined;
  private quitting = false;
  private disposed = false;
  /** E2E: a display list that replaces the real one */
  private fake: DisplayInfo[] | null = null;
  private readonly settle = debounce(() => this.displaysChanged(), BOARD_DISPLAY_DEBOUNCE_MS);
  private readonly listeners: [ScreenEvent, (...args: unknown[]) => void][] = [];

  constructor(private readonly deps: BoardControllerDeps) {
    for (const kind of ['display-added', 'display-removed', 'display-metrics-changed'] as const) {
      const fn = (_e: unknown, d: unknown): void => this.onScreen(kind, d as Display | undefined);
      screen.on(kind as 'display-added', fn as (e: Electron.Event, d: Display) => void);
      this.listeners.push([kind, fn]);
    }
    if (E2E) {
      const g = globalThis as unknown as Record<string, unknown>;
      g.__aoBoardFakeDisplays = (list: DisplayInfo[] | null, event: ScreenEvent = 'display-metrics-changed') => {
        this.fake = list ? list.map((d) => ({ ...d, bounds: { ...d.bounds }, workArea: { ...d.workArea } })) : null;
        this.onScreen(event, undefined);
      };
      g.__aoBoardState = () => ({ ...this.state });
    }
  }

  /** App launch: show the board if it was on and its display is here, else wait for it. */
  start(): void {
    const displays = this.displays();
    const board = this.deps.settings.get().board;
    if (board?.enabled) this.deps.log(`board: start (saved ${board.display ? `#${board.display.id} "${board.display.label}"` : 'none'}); displays: ${describeDisplays(displays)}`);
    this.step({ type: 'start', settings: board, displays });
  }

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  status(): BoardStatus {
    return boardStatusOf(this.state, this.reason);
  }

  /** the id of the display the board is shown on, null when it is not shown */
  get shownOn(): number | null {
    return this.state.phase === 'shown' && this.state.shownOn !== undefined ? this.state.shownOn : null;
  }

  /** Whether turning it on now would find a display (else the tray item is disabled). */
  canEnter(): boolean {
    return boardAvailable(this.state, this.displays());
  }

  options(): BoardDisplayOption[] {
    const current = this.state.phase === 'off' ? undefined : this.state.target?.id;
    const displays = this.displays();
    const saved = savedDisplayId(this.state, displays);
    return displays.map((d) => ({
      id: d.id,
      label: d.label,
      width: d.bounds.width,
      height: d.bounds.height,
      scaleFactor: d.scaleFactor,
      primary: d.primary,
      internal: d.internal,
      current: d.id === current,
      ...(d.id === saved ? { saved: true } : {})
    }));
  }

  /**
   * Turn on (optionally on the display with `displayId`; `auto`: the best second display, not the
   * saved one, as when "automatic" is picked in Settings) or off.
   */
  set(on: boolean, displayId?: number, opts?: { auto?: boolean }): BoardStatus {
    if (on) {
      this.step({
        type: 'enter',
        displays: this.displays(),
        ...(displayId !== undefined ? { requestedId: displayId } : {}),
        ...(opts?.auto === true && displayId === undefined ? { auto: true } : {})
      });
    }
    else this.step({ type: 'leave' });
    return this.status();
  }

  toggle(): void {
    this.set(this.state.phase === 'off');
  }

  /** Settings changed by someone else (a settings file import, tests): follow `board.enabled`. */
  followSettings(enabled: boolean): void {
    if (enabled === (this.state.phase !== 'off')) return;
    this.set(enabled);
  }

  /** The app is quitting: its windows close, which must not turn board mode off. */
  markQuitting(): void {
    this.quitting = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.quitting = true;
    this.settle.cancel();
    for (const [kind, fn] of this.listeners) screen.off(kind as 'display-added', fn as (e: Electron.Event, d: Display) => void);
    this.listeners.length = 0;
    const win = this.window;
    this.win = null;
    if (win) win.destroy();
  }

  /* ------------------------------------------------------------------ internals */

  private displays(): DisplayInfo[] {
    if (this.fake) return this.fake.map((d) => ({ ...d }));
    const primaryId = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d) => toInfo(d, primaryId));
  }

  private onScreen(kind: ScreenEvent, d: Display | undefined): void {
    if (this.disposed) return;
    const what = d ? ` #${d.id} "${d.label ?? ''}" ${d.bounds.width}x${d.bounds.height}@${d.scaleFactor}` : '';
    this.deps.log(`board: ${kind}${what} (${this.state.phase}); displays: ${describeDisplays(this.displays())}`);
    if (kind === 'display-removed') this.displaysChanged();
    // a display that connects settles late: look again once it is quiet (also after a removal)
    this.settle();
  }

  /** Follow the displays, then tell the shell in every phase (the tray item's availability). */
  private displaysChanged(): void {
    if (this.disposed) return;
    this.step({ type: 'displays', displays: this.displays() });
    this.deps.onDisplays?.();
  }

  private step(e: BoardEvent): void {
    if (this.disposed) return;
    const r = boardStep(this.state, e);
    this.state = r.state;
    for (const fx of r.effects) this.run(fx);
  }

  private run(fx: BoardEffect): void {
    switch (fx.type) {
      case 'open':
        this.open(fx.display, fx.rect);
        break;
      case 'move': {
        const win = this.window;
        if (win) win.setBounds(fx.rect);
        else this.open(fx.display, fx.rect);
        this.deps.log(`board: moved to #${fx.display.id} "${fx.display.label}" ${fx.rect.width}x${fx.rect.height} at ${fx.rect.x},${fx.rect.y}`);
        this.relocateMain(fx.display);
        break;
      }
      case 'close':
        this.close();
        break;
      case 'persist': {
        const cur = this.deps.settings.get().board ?? { enabled: false };
        this.deps.settings.update({
          board: { enabled: fx.patch.enabled ?? cur.enabled, ...(fx.patch.display ? { display: fx.patch.display } : {}) }
        });
        break;
      }
      case 'status':
        this.reason = fx.reason;
        this.deps.onStatus(this.status());
        break;
    }
  }

  private open(display: DisplayInfo, rect: { x: number; y: number; width: number; height: number }): void {
    if (this.window) this.close();
    const win = new BrowserWindow({
      ...rect,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      backgroundColor: BG,
      title: 'Agent Office Board',
      ...(process.platform === 'darwin' ? { roundedCorners: false, hiddenInMissionControl: true } : {}),
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        // shown inactive and never focused, on a display nobody looks at all the time: with
        // throttling on, Chromium may treat the page as background or hidden (macOS: from the
        // window's occlusion state) and the on-demand frame loop then never paints its first frame
        // or a later change. Off while shown; back on while hidden (below)
        backgroundThrottling: false,
        // whole-pixel rendering depends on devicePixelRatio: no page zoom here, also not the
        // same-origin zoom another window of the app would otherwise share
        zoomMode: 'disabled',
        additionalArguments: ['--office-window=board']
      }
    });
    this.win = win;
    hardenWindow(win);
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      // the OS may have adjusted the rect while the window was hidden: put it where the board is
      // wanted now (a move may have come in while the page loaded)
      win.setBounds(this.win === win ? boardRectOnShow(this.state, rect) : rect);
      win.showInactive();
    });
    // without throttling the page would stay "visible" while the window is hidden (app.hide(),
    // Cmd+H) and go on drawing for nobody: hidden, throttling is back on and the page reports
    // itself hidden (the engine stops); shown again, off; applied again to the page of a new
    // renderer (crash, reload) and on wake; a 'hide' while still on screen is ignored (./throttling.ts)
    keepThrottlingInStep(win);
    // Esc leaves (the page asks too; whichever comes first)
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && this.win === win) this.set(false);
    });
    // Windows log off / shut down: windows close without before-quit; that is not the user
    // closing the board (it must come back at the next start)
    win.on('session-end', () => this.markQuitting());
    win.on('closed', () => {
      const closedByApp = this.win !== win;
      if (!closedByApp) this.win = null;
      // closed by the user (Cmd+W / Alt+F4) or the window manager: board mode is off
      if (boardClosedByUser({ closedByApp, quitting: this.quitting, disposed: this.disposed })) this.step({ type: 'windowClosed' });
    });
    // (v0.3.0) a crashed / hung / failed page is loaded again, then a static fallback page
    new RendererGuard({
      win,
      kind: 'board',
      load: () => loadRendererPage(win, 'board', BOARD_QUERY),
      locale: () => this.deps.settings.locale(),
      closing: () => this.quitting || this.disposed || this.win !== win,
      heartbeat: true,
      log: this.deps.log
    });
    void loadRendererPage(win, 'board', BOARD_QUERY).catch((err: unknown) => {
      console.error('[shell] failed to load board window', err);
    });
    this.deps.log(`board: shown on #${display.id} "${display.label}" ${rect.width}x${rect.height} at ${rect.x},${rect.y}`);
    this.relocateMain(display);
  }

  private close(): void {
    const win = this.window;
    this.win = null; // before destroy: its 'closed' must not count as "closed by the user"
    if (win) {
      win.destroy();
      this.deps.log('board: window closed');
    }
  }

  /** The main window lies mostly on the board's display: move it to the primary display. */
  private relocateMain(display: DisplayInfo): void {
    const main = this.deps.mainWindow();
    if (!main || main.isDestroyed() || main.isFullScreen()) return;
    const maximized = main.isMaximized();
    const rect = relocateMainForBoard(main.getBounds(), display, this.displays(), maximized ? main.getNormalBounds() : undefined);
    if (!rect) return;
    const plan = relocateMainPlan({ visible: main.isVisible(), maximized });
    if (plan === 'onShow') {
      // maximize() would show the hidden window: it is moved when it is shown again
      this.deps.moveMainOnShow?.(rect);
      this.deps.log(`board: hidden main window will be moved off the board's display to ${rect.x},${rect.y} ${rect.width}x${rect.height} when shown`);
      return;
    }
    if (plan === 'moveMaximized') main.unmaximize();
    main.setBounds(rect);
    if (plan === 'moveMaximized') main.maximize();
    this.deps.log(`board: main window moved off the board's display to ${rect.x},${rect.y} ${rect.width}x${rect.height}`);
  }
}
