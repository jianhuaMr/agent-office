/** Per-frame shared state handed to every drawable (reused object, no allocation). */
import type { DeliveryKind } from '../../../../shared/delivery';
import type { DepartmentTheme, DeskItem } from '../../../../shared/staff';
import type { AgentId, OfficeStats, TodoItem } from '../../../../shared/types';
import type { Lighting } from '../core/daynight';
import type { Actor } from '../sim/sim';
import type { WallLine } from './wallLine';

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
  /**
   * (v0.3.0) the room's clock (furniture, screens, decor): sim time that only advances while
   * someone walks or works, so the room holds still while the office is at rest (default `t`)
   */
  roomT?: number;
  stats: OfficeStats | null;
  /** whiteboard content */
  board: { name: string; todos: readonly TodoItem[] } | null;
  doorOpen: number;
  /** pod index → project name on the plate */
  podNames: (string | null)[];
  /** pod index → accent ramp index */
  podAccents: number[];
  /** (WP11) desk / hot-desk spot id → what the desk shows (absent: a bare, unassigned desk) */
  desks: Map<string, DeskView>;
  /** (WP11) `world.areas` index → the department there (null: an empty area, no plate) */
  areas: (AreaView | null)[];
  /** (WP11) the meeting room's lights (off while unused; WP11b switches them for meetings) */
  meetingLights: boolean;
  /** (WP11b) meeting seat ids where an intern's handed-in report lies on the table */
  meetingReports: readonly string[];
  /** (WP11) the wall info screen */
  info: InfoView;
  /** (WP11) bumps whenever `desks` / `areas` change (renderers key their caches on it) */
  spaceVersion: number;
}

/** (WP11) the deliverable lying on a desk (docs/OFFICE.md §2.3) */
export interface DeskDelivery {
  agentId: AgentId;
  kind: DeliveryKind;
  /** verified files (the "×N" badge when > 1) */
  count: number;
}

/** (WP11) one desk: its owner, their things, whether they are in, and the deliverable on it */
export interface DeskView {
  /** the person whose desk it is (null: temporary / hot desk, or no staff directory) */
  staffId: string | null;
  items: readonly DeskItem[];
  /** false: the owner is not in the office (monitor off, chair in, lamp off, things dimmed) */
  present: boolean;
  /** no directory: the desk of an agent without a person (keeps the old accent mug) */
  accent: number | null;
  delivery: DeskDelivery | null;
  /** an overflow standing desk (Seating's `extra:` places, not in the map): where its person stands */
  stand?: { x: number; y: number };
  /**
   * (v0.3.0) the "和你在做" note: its person works with the user right now (the collaboration
   * record's workingWith). 0..1 opacity: 1 while it lasts, fading out for a moment after it ends
   */
  withMe?: number;
}

/** (WP11) the department working in an area */
export interface AreaView {
  departmentId: string;
  name: string;
  theme: DepartmentTheme;
  /** the temporary project group (plate "临时项目组"; names on its rolling whiteboard) */
  temp: boolean;
  /** temporary group: the departments working there right now */
  members: readonly string[];
}

/**
 * (WP11) the wall info screen: "等你 N · 出错 N · 可能 N · 工作中 N" (counts of right now only) and,
 * (v0.3.0) below, one line about the user and the team (wallLine.ts) or nothing
 */
export interface InfoView {
  /** needs me for sure (the top bar's 等你); errors are counted apart */
  waiting: number;
  /** stopped on an error: a red "出错 N" segment, shown only when > 0 */
  error: number;
  maybe: number;
  working: number;
  /** "刚完成：花花 · 12月对账表.xlsx", "我 ↔ 花花", "你不在时：…" or null (an empty line) */
  line: WallLine | null;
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
  lamp: '#ffe6c2',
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
