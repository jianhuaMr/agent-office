import { describe, expect, it } from 'vitest';
import {
  anchorOf,
  displayForPlacement,
  displayForRect,
  firstPlacement,
  initialWidgetSize,
  migrateLegacyBounds,
  placementFromRect,
  rectFromPlacement,
  resizeAnchored,
  resolvePlacement,
  sanitizeWidgetSize,
  snapToEdges,
  type DisplayArea
} from '../../../src/main/shell/windowState';

// primary 1920x1080 with a 40px taskbar at the bottom; a secondary display to its right
const PRIMARY: DisplayArea = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const SECOND: DisplayArea = { id: 2, workArea: { x: 1920, y: 0, width: 1280, height: 1000 } };

describe('anchored corner', () => {
  it('is the quadrant of the work area holding the centre', () => {
    const a = PRIMARY.workArea;
    expect(anchorOf({ x: 10, y: 10, width: 100, height: 50 }, a)).toBe('top-left');
    expect(anchorOf({ x: 1700, y: 10, width: 100, height: 50 }, a)).toBe('top-right');
    expect(anchorOf({ x: 10, y: 900, width: 100, height: 50 }, a)).toBe('bottom-left');
    expect(anchorOf({ x: 1700, y: 900, width: 100, height: 50 }, a)).toBe('bottom-right');
    // relative to the display's own origin
    expect(anchorOf({ x: 1930, y: 10, width: 100, height: 50 }, SECOND.workArea)).toBe('top-left');
  });

  it('placement <-> rect round-trips for every corner', () => {
    for (const rect of [
      { x: 16, y: 20, width: 300, height: 92 },
      { x: 1500, y: 30, width: 300, height: 92 },
      { x: 40, y: 900, width: 300, height: 92 },
      { x: 1604, y: 932, width: 300, height: 92 }
    ]) {
      const p = placementFromRect(rect, PRIMARY);
      expect(p.displayId).toBe(1);
      expect(rectFromPlacement(p, { width: rect.width, height: rect.height }, PRIMARY.workArea)).toEqual(rect);
    }
    expect(placementFromRect({ x: 1604, y: 932, width: 300, height: 92 }, PRIMARY)).toEqual({
      displayId: 1,
      anchor: 'bottom-right',
      offsetX: 16,
      offsetY: 16
    });
  });

  it('a different size grows away from the anchored corner', () => {
    const p = { anchor: 'bottom-right' as const, offsetX: 16, offsetY: 16 };
    const small = rectFromPlacement(p, { width: 200, height: 36 }, PRIMARY.workArea);
    const big = rectFromPlacement(p, { width: 420, height: 248 }, PRIMARY.workArea);
    expect(small.x + small.width).toBe(big.x + big.width);
    expect(small.y + small.height).toBe(big.y + big.height);
    const tl = { anchor: 'top-left' as const, offsetX: 8, offsetY: 8 };
    expect(rectFromPlacement(tl, { width: 600, height: 300 }, SECOND.workArea)).toEqual({ x: 1928, y: 8, width: 600, height: 300 });
  });
});

describe('resize keeping the anchored corner', () => {
  const rect = { x: 1604, y: 932, width: 300, height: 92 };
  it('grows / shrinks from the corner and stays in the work area', () => {
    expect(resizeAnchored(rect, { width: 420, height: 300 }, 'bottom-right', PRIMARY.workArea)).toEqual({ x: 1484, y: 724, width: 420, height: 300 });
    expect(resizeAnchored(rect, { width: 200, height: 36 }, 'bottom-right', PRIMARY.workArea)).toEqual({ x: 1704, y: 988, width: 200, height: 36 });
    expect(resizeAnchored({ x: 0, y: 0, width: 100, height: 40 }, { width: 400, height: 200 }, 'top-left', PRIMARY.workArea)).toEqual({
      x: 0,
      y: 0,
      width: 400,
      height: 200
    });
    // too big for the space left: clamped inside the work area
    expect(resizeAnchored({ x: 1800, y: 0, width: 100, height: 40 }, { width: 400, height: 200 }, 'top-left', PRIMARY.workArea)).toEqual({
      x: 1520,
      y: 0,
      width: 400,
      height: 200
    });
    expect(resizeAnchored(rect, { width: 5000, height: 5000 }, 'bottom-right', PRIMARY.workArea)).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
  });

  it('sanitizes renderer sizes', () => {
    const a = PRIMARY.workArea;
    expect(sanitizeWidgetSize(300.2, 91.5, a)).toEqual({ width: 301, height: 92 });
    expect(sanitizeWidgetSize(3, 3, a)).toEqual({ width: 24, height: 24 });
    expect(sanitizeWidgetSize(4000, 4000, a)).toEqual({ width: 1920, height: 1040 });
    expect(sanitizeWidgetSize(Number.NaN, 10, a)).toBeNull();
    expect(sanitizeWidgetSize('300', 10, a)).toBeNull();
    expect(sanitizeWidgetSize(-1, 10, a)).toBeNull();
    expect(sanitizeWidgetSize(20_000, 10, a)).toBeNull();
  });

  it('initial sizes per form', () => {
    expect(initialWidgetSize('office', 2)).toEqual({ width: 420, height: 248 });
    expect(initialWidgetSize('office', 1)).toEqual({ width: 210, height: 124 });
    expect(initialWidgetSize('pill', 2).height).toBe(36);
  });
});

describe('snap on drag end', () => {
  const a = PRIMARY.workArea;
  it('snaps to edges / corners within 12px, leaves the rest alone', () => {
    expect(snapToEdges({ x: 10, y: 500, width: 300, height: 92 }, a)).toEqual({ x: 0, y: 500, width: 300, height: 92 });
    expect(snapToEdges({ x: 1610, y: 940, width: 300, height: 92 }, a)).toEqual({ x: 1620, y: 948, width: 300, height: 92 });
    expect(snapToEdges({ x: 13, y: 13, width: 300, height: 92 }, a)).toEqual({ x: 13, y: 13, width: 300, height: 92 });
    expect(snapToEdges({ x: 12, y: 12, width: 300, height: 92 }, a)).toEqual({ x: 0, y: 0, width: 300, height: 92 });
    // dragged partly off-screen: back inside, flush with the edge
    expect(snapToEdges({ x: -40, y: 1000, width: 300, height: 92 }, a)).toEqual({ x: 0, y: 948, width: 300, height: 92 });
  });

  it('the dragged rect picks its display, then its anchor', () => {
    const r = { x: 2000, y: 40, width: 300, height: 92 };
    expect(displayForRect(r, [PRIMARY, SECOND])).toBe(SECOND);
    expect(placementFromRect(r, SECOND)).toEqual({ displayId: 2, anchor: 'top-left', offsetX: 80, offsetY: 40 });
  });
});

describe('display unplugged / plugged back', () => {
  const placement = { displayId: 2, anchor: 'bottom-right' as const, offsetX: 16, offsetY: 16 };
  it('falls back to the same corner of the primary display, and returns when the display is back', () => {
    const gone = displayForPlacement(placement, [PRIMARY], 1);
    expect(gone).toEqual({ display: PRIMARY, fallback: true });
    expect(rectFromPlacement(placement, { width: 420, height: 248 }, gone.display.workArea)).toEqual({ x: 1484, y: 776, width: 420, height: 248 });
    const back = displayForPlacement(placement, [PRIMARY, SECOND], 1);
    expect(back).toEqual({ display: SECOND, fallback: false });
    expect(rectFromPlacement(placement, { width: 420, height: 248 }, back.display.workArea)).toEqual({ x: 2764, y: 736, width: 420, height: 248 });
  });

  it('no display id → primary, not a fallback; unknown primary id → first display', () => {
    expect(displayForPlacement(undefined, [SECOND, PRIMARY], 1)).toEqual({ display: PRIMARY, fallback: false });
    expect(displayForPlacement({ displayId: 9 }, [SECOND], 1)).toEqual({ display: SECOND, fallback: true });
  });
});

describe('first enable and migration', () => {
  it('several displays: mini office on a secondary display; one display: roster on the primary', () => {
    expect(firstPlacement([PRIMARY, SECOND], 1)).toEqual({
      placement: { displayId: 2, anchor: 'bottom-right', offsetX: 16, offsetY: 16 },
      form: 'office'
    });
    expect(firstPlacement([PRIMARY], 1)).toEqual({
      placement: { displayId: 1, anchor: 'bottom-right', offsetX: 16, offsetY: 16 },
      form: 'roster'
    });
  });

  it('resolvePlacement: first run persists form + placement; stored placement is used as is', () => {
    const first = resolvePlacement({ placed: false, form: 'office' }, [PRIMARY], 1);
    expect(first.form).toBe('roster');
    expect(first.patch).toEqual({ placed: true, placement: first.placement, form: 'roster' });

    const stored = { displayId: 2, anchor: 'top-left' as const, offsetX: 0, offsetY: 0 };
    expect(resolvePlacement({ placed: true, form: 'pill', placement: stored }, [PRIMARY], 1)).toEqual({ placement: stored, form: 'pill' });
  });

  it('legacy bounds migrate to a placement on their display (form kept)', () => {
    const bounds = { x: 2764, y: 780, width: 420, height: 220 };
    expect(migrateLegacyBounds(bounds, [PRIMARY, SECOND], 1)).toEqual({ displayId: 2, anchor: 'bottom-right', offsetX: 16, offsetY: 0 });
    const r = resolvePlacement({ placed: false, form: 'office', bounds }, [PRIMARY, SECOND], 1);
    expect(r.form).toBe('office');
    expect(r.patch).toEqual({ placed: true, placement: { displayId: 2, anchor: 'bottom-right', offsetX: 16, offsetY: 0 } });
    // bounds on a display that no longer exists: clamped onto the nearest one
    expect(migrateLegacyBounds({ x: 5000, y: 10, width: 420, height: 220 }, [PRIMARY], 1)).toEqual({
      displayId: 1,
      anchor: 'top-right',
      offsetX: 0,
      offsetY: 10
    });
  });
});

describe('first placement and board mode (v0.3.0)', () => {
  it('avoids the display the board is on', () => {
    expect(firstPlacement([PRIMARY, SECOND], 1, 2)).toEqual({
      placement: { displayId: 1, anchor: 'bottom-right', offsetX: 16, offsetY: 16 },
      form: 'roster'
    });
    const third: DisplayArea = { id: 3, workArea: { x: -1280, y: 0, width: 1280, height: 1000 } };
    expect(firstPlacement([PRIMARY, SECOND, third], 1, 2).placement.displayId).toBe(3);
    // the board on the primary display: the widget still takes a second display
    expect(firstPlacement([PRIMARY, SECOND], 1, 1).placement.displayId).toBe(2);
    expect(resolvePlacement({ placed: false, form: 'office' }, [PRIMARY, SECOND], 1, 2).placement.displayId).toBe(1);
  });
});
