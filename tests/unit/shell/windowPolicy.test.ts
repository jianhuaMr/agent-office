import { describe, expect, it } from 'vitest';
import { bringAppForwardOnShow, closeWindowAction, dragArea, isBlockedDevShortcut, LOGIN_ITEM_ARG, type KeyInput, mainCloseAction, pendingMainMovePlan, startMainHidden, toggleMainPlan, widgetClosedOutsideApp, willNavigatePlan } from '../../../src/main/shell/windowPolicy';
import { clampRectToArea } from '../../../src/main/shell/windowState';

const primary = { x: 0, y: 0, width: 1440, height: 875 };
// a smaller display (e.g. a tablet used as a second display) to the right of the primary one
const right = { x: 1440, y: 0, width: 1133, height: 720 };
// arrangement with the second display on the left: negative origin
const left = { x: -1133, y: 100, width: 1133, height: 720 };

describe('dragArea (the widget follows the cursor across displays)', () => {
  it('picks the work area under the cursor', () => {
    expect(dragArea({ x: 100, y: 100 }, [primary, right])).toBe(primary);
    expect(dragArea({ x: 1440, y: 10 }, [primary, right])).toBe(right);
    expect(dragArea({ x: 1439, y: 10 }, [primary, right])).toBe(primary);
    expect(dragArea({ x: -1, y: 300 }, [primary, left])).toBe(left);
    expect(dragArea({ x: -1133, y: 100 }, [primary, left])).toBe(left);
    expect(dragArea({ x: 0, y: 300 }, [primary, left])).toBe(primary);
  });

  it('uses the nearest area when the cursor is in a gap (menu bar, dock, off the work areas)', () => {
    // below the shorter right display
    expect(dragArea({ x: 2000, y: 800 }, [primary, right])).toBe(right);
    // above the left display (its work area starts at y=100)
    expect(dragArea({ x: -600, y: 20 }, [primary, left])).toBe(left);
    expect(dragArea({ x: 10, y: -5 }, [primary, left])).toBe(primary);
    expect(dragArea({ x: 0, y: 0 }, [])).toBeUndefined();
  });

  it('lets a dragged widget cross onto the other display step by step', () => {
    // the widget mostly on the primary display; the cursor already on the right one
    let rect = { x: 1200, y: 400, width: 300, height: 120 };
    const cursor = { x: 1460, y: 450 };
    rect = clampRectToArea({ ...rect, x: rect.x + 20 }, dragArea(cursor, [primary, right])!);
    expect(rect.x).toBeGreaterThanOrEqual(right.x);
    // the old rule (area the window overlaps most) kept it pinned at the primary edge
    expect(clampRectToArea({ x: 1220, y: 400, width: 300, height: 120 }, primary).x).toBe(1140);
  });

  it('works the same way into a display with a negative origin', () => {
    const rect = clampRectToArea({ x: -40, y: 300, width: 300, height: 120 }, dragArea({ x: -10, y: 320 }, [primary, left])!);
    expect(rect.x + rect.width).toBeLessThanOrEqual(0);
    expect(rect.x).toBeGreaterThanOrEqual(left.x);
  });
});

describe('widgetClosedOutsideApp (settings follow a widget window closed by the OS / Cmd+W / a script)', () => {
  it('turns the setting off only for a close the app did not start, outside quitting', () => {
    expect(widgetClosedOutsideApp({ closedByApp: false, quitting: false, disposed: false })).toBe(true);
    expect(widgetClosedOutsideApp({ closedByApp: true, quitting: false, disposed: false })).toBe(false);
    // quitting (Cmd+Q, tray Quit, update restart, log off): the widget must come back next start
    expect(widgetClosedOutsideApp({ closedByApp: false, quitting: true, disposed: false })).toBe(false);
    expect(widgetClosedOutsideApp({ closedByApp: false, quitting: false, disposed: true })).toBe(false);
  });
});

describe('bringing the office to the front / the show-hide toggle', () => {
  it('makes the app active before focusing the window on macOS only', () => {
    expect(bringAppForwardOnShow('darwin')).toBe(true);
    expect(bringAppForwardOnShow('win32')).toBe(false);
    expect(bringAppForwardOnShow('linux')).toBe(false);
  });

  const base = { visible: true, focused: true, fullScreen: false, otherWindowVisible: true };

  it('shows the office when it is hidden or not in front', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      expect(toggleMainPlan({ ...base, platform, visible: false })).toEqual({ kind: 'show' });
      expect(toggleMainPlan({ ...base, platform, focused: false })).toEqual({ kind: 'show' });
    }
  });

  it('Windows/Linux: hides the window, as before', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(toggleMainPlan({ ...base, platform, fullScreen: true, otherWindowVisible: false })).toEqual({ kind: 'hide', leaveFullScreen: false, hideApp: false });
    }
  });

  it('macOS: leaves native full screen first', () => {
    expect(toggleMainPlan({ ...base, platform: 'darwin', fullScreen: true })).toEqual({ kind: 'hide', leaveFullScreen: true, hideApp: false });
  });

  it('macOS: hides the app (focus returns to the previous app) only when no other window must stay visible', () => {
    expect(toggleMainPlan({ ...base, platform: 'darwin', otherWindowVisible: false })).toEqual({ kind: 'hide', leaveFullScreen: false, hideApp: true });
    // app.hide() would hide the widget too
    expect(toggleMainPlan({ ...base, platform: 'darwin', otherWindowVisible: true })).toEqual({ kind: 'hide', leaveFullScreen: false, hideApp: false });
  });
});

describe('closeWindowAction (macOS Cmd+W by focused window)', () => {
  it('main closes the main window; the board leaves board mode, like Esc (BOARD.md §2)', () => {
    expect(closeWindowAction('main')).toBe('closeMain');
    expect(closeWindowAction('board')).toBe('leaveBoard');
  });
  it('never closes the widget or anything else; no focused window: nothing', () => {
    expect(closeWindowAction('other')).toBe('none');
    expect(closeWindowAction(null)).toBe('none');
  });
});

describe('mainCloseAction (closing the main window)', () => {
  const base = { quitting: false, hasTray: true, fullScreen: false };

  it('always closes while quitting (Cmd+Q, tray Quit, update restart), on every platform', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      expect(mainCloseAction({ ...base, platform, quitting: true })).toBe('close');
    }
  });

  it('Windows/Linux: hides to the tray when there is one (the one-time notice goes with it), else closes', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(mainCloseAction({ ...base, platform })).toBe('hideToTray');
      expect(mainCloseAction({ ...base, platform, fullScreen: true })).toBe('hideToTray');
      expect(mainCloseAction({ ...base, platform, hasTray: false })).toBe('close');
    }
  });

  it('macOS: hides (no tray notice), with or without a menu bar icon; closes in native full screen', () => {
    expect(mainCloseAction({ ...base, platform: 'darwin' })).toBe('hide');
    expect(mainCloseAction({ ...base, platform: 'darwin', hasTray: false })).toBe('hide');
    expect(mainCloseAction({ ...base, platform: 'darwin', fullScreen: true })).toBe('close');
  });
});

describe('startMainHidden (quiet start at login)', () => {
  const base = { isPackaged: true, wasOpenedAtLogin: false, argv: ['/Applications/App'], hasTray: true };

  it('macOS: hidden when the system opened the app at login', () => {
    expect(startMainHidden({ ...base, platform: 'darwin', wasOpenedAtLogin: true })).toBe(true);
    expect(startMainHidden({ ...base, platform: 'darwin', wasOpenedAtLogin: true, hasTray: false })).toBe(true); // the Dock icon shows it
    expect(startMainHidden({ ...base, platform: 'darwin' })).toBe(false);
    expect(startMainHidden({ ...base, platform: 'darwin', argv: ['x', LOGIN_ITEM_ARG] })).toBe(false);
  });

  it('Windows: hidden when the login item argument is present and there is a tray to reopen it', () => {
    expect(startMainHidden({ ...base, platform: 'win32', argv: ['C:\\app.exe', LOGIN_ITEM_ARG] })).toBe(true);
    expect(startMainHidden({ ...base, platform: 'win32', argv: ['C:\\app.exe', LOGIN_ITEM_ARG], hasTray: false })).toBe(false);
    expect(startMainHidden({ ...base, platform: 'win32', argv: ['C:\\app.exe'] })).toBe(false);
    expect(startMainHidden({ ...base, platform: 'win32', wasOpenedAtLogin: true })).toBe(false);
  });

  it('never in unpackaged (dev / E2E) builds, never on Linux', () => {
    expect(startMainHidden({ ...base, platform: 'darwin', wasOpenedAtLogin: true, isPackaged: false })).toBe(false);
    expect(startMainHidden({ ...base, platform: 'win32', argv: ['x', LOGIN_ITEM_ARG], isPackaged: false })).toBe(false);
    expect(startMainHidden({ ...base, platform: 'linux', argv: ['x', LOGIN_ITEM_ARG], wasOpenedAtLogin: true })).toBe(false);
  });
});

describe('pendingMainMovePlan (a move saved while the main window was out of sight)', () => {
  const rect = { x: 0, y: 0, width: 1440, height: 875 };
  const none = { unmaximize: false, setBounds: null, maximize: false };
  const move = { unmaximize: true, setBounds: rect, maximize: true };

  it('applies the move to a window that was closed (hidden)', () => {
    expect(pendingMainMovePlan({ bounds: rect, maximize: true, wasVisible: false, wasMinimized: false })).toEqual(move);
  });

  it('applies the move to a window hidden with the whole app or minimized (state read before app.show / restore)', () => {
    // app.hide() / Cmd+H: not visible, not minimized
    expect(pendingMainMovePlan({ bounds: rect, maximize: true, wasVisible: false, wasMinimized: false })).toEqual(move);
    // minimized, whatever the platform reports for its visibility
    expect(pendingMainMovePlan({ bounds: rect, maximize: true, wasVisible: false, wasMinimized: true })).toEqual(move);
    expect(pendingMainMovePlan({ bounds: rect, maximize: true, wasVisible: true, wasMinimized: true })).toEqual(move);
  });

  it('drops a stale move when the window was already in sight', () => {
    expect(pendingMainMovePlan({ bounds: rect, maximize: true, wasVisible: true, wasMinimized: false })).toEqual(none);
  });

  it('only maximizes when no rect is pending (a window created hidden from a maximized state)', () => {
    expect(pendingMainMovePlan({ bounds: null, maximize: true, wasVisible: false, wasMinimized: false })).toEqual({ unmaximize: false, setBounds: null, maximize: true });
    expect(pendingMainMovePlan({ bounds: null, maximize: false, wasVisible: false, wasMinimized: false })).toEqual(none);
  });

  it('returns a copy of the rect', () => {
    const plan = pendingMainMovePlan({ bounds: rect, maximize: false, wasVisible: false, wasMinimized: false });
    expect(plan.setBounds).not.toBe(rect);
    expect(plan.setBounds).toEqual(rect);
  });
});

describe('isBlockedDevShortcut (v0.3.0)', () => {
  const k = (key: string, mods: Partial<KeyInput> = {}): KeyInput => ({
    type: 'keyDown',
    key,
    code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
    control: false,
    meta: false,
    shift: false,
    alt: false,
    ...mods
  });
  const packaged = (platform: NodeJS.Platform) => ({ platform, isPackaged: true });

  it('packaged Windows / Linux: Ctrl+R, Ctrl+Shift+R, F5, Ctrl+Shift+I, F12', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(isBlockedDevShortcut(k('r', { control: true }), packaged(platform))).toBe(true);
      expect(isBlockedDevShortcut(k('R', { control: true, shift: true }), packaged(platform))).toBe(true);
      expect(isBlockedDevShortcut(k('F5'), packaged(platform))).toBe(true);
      expect(isBlockedDevShortcut(k('F5', { control: true }), packaged(platform))).toBe(true);
      expect(isBlockedDevShortcut(k('I', { control: true, shift: true }), packaged(platform))).toBe(true);
      expect(isBlockedDevShortcut(k('F12'), packaged(platform))).toBe(true);
      // Cmd (meta) is not the modifier here
      expect(isBlockedDevShortcut(k('r', { meta: true }), packaged(platform))).toBe(false);
    }
  });

  it('packaged macOS: Cmd+R, Cmd+Shift+R, F5, Cmd+Option+I (Option changes the key, not the code)', () => {
    const mac = packaged('darwin');
    expect(isBlockedDevShortcut(k('r', { meta: true }), mac)).toBe(true);
    expect(isBlockedDevShortcut(k('r', { meta: true, shift: true }), mac)).toBe(true);
    expect(isBlockedDevShortcut(k('F5'), mac)).toBe(true);
    expect(isBlockedDevShortcut({ type: 'keyDown', key: 'ˆ', code: 'KeyI', meta: true, alt: true, control: false, shift: false }, mac)).toBe(true);
    // Ctrl+R is not a macOS shortcut of ours
    expect(isBlockedDevShortcut(k('r', { control: true }), mac)).toBe(false);
  });

  it('ordinary keys, other combinations and key-up pass', () => {
    const lin = packaged('linux');
    expect(isBlockedDevShortcut(k('r'), lin)).toBe(false); // typing an r
    expect(isBlockedDevShortcut(k('R', { shift: true }), lin)).toBe(false);
    expect(isBlockedDevShortcut(k('i', { control: true }), lin)).toBe(false);
    expect(isBlockedDevShortcut(k('c', { control: true }), lin)).toBe(false); // copy
    expect(isBlockedDevShortcut(k('w', { control: true }), lin)).toBe(false);
    expect(isBlockedDevShortcut(k('Escape'), lin)).toBe(false);
    expect(isBlockedDevShortcut(k('o', { control: true, alt: true, shift: true }), lin)).toBe(false); // the global toggle
    expect(isBlockedDevShortcut({ ...k('r', { control: true }), type: 'keyUp' }, lin)).toBe(false);
    expect(isBlockedDevShortcut(k('r', { control: true, alt: true }), lin)).toBe(false);
  });

  it('without a physical code the key decides', () => {
    expect(isBlockedDevShortcut({ type: 'keyDown', key: 'r', control: true, meta: false, shift: false, alt: false }, packaged('linux'))).toBe(true);
  });

  it('other keyboard layouts: the key that types the letter decides, as for the menu accelerators', () => {
    const at = (key: string, code: string, mods: Partial<KeyInput>): KeyInput => ({ ...k(key, mods), code });
    for (const platform of ['win32', 'linux'] as const) {
      const p = packaged(platform);
      // Dvorak: the key labelled R sits where QWERTY has O; the physical R key types p
      expect(isBlockedDevShortcut(at('r', 'KeyO', { control: true }), p)).toBe(true);
      expect(isBlockedDevShortcut(at('R', 'KeyO', { control: true, shift: true }), p)).toBe(true);
      expect(isBlockedDevShortcut(at('p', 'KeyR', { control: true }), p)).toBe(false);
      // Colemak: I is where QWERTY has L; the physical I key types u
      expect(isBlockedDevShortcut(at('I', 'KeyL', { control: true, shift: true }), p)).toBe(true);
      expect(isBlockedDevShortcut(at('U', 'KeyI', { control: true, shift: true }), p)).toBe(false);
      // a non-Latin layout types no r at all: the physical key decides (accelerators use the US position)
      expect(isBlockedDevShortcut(at('к', 'KeyR', { control: true }), p)).toBe(true);
      expect(isBlockedDevShortcut(at('Ш', 'KeyI', { control: true, shift: true }), p)).toBe(true);
    }
    // macOS with a dead key under Option: still the physical I
    expect(isBlockedDevShortcut(at('Dead', 'KeyI', { meta: true, alt: true }), packaged('darwin'))).toBe(true);
  });

  it('dev builds keep every shortcut', () => {
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      const dev = { platform, isPackaged: false };
      expect(isBlockedDevShortcut(k('r', { control: true, meta: true }), dev)).toBe(false);
      expect(isBlockedDevShortcut(k('F5'), dev)).toBe(false);
      expect(isBlockedDevShortcut(k('I', { control: true, shift: true, meta: true, alt: true }), dev)).toBe(false);
    }
  });
});

describe('willNavigatePlan (no navigation away from a window\'s page)', () => {
  const page = 'file:///app/out/renderer/index.html?e2e=1';
  it('a reload of the same page stays; anything else is blocked; http(s) links go to the browser', () => {
    expect(willNavigatePlan(page, page)).toBe('stay');
    expect(willNavigatePlan('file:///etc/passwd', page)).toBe('block');
    expect(willNavigatePlan('https://example.com/docs', page)).toBe('openExternal');
    expect(willNavigatePlan('http://example.com/', page)).toBe('openExternal');
    expect(willNavigatePlan('javascript:alert(1)', page)).toBe('block');
  });

  it('the fallback page\'s "重新打开" link is never handed to the browser (from the dev server it is http)', () => {
    const fallback = 'http://localhost:5173/fallback.html?kind=board&lang=zh-CN';
    expect(willNavigatePlan('http://localhost:5173/fallback.html?reopen=1', fallback)).toBe('block');
    expect(willNavigatePlan('file:///app/out/renderer/fallback.html?reopen=1', 'file:///app/out/renderer/fallback.html?kind=main')).toBe('block');
  });
});
