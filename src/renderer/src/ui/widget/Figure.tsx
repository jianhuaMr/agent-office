/**
 * Pixel figures for the DOM widget forms (roster cards, pill heads, overlay cards): the
 * engine's `renderFigure` (same art and poses as the office) drawn into small canvases, all
 * animated by ONE shared ticker at ~5 fps that stops while the window is hidden.
 */
import { useEffect, useRef } from 'react';
import type { DeliveryKind } from '@shared/delivery';
import type { AppearanceOverride } from '@shared/staff';
import type { AgentKind } from '@shared/types';
import { FIGURE_SIZE, renderFigure } from '../../engine';
import type { FigurePose } from '../../engine/api';

const FPS = 5;

type Draw = (t: number) => void;
const draws = new Set<Draw>();
let timer: ReturnType<typeof setInterval> | null = null;

function tick(): void {
  const t = performance.now();
  for (const d of draws) d(t);
}

function syncTimer(): void {
  const want = draws.size > 0 && !(typeof document !== 'undefined' && document.hidden);
  if (want && !timer) timer = setInterval(tick, Math.round(1000 / FPS));
  else if (!want && timer) {
    clearInterval(timer);
    timer = null;
  }
}

if (typeof document !== 'undefined') document.addEventListener('visibilitychange', syncTimer);

function register(d: Draw): () => void {
  draws.add(d);
  syncTimer();
  return () => {
    draws.delete(d);
    syncTimer();
  };
}

export interface FigureProps {
  seed: number;
  kind?: AgentKind;
  colorHint?: number;
  pose: FigurePose;
  uncertain?: boolean;
  /** hold a still frame (focus mode / reduced motion); 'raiseHand' still moves */
  still?: boolean;
  marker?: boolean;
  /** target height in CSS px; the art is drawn at the nearest whole device-pixel scale (pixel-perfect) */
  height: number;
  /** CSS zoom applied by an ancestor (device px per CSS px = dpr × zoom) */
  zoom?: number;
  className?: string;
  /** (WP12) the person's wardrobe override */
  appearance?: AppearanceOverride;
  /** (WP10) the deliverable on the little desk in front of the figure */
  deskItem?: DeliveryKind;
}

export function Figure(p: FigureProps): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);
  const props = useRef(p);
  props.current = p;

  const dpr = (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1) * (p.zoom ?? 1);
  const scale = Math.max(1, Math.round((p.height * dpr) / FIGURE_SIZE.height));
  const devW = FIGURE_SIZE.width * scale;
  const devH = FIGURE_SIZE.height * scale;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const draw: Draw = (t) => {
      const q = props.current;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      renderFigure(ctx, q.seed, 0, 0, scale, {
        pose: q.pose,
        t,
        kind: q.kind,
        colorHint: q.colorHint,
        uncertain: q.uncertain,
        still: q.still,
        marker: q.marker,
        appearance: q.appearance,
        deskItem: q.deskItem
      });
    };
    draw(performance.now());
    return register(draw);
  }, [scale]);

  return (
    <canvas
      ref={ref}
      className={p.className}
      width={devW}
      height={devH}
      style={{ width: devW / dpr, height: devH / dpr }}
      aria-hidden="true"
    />
  );
}
