/**
 * Pure window-behaviour decisions of the desktop shell (no Electron imports, unit-tested in
 * tests/unit/shell/windowPolicy.test.ts). windows.ts and index.ts apply them.
 */
import { isReopenUrl } from './recovery';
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

/**
 * Showing the office on a user action (tray, shortcut, notification click, widget double click,
 * Dock click). macOS: unhide the app and make it the active app first. With cooperative app
 * activation (macOS 14+), focusing a window of a background app can leave it behind the active
 * app. Every caller is a user action, so taking the focus is what was asked for.
 */
export function bringAppForwardOnShow(platform: NodeJS.Platform): boolean {
  return platform === 'darwin';
}

export interface PendingMainMoveInput {
  /** where the window was to go when next shown (BoardController.relocateMain), if anywhere */
  bounds: { x: number; y: number; width: number; height: number } | null;
  /** maximize it when next shown */
  maximize: boolean;
  /** read BEFORE app.show() / restore(): those make the window visible again */
  wasVisible: boolean;
  wasMinimized: boolean;
}

export interface PendingMainMovePlan {
  unmaximize: boolean;
  setBounds: { x: number; y: number; width: number; height: number } | null;
  maximize: boolean;
}

/**
 * (v0.3.0) What showMain() does with a move saved while the main window could not be moved
 * (hidden, so maximize() would have shown it). It is applied whenever one is pending and the
 * window was out of sight before this show: closed (hidden), hidden with the whole app
 * (app.hide(), Cmd+H) or minimized. The state has to be read before app.show() / restore(): both
 * make the window visible, and reading it afterwards dropped the move. A window that was in sight
 * keeps its place: the move is stale then (the 'show' / 'restore' events clear it as well).
 */
export function pendingMainMovePlan(input: PendingMainMoveInput): PendingMainMovePlan {
  const outOfSight = !input.wasVisible || input.wasMinimized;
  if (!outOfSight) return { unmaximize: false, setBounds: null, maximize: false };
  return {
    unmaximize: input.bounds !== null,
    setBounds: input.bounds ? { ...input.bounds } : null,
    maximize: input.maximize
  };
}

export interface ToggleMainInput {
  platform: NodeJS.Platform;
  /** main window exists, is visible and focused */
  visible: boolean;
  focused: boolean;
  fullScreen: boolean;
  /** another window of the app (the widget, …) is visible and must stay so */
  otherWindowVisible: boolean;
}

export type ToggleMainPlan =
  | { kind: 'show' }
  /** leaveFullScreen: first leave native full screen (hiding a full-screen window on macOS
   *  leaves an empty Space behind); hideApp: app.hide() instead of hiding the window, which
   *  hands the focus back to the previous app (it hides every window of the app, so only when
   *  no other window is visible) */
  | { kind: 'hide'; leaveFullScreen: boolean; hideApp: boolean };

/** The global shortcut / tray click: hide the office when it is in front, else show it. */
export function toggleMainPlan(input: ToggleMainInput): ToggleMainPlan {
  if (!input.visible || !input.focused) return { kind: 'show' };
  const mac = input.platform === 'darwin';
  return { kind: 'hide', leaveFullScreen: mac && input.fullScreen, hideApp: mac && !input.otherWindowVisible };
}

/**
 * macOS Window > Close Window (Cmd+W), by the app's window that has the focus. The main window
 * closes (hides, see mainCloseAction); the board window leaves board mode, the same as Esc
 * (docs/BOARD.md §2: the board is frameless, Cmd+W is its documented way out); any other window
 * (the widget) and no window: nothing.
 */
export function closeWindowAction(focused: 'main' | 'board' | 'other' | null): 'closeMain' | 'leaveBoard' | 'none' {
  if (focused === 'main') return 'closeMain';
  if (focused === 'board') return 'leaveBoard';
  return 'none';
}

export interface MainCloseInput {
  platform: NodeJS.Platform;
  /** before-quit seen (Cmd+Q, tray Quit, update restart) or the window manager is disposed */
  quitting: boolean;
  /** a tray icon exists (Windows/Linux: else closing the window is the only way to quit) */
  hasTray: boolean;
  fullScreen: boolean;
}

/**
 * What closing the main window does.
 * - 'close': really close it (quitting; Windows/Linux without a tray; macOS in native full
 *   screen, where hiding would leave an empty Space behind).
 * - 'hideToTray': Windows/Linux with a tray; the first time a notification says where it went.
 * - 'hide': macOS. The app stays in the Dock and the menu bar as before, but reopening is
 *   instant and the office keeps its view state instead of reloading.
 */
export function mainCloseAction(input: MainCloseInput): 'close' | 'hideToTray' | 'hide' {
  if (input.quitting) return 'close';
  if (input.platform === 'darwin') return input.fullScreen ? 'close' : 'hide';
  return input.hasTray ? 'hideToTray' : 'close';
}

export interface StartHiddenInput {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  /** macOS: app.getLoginItemSettings().wasOpenedAtLogin */
  wasOpenedAtLogin: boolean;
  /** process.argv (Windows: the login item passes LOGIN_ITEM_ARG) */
  argv: readonly string[];
  hasTray: boolean;
}

/** Passed by the Windows login item (setLoginItemSettings({ args })) so a start at login can be told apart. */
export const LOGIN_ITEM_ARG = '--hidden';

/**
 * Started at login: create the main window hidden, so the app starts quietly (tray / menu bar
 * icon and widget only); the tray, the shortcut, the widget or the Dock show it. Windows needs
 * the tray for that (else nothing would show the office); macOS always has the Dock icon.
 */
export function startMainHidden(input: StartHiddenInput): boolean {
  if (!input.isPackaged) return false;
  if (input.platform === 'darwin') return input.wasOpenedAtLogin;
  if (input.platform === 'win32') return input.hasTray && input.argv.includes(LOGIN_ITEM_ARG);
  return false;
}

/** (v0.3.0) the parts of Electron's `before-input-event` input the shortcut guard looks at */
export interface KeyInput {
  type: string;
  key: string;
  /** physical key (`KeyR`, `KeyI`, `F5`); consulted only when `key` is not a Latin letter */
  code?: string;
  control: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

/**
 * (v0.3.0) Packaged builds ignore the reload and developer-tools shortcuts in every window:
 * Cmd/Ctrl+R, Cmd/Ctrl+Shift+R and F5 reload the page (the office loses its state and flashes
 * empty; the widget and the board have no menu that would say what happened), Cmd+Option+I
 * (macOS) / Ctrl+Shift+I and F12 open DevTools. Electron's default menu binds them on Windows and
 * Linux even with the menu bar hidden. Dev builds keep them all.
 *
 * A letter is matched the way the menu accelerators match it: by the character the layout types
 * (`key`), so on Dvorak / Colemak / AZERTY the key that types `r` is caught and the physical R key
 * (typing another letter, maybe another app shortcut) is not. Only when `key` is not a Latin
 * letter does the physical code decide: Option on macOS turns Cmd+Option+I into `ˆ` / a dead key,
 * and non-Latin layouts (Cyrillic, Greek, …) map accelerators to the US position of the key.
 */
export function isBlockedDevShortcut(input: KeyInput, opts: { platform: NodeJS.Platform; isPackaged: boolean }): boolean {
  if (!opts.isPackaged || input.type !== 'keyDown') return false;
  const code = input.code ?? '';
  const key = input.key.toLowerCase();
  const latin = /^[a-z]$/.test(key);
  const is = (letter: 'r' | 'i'): boolean => (latin ? key === letter : code === `Key${letter.toUpperCase()}`);
  if (code === 'F5' || input.key === 'F5' || code === 'F12' || input.key === 'F12') return true;
  const mac = opts.platform === 'darwin';
  const mod = mac ? input.meta : input.control;
  if (!mod) return false;
  if (is('r') && !input.alt) return true; // reload, force reload (with Shift)
  if (is('i')) return mac ? input.alt && !input.shift : input.shift && !input.alt; // DevTools
  return false;
}

/** http(s) only: the links a window may hand to the system browser */
export function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * (v0.3.0) A window's page navigates to `url` (`will-navigate`): 'stay' (a reload of the same
 * page), 'block' (no navigation away), or 'openExternal' (blocked, an http(s) link goes to the
 * browser). The fallback page's "重新打开" link is the RendererGuard's to handle (it loads the
 * real page again): never handed to the browser — from the dev server it is an http URL.
 */
export function willNavigatePlan(url: string, currentUrl: string): 'stay' | 'block' | 'openExternal' {
  if (url === currentUrl) return 'stay';
  if (isReopenUrl(url)) return 'block';
  return isHttpUrl(url) ? 'openExternal' : 'block';
}
