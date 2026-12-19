import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ powerMonitor: { on: vi.fn(), off: vi.fn() } }));

const { keepThrottlingInStep, throttlingFor } = await import('../../../src/main/shell/throttling');

/*
 * (v0.3.0) The widget and the board run without background throttling while shown (an unfocused
 * page must keep painting) and with it while hidden (else the page stays "visible" and draws for
 * nobody).
 */
describe('throttlingFor', () => {
  const shown = { visible: true, minimized: false };
  const hidden = { visible: false, minimized: false };

  it('shown: off; hidden: on', () => {
    expect(throttlingFor('show', shown)).toBe(false);
    expect(throttlingFor('hide', hidden)).toBe(true);
  });

  it('a window set up hidden (the widget created under the board) is throttled', () => {
    expect(throttlingFor('check', hidden)).toBe(true);
    expect(throttlingFor('check', { visible: true, minimized: true })).toBe(true);
  });

  it('a page loaded again in a shown window (after a crash or a reload) is not throttled', () => {
    expect(throttlingFor('check', shown)).toBe(false);
  });

  it("a 'hide' while the window is still on screen (macOS occlusion) is not acted on", () => {
    expect(throttlingFor('hide', shown)).toBeNull();
    expect(throttlingFor('hide', { visible: true, minimized: true })).toBe(true);
  });
});

/** a window as keepThrottlingInStep sees it */
function fakeWindow(): { win: never; wc: EventEmitter; state: { visible: boolean; minimized: boolean; throttling: boolean | null } } {
  const state = { visible: false, minimized: false, throttling: null as boolean | null };
  const wc = Object.assign(new EventEmitter(), {
    setBackgroundThrottling: (on: boolean) => {
      state.throttling = on;
    }
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: wc,
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized
  });
  return { win: win as never, wc, state };
}

describe('keepThrottlingInStep', () => {
  it('leaves the first load of a window not shown yet alone (it must paint for ready-to-show)', () => {
    const { win, wc, state } = fakeWindow();
    keepThrottlingInStep(win);
    wc.emit('did-finish-load');
    expect(state.throttling).toBeNull();
  });

  it('a window that stays hidden after it was set up (the widget under the board) is throttled', () => {
    const { win, state } = fakeWindow();
    keepThrottlingInStep(win).check();
    expect(state.throttling).toBe(true);
  });

  it('follows show / hide, and applies it again to the page of a new renderer', () => {
    const { win, wc, state } = fakeWindow();
    keepThrottlingInStep(win);
    state.visible = true;
    (win as unknown as EventEmitter).emit('show');
    expect(state.throttling).toBe(false);
    // a crash reload: the setting is applied again to the new page
    state.throttling = null;
    wc.emit('did-finish-load');
    expect(state.throttling).toBe(false);
    // occluded but still shown: nothing changes
    (win as unknown as EventEmitter).emit('hide');
    expect(state.throttling).toBe(false);
    state.visible = false;
    (win as unknown as EventEmitter).emit('hide');
    expect(state.throttling).toBe(true);
  });
});
