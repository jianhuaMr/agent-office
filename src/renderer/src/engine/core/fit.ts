/**
 * Scale policy (docs/tasks/FOLLOWUPS.md item 23). K = device pixels per native (world) pixel.
 *
 * 'auto' (office default): fit = min(cssW / W, cssH / H); K = floor(fit × dpr) (>= 1). When K
 * whole device pixels fill >= 85% of the fit they are used (pixel perfect); otherwise the scene
 * is filled with the fractional fit × dpr (nearest-neighbour blit of the native-resolution
 * buffer). Manual scales are always whole device pixels. Pure, no DOM.
 */

/** whole device pixels must cover at least this share of the fit, else fill fractionally */
export const AUTO_FIT_MIN_FILL = 0.85;

/** device px per native px for 'auto' (possibly fractional, never below 1) */
export function autoFitK(cssW: number, cssH: number, W: number, H: number, dpr: number): number {
  const f = Math.min(cssW / W, cssH / H) * dpr;
  if (!(f > 0) || !Number.isFinite(f)) return 1;
  const k = Math.max(1, Math.floor(f + 1e-6));
  return k / f >= AUTO_FIT_MIN_FILL ? k : f;
}

/** a manual scale (CSS px per native px) snapped to whole device pixels in [1, maxCss × dpr] */
export function manualK(scale: number, dpr: number, maxCss: number): number {
  const max = Math.max(1, Math.round(maxCss * dpr));
  return Math.max(1, Math.min(max, Math.round((Number.isFinite(scale) ? scale : 1) * dpr)));
}

/**
 * One zoom step of one device pixel from the current K (fractional after an 'auto' fill: the
 * step lands on the neighbouring whole device pixel), clamped to [minCss, maxCss] × dpr.
 * Returns the new scale in CSS px per native px (what `setOptions({ scale })` takes).
 */
export function zoomStep(currentK: number, dir: 1 | -1, dpr: number, minCss: number, maxCss: number): number {
  const next = dir > 0 ? Math.floor(currentK + 1e-6) + 1 : Math.ceil(currentK - 1e-6) - 1;
  const lo = Math.max(1, Math.round(minCss * dpr));
  const hi = Math.max(lo, Math.round(maxCss * dpr));
  return Math.min(hi, Math.max(lo, next)) / dpr;
}
