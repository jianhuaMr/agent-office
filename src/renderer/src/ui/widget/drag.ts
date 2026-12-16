/**
 * Drag-to-move for the widget window: the window itself moves under the pointer, so deltas are
 * taken in screen coordinates and sent (once per frame) with `dragWidget`; on release main snaps
 * to edges and stores the placement (`endWidgetDrag`). A press that moved less than the
 * threshold stays a click.
 */
export const DRAG_THRESHOLD = 3;

export interface DragHandle {
  detach(): void;
  /** a drag (not a click) ended within the last 250 ms: ignore the click it produces */
  justDragged(): boolean;
  readonly active: boolean;
}

export interface DragOptions {
  /** may this press start a drag? (e.g. not on a button) */
  canStart(e: PointerEvent): boolean;
  onStart?(): void;
  onEnd?(): void;
  move(dx: number, dy: number): void;
  end(): void;
}

export function attachDrag(el: HTMLElement, opts: DragOptions): DragHandle {
  let s: { id: number; lastX: number; lastY: number; moved: number; dx: number; dy: number; raf: number; dragging: boolean } | null = null;
  let suppressUntil = 0;

  const flush = (): void => {
    if (!s) return;
    s.raf = 0;
    if (s.dx !== 0 || s.dy !== 0) {
      opts.move(Math.round(s.dx), Math.round(s.dy));
      s.dx = 0;
      s.dy = 0;
    }
  };
  const onDown = (e: PointerEvent): void => {
    if (e.button !== 0 || !opts.canStart(e)) return;
    s = { id: e.pointerId, lastX: e.screenX, lastY: e.screenY, moved: 0, dx: 0, dy: 0, raf: 0, dragging: false };
  };
  const onMove = (e: PointerEvent): void => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.screenX - s.lastX;
    const dy = e.screenY - s.lastY;
    s.lastX = e.screenX;
    s.lastY = e.screenY;
    s.moved += Math.abs(dx) + Math.abs(dy);
    if (!s.dragging) {
      if (s.moved < DRAG_THRESHOLD) return;
      s.dragging = true;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already gone */
      }
      el.classList.add('is-dragging');
      opts.onStart?.();
    }
    s.dx += dx;
    s.dy += dy;
    if (!s.raf) s.raf = requestAnimationFrame(flush);
  };
  const onUp = (e: PointerEvent): void => {
    if (!s || e.pointerId !== s.id) return;
    const wasDragging = s.dragging;
    if (s.raf) cancelAnimationFrame(s.raf);
    flush();
    s = null;
    if (!wasDragging) return;
    suppressUntil = Date.now() + 250;
    el.classList.remove('is-dragging');
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    opts.end();
    opts.onEnd?.();
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
  return {
    detach() {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
    },
    justDragged: () => Date.now() < suppressUntil,
    get active() {
      return !!s?.dragging;
    }
  };
}
