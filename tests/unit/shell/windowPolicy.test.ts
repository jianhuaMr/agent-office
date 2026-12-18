import { describe, expect, it } from 'vitest';
import { dragArea, widgetClosedOutsideApp } from '../../../src/main/shell/windowPolicy';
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
