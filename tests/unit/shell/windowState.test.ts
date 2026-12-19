import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampRectToArea,
  debounce,
  defaultWidgetBounds,
  fitMainWindow,
  initialMainBounds,
  isVisibleOnSomeArea,
  rescueMainWindow,
  nearestArea,
  readWindowState,
  resolveWidgetBounds,
  WIDGET_NATIVE,
  widgetSize,
  writeWindowState
} from '../../../src/main/shell/windowState';

const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const right = { x: 1920, y: 0, width: 1280, height: 1000 };

describe('widget geometry', () => {
  it('scales the native size by an integer 1..3', () => {
    expect(widgetSize(1)).toEqual({ width: 210, height: 124 });
    expect(widgetSize(2)).toEqual({ width: 420, height: 248 });
    expect(widgetSize(9)).toEqual({ width: 630, height: 372 });
    expect(widgetSize(0)).toEqual({ width: 210, height: 124 });
    expect(widgetSize(Number.NaN)).toEqual({ width: 420, height: 248 });
  });

  it('defaults to the bottom-right corner of the work area', () => {
    expect(defaultWidgetBounds(primary, { width: 420, height: 220 })).toEqual({ x: 1484, y: 804, width: 420, height: 220 });
    expect(WIDGET_NATIVE).toEqual({ width: 210, height: 124 });
  });

  it('keeps saved bounds on the display they are on, clamped inside it', () => {
    expect(resolveWidgetBounds(undefined, 2, [primary, right], primary)).toEqual({ x: 1484, y: 776, width: 420, height: 248 });
    expect(resolveWidgetBounds({ x: 2000, y: 100, width: 1, height: 1 }, 2, [primary, right], primary)).toEqual({
      x: 2000,
      y: 100,
      width: 420,
      height: 248
    });
    // straddling the right edge of the second display → pulled back inside it
    expect(resolveWidgetBounds({ x: 3000, y: 900, width: 420, height: 220 }, 2, [primary, right], primary)).toEqual({
      x: 2780,
      y: 752,
      width: 420,
      height: 248
    });
    // display unplugged: nearest remaining area
    expect(resolveWidgetBounds({ x: 5000, y: 50, width: 420, height: 220 }, 1, [primary], primary)).toEqual({
      x: 1710,
      y: 50,
      width: 210,
      height: 124
    });
  });

  it('visibility / nearest area / clamping helpers', () => {
    expect(isVisibleOnSomeArea({ x: 1900, y: 10, width: 400, height: 300 }, [primary])).toBe(false); // only 20px visible
    expect(isVisibleOnSomeArea({ x: 1800, y: 10, width: 400, height: 300 }, [primary])).toBe(true);
    expect(isVisibleOnSomeArea({ x: 1800, y: 10, width: 400, height: 300 }, [])).toBe(false);
    expect(nearestArea({ x: 1800, y: 0, width: 400, height: 100 }, [primary, right])).toBe(right); // more overlap
    expect(nearestArea({ x: -900, y: 0, width: 100, height: 100 }, [right, primary])).toBe(primary);
    expect(nearestArea({ x: 0, y: 0, width: 1, height: 1 }, [])).toBeUndefined();
    expect(clampRectToArea({ x: -50, y: -50, width: 3000, height: 50 }, primary)).toEqual({ x: 0, y: 0, width: 1920, height: 50 });
  });
});

describe('main window geometry', () => {
  // logical sizes of small displays, e.g. tablets used as a second display (no menu bar / dock here)
  const small = (width: number, height: number) => ({ x: 0, y: 0, width, height });

  it('opens at a default size from the primary work area, between 960x600 and 1440x900', () => {
    expect(initialMainBounds(undefined, [primary], primary)).toEqual({ width: 1440, height: 900 });
    expect(initialMainBounds(undefined, [small(1024, 768)], small(1024, 768))).toEqual({ width: 960, height: 688 });
    expect(initialMainBounds(undefined, [small(1180, 820)], small(1180, 820))).toEqual({ width: 1100, height: 740 });
    expect(initialMainBounds(undefined, [small(1366, 1024)], small(1366, 1024))).toEqual({ width: 1286, height: 900 });
    // saved bounds on no display: the default size again
    expect(initialMainBounds({ x: 5000, y: 0, width: 1200, height: 800 }, [primary], primary)).toEqual({ width: 1440, height: 900 });
  });

  it('keeps saved bounds that fit their display, also when they hang over an edge', () => {
    const saved = { x: 100, y: 80, width: 1200, height: 800 };
    expect(initialMainBounds(saved, [primary, right], primary)).toEqual(saved);
    const overEdge = { x: 1500, y: 80, width: 1000, height: 700 };
    expect(fitMainWindow(overEdge, [primary], primary)).toEqual(overEdge);
  });

  it('shrinks saved bounds that are larger than the work area they are on into it', () => {
    // saved on a 1920x1040 display, the display is now 1024x768
    const ipad = small(1024, 768);
    expect(initialMainBounds({ x: 200, y: 100, width: 1440, height: 900 }, [ipad], ipad)).toEqual({ x: 0, y: 0, width: 1024, height: 768 });
    // on the second display, larger than it: shrunk into the second display, not the primary
    expect(fitMainWindow({ x: 1950, y: 20, width: 1440, height: 1100 }, [primary, right], primary)).toEqual({
      x: 1920,
      y: 0,
      width: 1280,
      height: 1000
    });
  });

  it('brings a window that is on no display back onto the primary work area', () => {
    expect(fitMainWindow({ x: 4000, y: 100, width: 1200, height: 800 }, [primary], primary)).toEqual({ x: 720, y: 100, width: 1200, height: 800 });
  });
});

describe('rescueMainWindow (at once on a display event; shrinking waits for the displays to settle)', () => {
  it('a window on no display goes onto the primary work area at once', () => {
    expect(rescueMainWindow({ x: 4000, y: 100, width: 1200, height: 800 }, [primary], primary)).toEqual({ x: 720, y: 100, width: 1200, height: 800 });
  });
  it('a window larger than a display that reports a smaller work area for a moment is not shrunk at once', () => {
    const big = { x: 1950, y: 20, width: 1440, height: 1100 };
    const transient = { x: 1920, y: 0, width: 800, height: 600 };
    expect(rescueMainWindow(big, [primary, transient], primary)).toEqual(big);
    // once settled at its real size there is nothing to fit; had it stayed small, fitMainWindow shrinks it then
    expect(fitMainWindow(big, [primary, right], primary)).toEqual({ x: 1920, y: 0, width: 1280, height: 1000 });
    expect(fitMainWindow(big, [primary, transient], primary)).toEqual({ x: 1920, y: 0, width: 800, height: 600 });
  });
  it('a window that fits is left alone', () => {
    const saved = { x: 100, y: 80, width: 1200, height: 800 };
    expect(rescueMainWindow(saved, [primary], primary)).toBe(saved);
  });
});

describe('window-state.json', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('round-trips and validates', () => {
    dir = mkdtempSync(join(tmpdir(), 'ao-ws-'));
    const file = join(dir, 'nested', 'window-state.json');
    expect(readWindowState(file)).toEqual({});
    writeWindowState(file, { bounds: { x: 10, y: 20, width: 1200, height: 800 }, maximized: true, closeHintShown: true });
    expect(readWindowState(file)).toEqual({ bounds: { x: 10, y: 20, width: 1200, height: 800 }, maximized: true, closeHintShown: true });
    expect(JSON.parse(readFileSync(file, 'utf8')).maximized).toBe(true);

    writeFileSync(file, JSON.stringify({ bounds: { x: 1, y: 2, width: 50, height: 50 }, maximized: 'yes' }));
    expect(readWindowState(file)).toEqual({}); // too small, wrong type
    writeFileSync(file, '{not json');
    expect(readWindowState(file)).toEqual({});
  });
});

describe('debounce', () => {
  it('trailing call with the last args; flush and cancel', () => {
    vi.useFakeTimers();
    try {
      const calls: number[] = [];
      const d = debounce((n: number) => calls.push(n), 100);
      d(1);
      d(2);
      vi.advanceTimersByTime(99);
      expect(calls).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(calls).toEqual([2]);
      d(3);
      d.flush();
      expect(calls).toEqual([2, 3]);
      d.flush();
      expect(calls).toEqual([2, 3]);
      d(4);
      d.cancel();
      vi.advanceTimersByTime(500);
      expect(calls).toEqual([2, 3]);
    } finally {
      vi.useRealTimers();
    }
  });
});
