/**
 * Scale policy (docs/tasks/FOLLOWUPS.md item 23, WP7 fine zoom). K = device pixels per native
 * (world) pixel. Pure, no DOM.
 *
 * 'auto' (office default): fit = min(cssW / W, cssH / H); K = floor(fit × dpr) (>= 1). When K
 * whole device pixels fill >= 95% of the fit they are used (pixel perfect); otherwise the scene
 * is filled with the fractional fit × dpr. (v0.2.1: was 85%, which could leave a 15% margin
 * around the office in a window that could have shown it larger.)
 *
 * Manual scales (any float, CSS px per native px) are clamped to [minZoomK, max] and snapped to
 * a whole number of device pixels when within ZOOM_SNAP (3%) of it. A fractional K is rendered
 * with "sharp bilinear" (engine.ts): nearest-neighbour ×ceil(K), then a smoothed blit at K.
 */

/** whole device pixels must cover at least this share of the fit, else fill fractionally */
export const AUTO_FIT_MIN_FILL = 0.95;
/** a K within this share of a whole number of device pixels snaps to it (pixel perfect) */
export const ZOOM_SNAP = 0.03;
/** zoom factor of one mouse-wheel notch (multiplicative) */
export const WHEEL_NOTCH_FACTOR = 1.1;
/** what one notch reports in pixel deltaMode (Chromium: 100 px per notch) */
export const WHEEL_NOTCH_PX = 100;
/** zoom factor of one +/− button click */
export const BUTTON_ZOOM_FACTOR = 1.2;
/** the smallest manual zoom never goes below this many CSS px per native px */
export const MIN_ZOOM_CSS = 0.5;

/**
 * device px per native px for 'auto' (possibly fractional, never below 1). `minFill`: the share of
 * the fit whole device pixels must cover (0 = always whole device pixels: the largest whole number
 * that fits, the board's choice, docs/BOARD.md).
 */
export function autoFitK(cssW: number, cssH: number, W: number, H: number, dpr: number, minFill = AUTO_FIT_MIN_FILL): number {
  const f = Math.min(cssW / W, cssH / H) * dpr;
  if (!(f > 0) || !Number.isFinite(f)) return 1;
  const k = Math.max(1, Math.floor(f + 1e-6));
  return k / f >= minFill ? k : f;
}

/** K snapped to the nearest whole number of device pixels when within ZOOM_SNAP of it */
export function snapK(k: number): number {
  const r = Math.round(k);
  return r >= 1 && Math.abs(k - r) <= ZOOM_SNAP * r + 1e-9 ? r : k;
}

/**
 * The smallest manual K: the auto fit (zooming out ends at the view that shows the whole office
 * as large as it fits), or the exact fit when the window is too small for 1 device px per native
 * px, but never below MIN_ZOOM_CSS CSS px. (v0.2.1: zooming out used to go on to 1 CSS px per
 * native px, leaving a small office in a large window.)
 */
export function minZoomK(cssW: number, cssH: number, W: number, H: number, dpr: number): number {
  const fit = Math.min(cssW / W, cssH / H) * dpr;
  const lo = MIN_ZOOM_CSS * dpr;
  if (!Number.isFinite(fit) || !(fit > 0)) return Math.max(lo, 1);
  return Math.max(lo, fit < 1 ? fit : autoFitK(cssW, cssH, W, H, dpr));
}

/** the largest manual K for a maximum zoom in CSS px per native px */
export function maxZoomK(maxCss: number, dpr: number): number {
  return Math.max(1, maxCss * dpr);
}

/** a manual scale (CSS px per native px, any float) → K: clamped to [minK, maxK], then snapped */
export function manualK(scale: number, dpr: number, minK: number, maxK: number): number {
  const k = (Number.isFinite(scale) && scale > 0 ? scale : 1) * dpr;
  const c = Math.min(maxK, Math.max(minK, k));
  return Math.min(maxK, Math.max(minK, snapK(c)));
}

/**
 * Multiplicative zoom factor for one wheel event: WHEEL_NOTCH_FACTOR per notch, proportional to
 * the delta (so trackpad pixel deltas zoom smoothly). deltaMode 0 = pixels, 1 = lines, 2 = pages.
 * One event is capped at 3 notches either way.
 */
export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  const px = deltaMode === 1 ? (deltaY * WHEEL_NOTCH_PX) / 3 : deltaMode === 2 ? deltaY * WHEEL_NOTCH_PX : deltaY;
  const notches = Math.max(-3, Math.min(3, -px / WHEEL_NOTCH_PX));
  return Math.pow(WHEEL_NOTCH_FACTOR, notches);
}

/**
 * The next (unsnapped) manual scale in CSS px per native px: `scale × factor` clamped to
 * [minK, maxK] / dpr. Keep this continuous value as the zoom intent and render `manualK()` of
 * it, so small trackpad steps accumulate instead of sticking at a snapped whole pixel.
 */
export function zoomScale(scale: number, factor: number, dpr: number, minK: number, maxK: number): number {
  const k = scale * factor * dpr;
  return Math.min(maxK, Math.max(minK, k)) / dpr;
}
