/**
 * Calls `onChange` whenever `devicePixelRatio` changes — e.g. the window was dragged to a display
 * with another scale factor, or the zoom level changed. A ResizeObserver does not fire for that
 * (the CSS size stays the same), so canvases must re-measure their backing store here. The media
 * query only matches the current ratio: it is re-registered after every change.
 */
export function watchDevicePixelRatio(onChange: () => void): () => void {
  let mql: MediaQueryList | null = null;
  const handler = (): void => {
    arm();
    onChange();
  };
  const arm = (): void => {
    mql?.removeEventListener('change', handler);
    mql = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    mql.addEventListener('change', handler);
  };
  arm();
  return () => mql?.removeEventListener('change', handler);
}
