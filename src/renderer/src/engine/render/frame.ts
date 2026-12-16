/** Per-frame shared state handed to every drawable (reused object, no allocation). */
import type { OfficeStats, TodoItem } from '../../../../shared/types';
import type { Lighting } from '../core/daynight';
import type { Actor } from '../sim/sim';

export interface FrameInfo {
  /** sim time (ms) — drives animations */
  t: number;
  /** wall clock (epoch ms) — clock face */
  now: number;
  hour: number;
  light: Lighting;
  /** spot id → actor sitting / standing at it */
  occ: Map<string, Actor>;
  /** spot id → actor whose home desk this is (even while away) */
  homes: Map<string, Actor>;
  /** agents whose activity is `running` (server LEDs) */
  running: number;
  reduced: boolean;
  /** (WP8) focus mode: furniture animates on the frozen `focusT` instead of `t` */
  focus: boolean;
  focusT: number;
  stats: OfficeStats | null;
  /** whiteboard content */
  board: { name: string; todos: readonly TodoItem[] } | null;
  doorOpen: number;
  /** pod index → project name on the plate */
  podNames: (string | null)[];
  /** pod index → accent ramp index */
  podAccents: number[];
}

export interface Drawable {
  /** z-sort key (foot y in world px) */
  y: number;
  draw(g: CanvasRenderingContext2D, f: FrameInfo): void;
  /** contribute light sources (night) */
  lights?(l: LightPool, f: FrameInfo): void;
}

export const LIGHT_COLORS = {
  warm: '#ffd9a0',
  lamp: '#ffe3a3',
  cool: '#a8d8ff',
  teal: '#8ef0dc',
  green: '#9cf5a8',
  yellow: '#ffe08a',
  red: '#ff8a80',
  purple: '#d8b0ff',
  white: '#f4f0ff',
  tv: '#9ec8ff',
  moon: '#9fb4ff'
} as const;
export type LightColor = keyof typeof LIGHT_COLORS | string;

/** fixed-capacity light list reused every frame */
export class LightPool {
  n = 0;
  readonly x = new Float32Array(256);
  readonly y = new Float32Array(256);
  readonly r = new Float32Array(256);
  readonly a = new Float32Array(256);
  readonly c: string[] = new Array<string>(256).fill('#ffffff');

  clear(): void {
    this.n = 0;
  }

  add(x: number, y: number, r: number, color: string, a = 1): void {
    if (this.n >= 256) return;
    const i = this.n++;
    this.x[i] = x;
    this.y[i] = y;
    this.r[i] = r;
    this.a[i] = a;
    this.c[i] = color;
  }
}
