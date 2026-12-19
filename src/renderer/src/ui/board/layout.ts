/**
 * Board page layout (docs/BOARD.md §4). Pure, unit-tested.
 *
 * The office is drawn at the largest whole number of device pixels per art pixel that fits the
 * window (never shrunk to make room), at the top, centred horizontally. The space left over holds
 * the read-only strip: a band below the office when at least STRIP_MIN_BOTTOM CSS px are left
 * (tablet-shaped displays), else a band on the right when at least STRIP_MIN_RIGHT are left, else a
 * translucent strip over the office's bottom edge (16:9 monitors, where the office fills the
 * screen). Every rect is computed in device pixels, so each value × devicePixelRatio is a whole
 * number and nothing is resampled.
 */
import { OFFICE_COLS, OFFICE_ROWS } from '../../engine/world/officeMap';
import { TILE } from '../../engine/world/types';

export const ART = { w: OFFICE_COLS * TILE, h: OFFICE_ROWS * TILE } as const;
/** CSS px */
export const STRIP_MIN_BOTTOM = 96;
export const STRIP_MIN_RIGHT = 240;
/** CSS px: the overlay strip's height */
export const STRIP_OVERLAY_H = 96;

export interface LayoutRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type StripMode = 'bottom' | 'right' | 'overlay';

export interface BoardLayout {
  /** device px per art px (whole, >= 1) */
  k: number;
  /** CSS px: where the office art is drawn */
  office: LayoutRect;
  /** CSS px: the canvas (the office plus room for speech bubbles and name tags) */
  canvas: LayoutRect;
  strip: LayoutRect & { mode: StripMode };
}

export function boardLayout(cssW: number, cssH: number, dpr: number): BoardLayout {
  const r = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const devW = Math.max(1, Math.floor((Number.isFinite(cssW) ? cssW : 0) * r + 1e-6));
  const devH = Math.max(1, Math.floor((Number.isFinite(cssH) ? cssH : 0) * r + 1e-6));
  const k = Math.max(1, Math.floor(Math.min(devW / ART.w, devH / ART.h) + 1e-9));
  const offW = ART.w * k;
  const offH = ART.h * k;
  const css = (x: number, y: number, w: number, h: number): LayoutRect => ({ x: x / r, y: y / r, w: w / r, h: h / r });
  const leftW = Math.max(0, devW - offW);
  const leftH = Math.max(0, devH - offH);
  // the engine centres the art in its canvas the same way (round((canvas - art) / 2))
  const cx = (canvasW: number): number => Math.round((canvasW - offW) / 2);
  const cy = (canvasH: number): number => Math.round((canvasH - offH) / 2);
  if (leftH >= STRIP_MIN_BOTTOM * r) {
    return {
      k,
      office: css(cx(devW), 0, offW, offH),
      canvas: css(0, 0, devW, offH),
      strip: { mode: 'bottom', ...css(0, offH, devW, leftH) }
    };
  }
  if (leftW >= STRIP_MIN_RIGHT * r) {
    return {
      k,
      office: css(0, cy(devH), offW, offH),
      canvas: css(0, 0, offW, devH),
      strip: { mode: 'right', ...css(offW, 0, leftW, devH) }
    };
  }
  const stripH = Math.min(devH, Math.round(STRIP_OVERLAY_H * r));
  return {
    k,
    office: css(cx(devW), cy(devH), offW, offH),
    canvas: css(0, 0, devW, devH),
    strip: { mode: 'overlay', ...css(0, devH - stripH, devW, stripH) }
  };
}
