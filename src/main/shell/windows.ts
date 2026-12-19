/**
 * Main window + transparent desktop widget window.
 *
 * Main window: bounds/maximized persisted in `<userData>/window-state.json`, restored only
 * when still visible on a display; shown on `ready-to-show`; on Windows/Linux closing it
 * hides to the tray (a one-time notification explains this); on macOS closing it hides it too
 * (v0.3.0; the app stays in the dock and `activate` shows it again, state kept), except in native
 * full screen, where it closes. Quitting always closes (see windowPolicy.mainCloseAction).
 *
 * Widget: frameless, transparent, always-on-top ('floating'), not in the taskbar, not
 * resizable by the user, no shadow, shown inactive. Position = settings.widget.placement
 * (display + anchored corner + offset, docs/WIDGET.md §8); size = what the renderer reports for
 * its form + content (`shell:widgetResize`), grown from the anchored corner and clamped to the
 * work area. Drag end snaps to edges and re-picks the corner; a missing display moves the widget
 * to the same corner of the primary display until it returns. (v0.3.0) Display events move a main
 * window that is on no display onto the primary one at once; shrinking one that is larger than its
 * display waits until the displays have settled (DISPLAY_SETTLE_MS). Click-through via
 * setIgnoreMouseEvents(true, { forward: true }) toggled by the renderer.
 */
import { app, BrowserWindow, Menu, screen, shell as electronShell, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { existsSync } from 'node:fs';
import type { IpcEvents } from '@shared/ipc';
import type { Settings, WidgetAnchor, WidgetPlacement } from '@shared/types';
import type { SettingsStore } from '../contracts';
import { sendTo } from '../ipc';
import { loadRendererPage, preloadPath, resourcePath } from '../paths';
import { boardHidingStep, widgetDropPlan, widgetHiddenByBoard } from './board';
import {
  clampRectToArea,
  debounce,
  DISPLAY_SETTLE_MS,
  displayForPlacement,
  displayForRect,
  fitMainWindow,
  initialMainBounds,
  initialWidgetSize,
  MAIN_MIN_SIZE,
  placementFromRect,
  readWindowState,
  rectFromPlacement,
  rescueMainWindow,
  resizeAnchored,
  resolvePlacement,
  sanitizeWidgetSize,
  snapToEdges,
  WIDGET_MARGIN,
  writeWindowState,
  type DisplayArea,
  type Rect,
  type Size,
  type WindowState
} from './windowState';
import { HEARTBEAT_E2E, RendererGuard } from './rendererGuard';
import { keepThrottlingInStep } from './throttling';
import { bringAppForwardOnShow, dragArea, isBlockedDevShortcut, isHttpUrl, willNavigatePlan, mainCloseAction, pendingMainMovePlan, toggleMainPlan, widgetClosedOutsideApp } from './windowPolicy';

function samePlacement(a: WidgetPlacement | undefined, b: WidgetPlacement | undefined): boolean {
  return !!a && !!b && a.anchor === b.anchor && a.offsetX === b.offsetX && a.offsetY === b.offsetY && a.displayId === b.displayId;
}

const BG = '#1b1820';
/** (v0.3.0) the widget's size while it shows the static fallback card */
const WIDGET_FALLBACK_SIZE: Size = { width: 240, height: 110 };
/** E2E runs load the pages with `?e2e=1`: the renderer then exposes its engines for tests (ui/lib/e2e.ts). */
const E2E = process.env.AGENT_OFFICE_E2E === '1';
const E2E_QUERY = E2E ? { e2e: '1' } : undefined;
/** (v0.3.0) the widget's page: E2E may shorten its heartbeat (recovery.ts heartbeatTimingFromEnv) */
const WIDGET_QUERY = E2E ? { e2e: '1', ...(HEARTBEAT_E2E ? { hb: String(HEARTBEAT_E2E.beatMs) } : {}) } : undefined;

/**
 * Shared hardening for every app window: no navigation away, external links -> browser.
 * (v0.3.0) Packaged builds: no reload / DevTools shortcuts (windowPolicy.isBlockedDevShortcut).
 */
export function hardenWindow(win: BrowserWindow): void {
  if (app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      // preventDefault here also keeps the key from reaching menu accelerators (Electron docs)
      if (isBlockedDevShortcut(input, { platform: process.platform, isPackaged: true })) event.preventDefault();
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) void electronShell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const plan = willNavigatePlan(url, win.webContents.getURL());
    if (plan === 'stay') return;
    event.preventDefault();
    if (plan === 'openExternal') void electronShell.openExternal(url);
  });
}

export interface WindowManagerDeps {
  settings: SettingsStore;
  stateFile: string;
  /** can the main window hide to the tray (win/linux) instead of closing? */
  canHideToTray: () => boolean;
  /** first time the main window was hidden to the tray */
  onFirstHideToTray: () => void;
  /** native context menu of the widget; agentId = agent under the cursor */
  widgetMenu: (agentId?: string) => MenuItemConstructorOptions[];
  /** (v0.3.0) the widget window was closed by something other than the app (see widgetClosedOutsideApp) */
  onWidgetClosedOutsideApp?: () => void;
  log?: (line: string) => void;
}

export class WindowManager {
  private main: BrowserWindow | null = null;
  private widget: BrowserWindow | null = null;
  private quitting = false;
  private disposed = false;
  private state: WindowState;
  private readonly log: (line: string) => void;
  private readonly saveState = debounce(() => writeWindowState(this.deps.stateFile, this.state), 500);
  /** widget: stored placement (intent), current content size, drag in progress */
  private placement: WidgetPlacement | undefined;
  private contentSize: Size = { width: 240, height: 92 };
  private drag: { startedAt: number } | null = null;
  /** (v0.3.0) created hidden (start at login): apply the saved maximized state on the first show */
  private maximizeOnShow = false;
  /** (v0.3.0) hidden + maximized main window moved off the board's display: its normal bounds on the next show */
  private boundsOnShow: Rect | null = null;
  /** (v0.3.0) the display the board is shown on (docs/BOARD.md): the widget hides there */
  private boardDisplayId: number | null = null;
  /** (v0.3.0) the widget is hidden because of the board (only then does the board show it again) */
  private hiddenByBoard = false;
  private readonly onDisplaysChanged = (): void => this.keepOnScreen();
  /** (v0.3.0) shrink-to-fit of the main window, once the displays have settled */
  private readonly fitMainSettled = debounce(() => this.fitMain(), DISPLAY_SETTLE_MS);

  constructor(private readonly deps: WindowManagerDeps) {
    this.state = readWindowState(deps.stateFile);
    this.log = deps.log ?? ((line) => console.log(`[shell] ${line}`));
    screen.on('display-added', this.onDisplaysChanged);
    screen.on('display-removed', this.onDisplaysChanged);
    screen.on('display-metrics-changed', this.onDisplaysChanged);
  }

  /* ---------------------------------- main ---------------------------------- */

  get mainWindow(): BrowserWindow | null {
    return this.main && !this.main.isDestroyed() ? this.main : null;
  }

  get widgetWindow(): BrowserWindow | null {
    return this.widget && !this.widget.isDestroyed() ? this.widget : null;
  }

  allWindows(): BrowserWindow[] {
    return [this.mainWindow, this.widgetWindow].filter((w): w is BrowserWindow => w !== null);
  }

  markQuitting(): void {
    this.quitting = true;
  }

  /** `show: false`: stay hidden once loaded (start at login); showMain() shows it. */
  createMain(opts: { show?: boolean } = {}): BrowserWindow {
    const existing = this.mainWindow;
    if (existing) return existing;
    const areas = screen.getAllDisplays().map((d) => d.workArea);
    const primary = screen.getPrimaryDisplay().workArea;
    const bounds = initialMainBounds(this.state.bounds, areas, primary);
    const icon = resourcePath('icon.png');
    const win = new BrowserWindow({
      ...bounds,
      minWidth: MAIN_MIN_SIZE.width,
      minHeight: MAIN_MIN_SIZE.height,
      show: false,
      title: 'Agent Office',
      backgroundColor: BG,
      autoHideMenuBar: true,
      ...(process.platform !== 'darwin' && existsSync(icon) ? { icon } : {}),
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        additionalArguments: ['--office-window=main']
      }
    });
    this.main = win;
    hardenWindow(win);
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      if (opts.show === false && !win.isVisible()) {
        this.maximizeOnShow = !!this.state.maximized; // maximize() would show it
        return;
      }
      if (this.state.maximized) win.maximize();
      win.show();
    });
    const remember = (): void => {
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      this.state.maximized = win.isMaximized();
      if (!win.isMaximized()) this.state.bounds = win.getNormalBounds();
      this.saveState();
    };
    // (v0.3.0) shown or restored by another path than showMain() (a Dock thumbnail, app unhide):
    // the move saved for the next showMain() is stale now and must not snap the window back later
    const dropPendingMove = (): void => {
      this.boundsOnShow = null;
      this.maximizeOnShow = false;
    };
    win.on('show', dropPendingMove);
    win.on('restore', dropPendingMove);
    win.on('resize', remember);
    win.on('move', remember);
    win.on('maximize', remember);
    win.on('unmaximize', remember);
    win.on('close', (event) => {
      remember();
      this.saveState.flush();
      const action = mainCloseAction({
        platform: process.platform,
        quitting: this.quitting || this.disposed,
        hasTray: this.deps.canHideToTray(),
        fullScreen: win.isFullScreen()
      });
      if (action === 'close') return;
      event.preventDefault();
      win.hide();
      if (action === 'hideToTray' && !this.state.closeHintShown) {
        this.state.closeHintShown = true;
        this.saveState.flush();
        this.deps.onFirstHideToTray();
      }
    });
    win.on('closed', () => {
      if (this.main === win) this.main = null;
    });
    // (v0.3.0) a crashed / hung / failed page is loaded again, then a static fallback page
    new RendererGuard({
      win,
      kind: 'main',
      load: () => loadRendererPage(win, 'index', E2E_QUERY),
      locale: () => this.deps.settings.locale(),
      closing: () => this.quitting || this.disposed,
      log: this.log
    });
    void loadRendererPage(win, 'index', E2E_QUERY).catch((err: unknown) => {
      console.error('[shell] failed to load main window', err);
    });
    return win;
  }

  showMain(): BrowserWindow | null {
    if (this.disposed) return null;
    const win = this.createMain();
    // (v0.3.0) take the pending move and the window's state before app.show() / restore(): both
    // make it visible again (and fire 'show' / 'restore', which clear the pending move)
    const move = pendingMainMovePlan({
      bounds: this.boundsOnShow,
      maximize: this.maximizeOnShow,
      wasVisible: win.isVisible(),
      wasMinimized: win.isMinimized()
    });
    this.boundsOnShow = null;
    this.maximizeOnShow = false;
    if (bringAppForwardOnShow(process.platform)) app.show(); // after app.hide() / Cmd+H
    if (win.isMinimized()) win.restore();
    // moved off the board's display while out of sight (BoardController.relocateMain)
    if (move.unmaximize && win.isMaximized()) win.unmaximize();
    if (move.setBounds) win.setBounds(move.setBounds);
    if (move.maximize) win.maximize();
    if (!win.isVisible()) win.show();
    if (bringAppForwardOnShow(process.platform)) app.focus({ steal: true });
    win.focus();
    return win;
  }

  /**
   * (v0.3.0) The board opened over a hidden, maximized main window: maximize() would show it, so
   * it is not touched now. The next showMain() moves it to `rect` and maximizes it again; the saved
   * state already says where it goes (a quit before then reopens it there, maximized).
   */
  moveMainOnShow(rect: Rect): void {
    const win = this.mainWindow;
    if (!win || win.isVisible()) return;
    this.boundsOnShow = { ...rect };
    this.maximizeOnShow = true;
    this.state.bounds = { ...rect };
    this.state.maximized = true;
    this.saveState();
  }

  toggleMain(): void {
    const win = this.mainWindow;
    const plan = toggleMainPlan({
      platform: process.platform,
      visible: !!win && win.isVisible(),
      focused: !!win && win.isFocused(),
      fullScreen: !!win && win.isFullScreen(),
      // every window of the app, not only main + widget: app.hide() would also hide the board
      // window (docs/BOARD.md), which this manager does not own
      otherWindowVisible: BrowserWindow.getAllWindows().some((w) => w !== win && !w.isDestroyed() && w.isVisible())
    });
    if (plan.kind === 'show' || !win) {
      this.showMain();
      return;
    }
    const hide = (): void => {
      if (win.isDestroyed()) return;
      if (plan.hideApp) app.hide();
      else win.hide();
    };
    if (plan.leaveFullScreen) {
      win.once('leave-full-screen', hide);
      win.setFullScreen(false);
    } else hide();
  }

  isMainFocused(): boolean {
    const win = this.mainWindow;
    return !!win && win.isVisible() && win.isFocused();
  }

  /** Sends to the main window, waiting for a freshly created one to finish loading. */
  sendToMain<C extends keyof IpcEvents>(channel: C, payload: IpcEvents[C]): void {
    const win = this.mainWindow;
    if (!win) return;
    const wc: WebContents = win.webContents;
    if (wc.isLoading() || wc.getURL() === '') {
      // give the renderer a moment to subscribe after load
      wc.once('did-finish-load', () => setTimeout(() => sendTo(wc, channel, payload), 400));
    } else {
      sendTo(wc, channel, payload);
    }
  }

  /* --------------------------------- widget --------------------------------- */

  isWidgetOpen(): boolean {
    return this.widgetWindow !== null;
  }

  /** Where the widget is anchored now (the renderer lays its content out from that corner). */
  get widgetAnchor(): WidgetAnchor {
    return this.placement?.anchor ?? 'bottom-right';
  }

  openWidget(): BrowserWindow {
    const existing = this.widgetWindow;
    if (existing) return existing;
    const s = this.deps.settings.get().widget;
    const resolved = resolvePlacement(s, this.displays(), screen.getPrimaryDisplay().id, this.boardDisplayId ?? undefined);
    this.placement = resolved.placement;
    if (resolved.patch) this.deps.settings.update({ widget: resolved.patch });
    this.contentSize = initialWidgetSize(resolved.form, s.scale);
    const bounds = this.placedRect(this.contentSize);
    const win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: true,
      // (v0.3.0) macOS: the first click on the inactive widget reaches the page (else it only activates the app)
      acceptFirstMouse: true,
      alwaysOnTop: s.alwaysOnTop,
      title: 'Agent Office Widget',
      ...(process.platform === 'darwin' ? { roundedCorners: false, hiddenInMissionControl: true } : {}),
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
        // (v0.3.0) zoom is shared per origin: zooming the main window (same file:// origin) would
        // change the widget's devicePixelRatio, while its size is computed here unzoomed
        zoomMode: 'disabled',
        additionalArguments: ['--office-window=widget']
      }
    });
    this.widget = win;
    this.hiddenByBoard = false;
    hardenWindow(win);
    if (s.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true);
    if (s.clickThrough) win.setIgnoreMouseEvents(true, { forward: true });
    // (v0.3.0) without background throttling while shown, with it while hidden (./throttling.ts)
    const throttling = keepThrottlingInStep(win);
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      // under the board: not shown, and the board shows it when it leaves. It was created without
      // throttling and is never shown (so never hidden): throttled now, or its page would go on
      // drawing for nobody until the board leaves
      if (this.widgetUnderBoard()) {
        this.hiddenByBoard = this.widget === win;
        throttling.check();
      } else win.showInactive();
    });
    win.webContents.on('did-finish-load', () => {
      win.webContents.setZoomMode('disabled'); // also after a reload
      this.sendAnchor();
    });
    // Windows log off / shut down: the widget closing then is not the user turning it off
    win.on('session-end', () => this.markQuitting());
    win.on('closed', () => {
      const closedByApp = this.widget !== win;
      if (this.widget === win) this.widget = null;
      if (widgetClosedOutsideApp({ closedByApp, quitting: this.quitting, disposed: this.disposed })) {
        this.drag = null;
        this.log('widget window closed outside the app: widget turned off');
        this.deps.onWidgetClosedOutsideApp?.();
      }
    });
    // (v0.3.0) a crashed / hung / failed page is loaded again, then a static fallback card
    new RendererGuard({
      win,
      kind: 'widget',
      load: () => loadRendererPage(win, 'widget', WIDGET_QUERY),
      locale: () => this.deps.settings.locale(),
      closing: () => this.quitting || this.disposed || this.widget !== win,
      onFallback: () => this.showWidgetFallback(win),
      heartbeat: true,
      onReopen: () => {
        if (!win.isDestroyed() && this.deps.settings.get().widget.clickThrough) win.setIgnoreMouseEvents(true, { forward: true });
      },
      log: this.log
    });
    void loadRendererPage(win, 'widget', WIDGET_QUERY).catch((err: unknown) => {
      console.error('[shell] failed to load widget window', err);
    });
    this.log(`widget opened at ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height} (${this.widgetAnchor}, ${resolved.form})`);
    return win;
  }

  /**
   * (v0.3.0) The widget shows the static fallback card: it must take clicks (its page no longer
   * reports what is under the pointer) and be large enough for the card. The renderer sizes the
   * window again once the real page is back.
   */
  private showWidgetFallback(win: BrowserWindow): void {
    if (win.isDestroyed() || this.widget !== win) return;
    win.setIgnoreMouseEvents(false);
    this.contentSize = WIDGET_FALLBACK_SIZE;
    win.setBounds(this.placedRect(this.contentSize));
  }

  closeWidget(): void {
    const win = this.widgetWindow;
    this.widget = null;
    this.drag = null;
    this.hiddenByBoard = false;
    if (win) win.destroy();
  }

  /** React to settings.widget changes (enabled is handled by the caller). */
  applyWidgetSettings(next: Settings['widget'], prev: Settings['widget']): void {
    const win = this.widgetWindow;
    if (!win) return;
    if (next.alwaysOnTop !== prev.alwaysOnTop) {
      win.setAlwaysOnTop(next.alwaysOnTop, 'floating');
    }
    if (next.clickThrough !== prev.clickThrough) {
      if (next.clickThrough) win.setIgnoreMouseEvents(true, { forward: true });
      else win.setIgnoreMouseEvents(false);
    }
    // placement written by someone else (settings import, tests): follow it
    if (next.placement && !samePlacement(next.placement, this.placement) && !this.drag) {
      this.placement = next.placement;
      win.setBounds(this.placedRect(this.contentSize));
      this.sendAnchor();
      // (v0.3.0) the new place may be on the board's display, or off it
      this.applyBoardHiding();
    }
  }

  /** Renderer reports whether the pointer is over opaque widget content. */
  setWidgetInteractive(sender: WebContents, interactive: boolean): void {
    const win = this.widgetWindow;
    if (!win || win.webContents !== sender) return;
    if (!this.deps.settings.get().widget.clickThrough) return;
    if (interactive) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true, { forward: true });
    if (E2E) console.log(`[shell] widget interactive: ${interactive}`);
  }

  /**
   * Renderer reports the CSS size its content needs (form + temporary cards). The window keeps
   * its anchored corner (from the stored placement, so growing and shrinking never drifts) and
   * stays inside the work area. No-op sizes are ignored.
   */
  resizeWidget(sender: WebContents, width: unknown, height: unknown): void {
    const win = this.widgetWindow;
    if (!win || win.webContents !== sender) return;
    const b = win.getBounds();
    const area = this.drag ? this.dragArea() : this.placementArea();
    const size = sanitizeWidgetSize(width, height, area);
    if (!size) return;
    this.sendAnchor();
    if (size.width === this.contentSize.width && size.height === this.contentSize.height && size.width === b.width && size.height === b.height) return;
    this.contentSize = size;
    const rect = this.drag ? resizeAnchored(b, size, this.widgetAnchor, area) : this.placedRect(size);
    win.setBounds(rect);
    if (E2E) this.log(`widget bounds ${rect.x},${rect.y} ${rect.width}x${rect.height} (${this.widgetAnchor})`);
  }

  dragWidget(sender: WebContents, dx: number, dy: number): void {
    const win = this.widgetWindow;
    if (!win || win.webContents !== sender) return;
    const b = win.getBounds();
    this.drag = this.drag ?? { startedAt: Date.now() };
    const rect = { x: Math.round(b.x + dx), y: Math.round(b.y + dy), width: b.width, height: b.height };
    win.setBounds(clampRectToArea(rect, this.dragArea()));
  }

  /** Drag released: snap to edges / corners, re-pick the anchored corner, store the placement. */
  endWidgetDrag(sender: WebContents): void {
    const win = this.widgetWindow;
    if (!win || win.webContents !== sender) return;
    this.drag = null;
    const displays = this.displays();
    const b = win.getBounds();
    const display = displayForRect(b, displays) ?? displayForPlacement(undefined, displays, screen.getPrimaryDisplay().id).display;
    if (widgetDropPlan(display.id, this.boardDisplayId) === 'snapBack') {
      // (v0.3.0) dropped on the board's display (docs/BOARD.md §7): back to where the drag began
      // (the stored placement is not changed while dragging), nothing saved
      win.setBounds(this.placedRect(this.contentSize));
      this.sendAnchor();
      this.log(`widget dropped on the board's display ${display.id}: put back`);
      this.applyBoardHiding();
      return;
    }
    const snapped = snapToEdges(b, display.workArea);
    const placement = placementFromRect(snapped, display);
    if (snapped.x !== b.x || snapped.y !== b.y) win.setBounds(snapped);
    this.placement = placement;
    this.deps.settings.update({ widget: { placement, placed: true } });
    this.sendAnchor();
    this.log(`widget placed on display ${display.id} ${placement.anchor} +${placement.offsetX}+${placement.offsetY}`);
    this.applyBoardHiding();
  }

  popupWidgetMenu(sender: WebContents, agentId?: string): void {
    const win = this.widgetWindow;
    if (!win || win.webContents !== sender) return;
    const template = this.deps.widgetMenu(agentId);
    if (E2E) {
      // E2E reads the menu outline instead (globalThis.__aoLastWidgetMenu): a native popup left
      // open under xvfb would swallow the next synthetic input
      console.log(`[shell] widget menu${agentId ? ` (${agentId})` : ''}`);
      if (process.env.AGENT_OFFICE_E2E_REAL_MENU !== '1') return;
    }
    Menu.buildFromTemplate(template).popup({ window: win });
  }

  /** Push an event to the widget renderer (no-op when it is closed). */
  sendToWidget<C extends keyof IpcEvents>(channel: C, payload: IpcEvents[C]): boolean {
    const win = this.widgetWindow;
    return win ? sendTo(win.webContents, channel, payload) : false;
  }

  /**
   * (v0.3.0) The board is shown on this display (null: not shown). The widget hides while it is on
   * that display and comes back when the board leaves; its settings are not touched.
   */
  setBoardDisplay(displayId: number | null): void {
    this.boardDisplayId = displayId;
    this.applyBoardHiding();
  }

  private widgetUnderBoard(): boolean {
    if (this.boardDisplayId === null) return false;
    const own = displayForPlacement(this.placement, this.displays(), screen.getPrimaryDisplay().id).display.id;
    return widgetHiddenByBoard(own, this.boardDisplayId);
  }

  private applyBoardHiding(): void {
    const win = this.widgetWindow;
    if (!win || win.webContents.isLoading()) return;
    const step = boardHidingStep({ underBoard: this.widgetUnderBoard(), visible: win.isVisible(), hiddenByBoard: this.hiddenByBoard });
    this.hiddenByBoard = step.hiddenByBoard;
    if (step.action === 'hide') {
      win.hide();
      this.log('widget hidden: the board is on its display');
    } else if (step.action === 'show') {
      win.showInactive();
      this.log('widget shown again');
    }
  }

  /* --------------------------------- misc --------------------------------- */

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.quitting = true;
    screen.off('display-added', this.onDisplaysChanged);
    screen.off('display-removed', this.onDisplaysChanged);
    screen.off('display-metrics-changed', this.onDisplaysChanged);
    this.fitMainSettled.cancel();
    this.saveState.flush();
    for (const win of this.allWindows()) win.destroy();
    this.main = null;
    this.widget = null;
  }

  private displays(): DisplayArea[] {
    return screen.getAllDisplays().map((d) => ({ id: d.id, workArea: d.workArea }));
  }

  private areas(): Rect[] {
    return screen.getAllDisplays().map((d) => d.workArea);
  }

  /** While dragging: the work area under the cursor (the widget can cross displays). */
  private dragArea(): Rect {
    return dragArea(screen.getCursorScreenPoint(), this.areas()) ?? screen.getPrimaryDisplay().workArea;
  }

  /** Work area of the display the stored placement lives on (primary while it is unplugged). */
  private placementArea(): Rect {
    return displayForPlacement(this.placement, this.displays(), screen.getPrimaryDisplay().id).display.workArea;
  }

  private placedRect(size: Size): Rect {
    const p = this.placement ?? { anchor: 'bottom-right' as const, offsetX: WIDGET_MARGIN, offsetY: WIDGET_MARGIN };
    return rectFromPlacement(p, size, this.placementArea());
  }

  private sendAnchor(): void {
    this.sendToWidget('widget:anchor', this.widgetAnchor);
  }

  private keepOnScreen(): void {
    if (this.disposed) return;
    const areas = this.areas();
    const primary = screen.getPrimaryDisplay().workArea;
    const widget = this.widgetWindow;
    if (widget && !this.drag) {
      // a display went away / came back: re-place from the stored placement (same corner on
      // the primary display while the widget's own display is missing)
      const b = widget.getBounds();
      const rect = this.placedRect({ width: b.width, height: b.height });
      if (rect.x !== b.x || rect.y !== b.y || rect.width !== b.width || rect.height !== b.height) widget.setBounds(rect);
      this.sendAnchor();
      this.applyBoardHiding();
    } else if (widget) {
      // (v0.3.0) a display went away mid-drag: keep dragging inside the display under the cursor
      // (drag end then stores the placement as usual)
      const b = widget.getBounds();
      const rect = clampRectToArea(b, this.dragArea());
      if (rect.x !== b.x || rect.y !== b.y || rect.width !== b.width || rect.height !== b.height) widget.setBounds(rect);
    }
    const main = this.mainWindow;
    if (main && !main.isMaximized() && !main.isFullScreen()) {
      // off every display → onto the primary one, at once
      const b = main.getBounds();
      const fit = rescueMainWindow(b, areas, primary);
      if (fit.x !== b.x || fit.y !== b.y || fit.width !== b.width || fit.height !== b.height) main.setBounds(fit);
    }
    // larger than its display → shrunk into it, only once the displays have settled (a display
    // can report a smaller work area for a moment on wake / while connecting)
    this.fitMainSettled();
  }

  /** Shrink-to-fit on the settled displays (see rescueMainWindow / fitMainWindow). */
  private fitMain(): void {
    if (this.disposed) return;
    const main = this.mainWindow;
    if (!main || main.isMaximized() || main.isFullScreen() || main.isMinimized()) return;
    const areas = screen.getAllDisplays().map((d) => d.workArea);
    const b = main.getBounds();
    const fit = fitMainWindow(b, areas, screen.getPrimaryDisplay().workArea);
    if (fit.x !== b.x || fit.y !== b.y || fit.width !== b.width || fit.height !== b.height) {
      main.setBounds(fit);
      this.log(`main window fitted to its display after the displays settled: ${fit.x},${fit.y} ${fit.width}x${fit.height}`);
    }
  }
}
