/**
 * (v0.3.0) Background throttling of the windows that are shown without being looked at or
 * clicked: the desktop widget and the board (docs/BOARD.md). Both are created with throttling off,
 * so an unfocused page on a display nobody looks at all the time keeps painting. Throttling off
 * also keeps a hidden page "visible" (its frame loop would draw for nobody), so it goes back on
 * while the window is hidden, and off again when it is shown.
 *
 * The decision is pure (`throttlingFor`, unit-tested); `keepThrottlingInStep` wires it to a window.
 *
 * - 'show': off.
 * - 'hide': on, unless the window is still on screen (visible and not minimized). On macOS the
 *   'show' / 'hide' events also follow the window's occlusion (a display that sleeps, a full-screen
 *   Space over it); a 'hide' that comes while the window is still shown is not acted on, so a
 *   missed 'show' afterwards cannot leave a shown board throttled all day.
 * - 'check' (a page loaded again after a crash or a reload — a new renderer; the system woke or
 *   was unlocked; the window was set up hidden): from the window's state now.
 */
import { powerMonitor, type BrowserWindow } from 'electron';

export type ThrottlingEvent = 'show' | 'hide' | 'check';

export interface WindowShownState {
  visible: boolean;
  minimized: boolean;
}

/** whether throttling should be on after `event` (null: leave it as it is) */
export function throttlingFor(event: ThrottlingEvent, w: WindowShownState): boolean | null {
  const onScreen = w.visible && !w.minimized;
  switch (event) {
    case 'show':
      return false;
    case 'hide':
      return onScreen ? null : true;
    case 'check':
      return !onScreen;
  }
}

export interface ThrottlingHandle {
  /** apply the window's state now (e.g. it was created and stays hidden) */
  check(): void;
}

/**
 * Keeps `win`'s background throttling in step with whether it is shown. A page loaded again
 * (after a crash, a reload or the fallback page) gets the setting applied again once the window
 * has been shown or checked (not on its first load: a window not shown yet must still paint the
 * frame that `ready-to-show` waits for).
 */
export function keepThrottlingInStep(win: BrowserWindow): ThrottlingHandle {
  let armed = false;
  const apply = (event: ThrottlingEvent): void => {
    if (win.isDestroyed()) return;
    armed = true;
    const want = throttlingFor(event, { visible: win.isVisible(), minimized: win.isMinimized() });
    if (want !== null) win.webContents.setBackgroundThrottling(want);
  };
  const recheck = (): void => {
    if (armed) apply('check');
  };
  win.on('show', () => apply('show'));
  win.on('hide', () => apply('hide'));
  win.webContents.on('did-finish-load', recheck);
  powerMonitor.on('resume', recheck);
  powerMonitor.on('unlock-screen', recheck);
  win.once('closed', () => {
    powerMonitor.off('resume', recheck);
    powerMonitor.off('unlock-screen', recheck);
  });
  return { check: () => apply('check') };
}
