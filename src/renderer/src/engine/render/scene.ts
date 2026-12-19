/**
 * Scene renderer: cached static layer (floor / walls / rugs), wall decor, z-sorted furniture +
 * characters, the light layer (lighting.ts) and head icons — all at native resolution into an
 * offscreen canvas. The engine blits it with an integer scale.
 *
 * (WP11) Visual hierarchy (docs/OFFICE.md §3.1): a quiet floor, resting empty desks, people with
 * a selective outline and a soft foot shadow, and the person waiting for the user standing in the
 * only saturated amber of the room (a ground halo, and the warmest light pool at night).
 */
import { needsMe } from '../../../../shared/attention';
import { LEGEND_COLOR } from '../../../../shared/legend';
import type { DepartmentTheme } from '../../../../shared/staff';
import type { AgentId } from '../../../../shared/types';
import { mixHex, PAL } from '../core/palette';
import { hash01 } from '../core/rng';
import { isWalkPose, type Pose } from '../sim/director';
import type { Carry } from '../sim/scripts';
import type { Actor } from '../sim/sim';
import { TILE, tileAt, type CeilingLightDef, type Facing, type WorldDef } from '../world/types';
import { animFor, CHAR_AX, CHAR_AY, frameIndex, frameRemaining, postureOf, quietTyping, spritesFor, type AnimDef, type Posture } from './characters';
import { LightPool, type AreaView, type Drawable, type FrameInfo } from './frame';
import { DELIVERY_BOX, DELIVERY_SLOT } from './deskItems';
import { buildFurniture, deliveryAnchor, PLATE, smallSprites, standDeskDrawable, type BuiltFurniture } from './furniture';
import { LightLayer, type BeamSource } from './lighting';
import { BUBBLE_H, headIconCanvas, ringCanvas, sweatCanvas, toolBadgeCanvas, zCanvases } from './icons';
import { bake } from './paint';
import { ctxOf, makeCanvas } from './pixbuf';

export interface SceneLayout {
  /** native canvas size */
  W: number;
  H: number;
  /** world origin inside the native canvas */
  ox: number;
  oy: number;
}

export const WIDGET_ISLAND = { w: 192, h: 80 } as const;
/**
 * (WP8) widget caption strip, world px relative to the island origin: 14 native px under the
 * island (native y 110..124); its text is drawn in screen space by the engine overlay.
 */
export const WIDGET_STRIP = { x: 0, y: 89, w: 192, h: 13 } as const;
/** (WP8) waiting longer than this gets a faint pulse ring (WIDGET.md §3) */
export const PULSE_AFTER_MS = 120_000;
/** (v0.3.0) one breath of the pulse ring outwards */
export const PULSE_PERIOD_MS = 2000;
/**
 * (v0.3.0) The slow clock. Two states can last all day: a long wait (needing the user for
 * PULSE_AFTER_MS or more) and a nap (a resting person asleep with a "zZ"). Their whole look —
 * the pulse ring, the sprite, the "!" / "?" bob, the sweat drops, the rising "zZ" — steps on
 * one clock shared by everyone in the scene: one step every 250 ms in the office (8 steps per
 * 2 s ring), every 500 ms in the widget (4 steps). A room where only these move then costs at
 * most 4 / 2 frames per second, however many people wait or sleep (docs/DESIGN.md §5.6).
 */
export const SLOW_STEP_MS = { office: 250, widget: 500 } as const;

/** whether `a` is in a long wait at sim time `t` (its pulse ring shows) */
export function isLongWait(a: Actor, t: number): boolean {
  return needsMe(a.level) && a.atSpot && !a.leaving && t - a.levelSince >= PULSE_AFTER_MS;
}

/** whether `a` naps at their place (the "zZ" rises) */
export function isNapping(a: Actor): boolean {
  return a.beh.headIcon === 'zz' && a.atSpot;
}

/**
 * (v0.3.0) whether `a` stands by the user's desk waiting for them (the asksMe beat): however long
 * it lasts, it steps on the slow clock from the first moment (docs/OFFICE.md §8.4)
 */
export function isVisitWait(a: Actor): boolean {
  return a.visitWait && a.atSpot;
}

/** whether everything about `a` steps on the slow clock at sim time `t` (a long wait, a nap, a wait by the user's desk) */
export function onSlowClock(a: Actor, t: number): boolean {
  return isNapping(a) || isLongWait(a, t) || isVisitWait(a);
}

/**
 * (v0.3.0) A person without a session, or the user, at their place: the pose is held (no blink,
 * no breathing) — no new behaviour, and an office where nobody works costs no frames.
 */
export function holdsStill(a: Actor): boolean {
  return (a.presence === 'unbound' || a.presence === 'me') && a.atSpot && !a.script;
}

export function slowStep(widget: boolean): number {
  return widget ? SLOW_STEP_MS.widget : SLOW_STEP_MS.office;
}

/** a "!" / "?" marker (and the widget's needs-me text bubble) bobs one pixel on this period */
export const BOB_PERIOD_MS = 300;
/** sweat drops fall one pixel per this many ms */
export const SWEAT_PERIOD_MS = 140;

/** whether the "!" / "?" (or the widget's needs-me bubble) of `a` is raised a pixel (1) or not (0) */
export function markerBob(a: Actor, simT: number, widget: boolean): number {
  if (onSlowClock(a, simT)) return Math.floor(simT / slowStep(widget)) % 2;
  return Math.floor(a.t / BOB_PERIOD_MS) % 2;
}

/** which of the 6 steps of its fall a sweat drop of `a` is at (5: none shown) */
export function sweatStep(a: Actor, simT: number, widget: boolean): number {
  if (onSlowClock(a, simT)) return Math.floor(simT / slowStep(widget)) % 6;
  return Math.floor(a.t / SWEAT_PERIOD_MS) % 6;
}

/** sim time `t` rounded down to the slow clock's last step */
export function slowTick(t: number, step: number): number {
  return Math.floor(t / step) * step;
}

/** the pulse ring's phase (0 … <1) at sim time `t`: stepped, 0.35 held in reduced motion */
export function pulsePhase(t: number, step: number, reduced: boolean): number {
  if (reduced) return 0.35;
  return (slowTick(t, step) % PULSE_PERIOD_MS) / PULSE_PERIOD_MS;
}

export function layoutFor(world: WorldDef): SceneLayout {
  // (WP8) native 210×124: the island (110) + the caption strip (14)
  if (world.name === 'widget') return { W: 210, H: 124, ox: 9, oy: 22 };
  return { W: world.cols * TILE, H: world.rows * TILE, ox: 0, oy: 0 };
}

/** Resolved drawing state of one character for the current frame (reused object). */
export interface ActorVisual {
  anim: AnimDef;
  fi: number;
  flip: boolean;
  posture: Posture;
  pose: Pose;
  facing: Facing;
  seated: boolean;
  /** world y of the top of the head */
  headTop: number;
  /** sprite rows >= clip are empty (seated behind a desk) */
  clip: number;
  /** (v0.3.0) ms of the actor's clock until `fi` changes (Infinity: a held frame) */
  untilNext: number;
}

/**
 * `focus`: focus mode — typing slows to a 2-frame loop and every other pose of an agent that does
 * not need the user holds still. `widget`: the widget's light 2-frame typing (WIDGET.md §3).
 * `simT`: sim time now; given, the sprite of a long wait or a nap steps on the slow clock (`SLOW_STEP_MS`).
 */
export function resolveVisual(a: Actor, reduced: boolean, out: ActorVisual, focus = false, widget = false, simT?: number): ActorVisual {
  const seated = a.atSpot && a.seat !== 'stand';
  const posture = postureOf(a.seat, seated);
  let pose: Pose = a.pose;
  const p = a.pose;
  if (a.micro === 'sip' && (p === 'idle' || p === 'drink' || p === 'look' || p === 'chat')) pose = 'drink';
  else if (a.micro === 'look' && seated && (p === 'idle' || p === 'think' || p === 'read')) pose = 'look';
  const facing: Facing = !seated && a.atSpot && a.micro === 'look' ? a.lookFacing : a.facing;
  let anim = animFor(posture, facing, pose);
  const typing = pose === 'type' || pose === 'typeFast';
  if (typing && (widget || focus)) anim = quietTyping(anim, focus);
  // a walk keeps its steps (any walking style: reduced and focus modes only send 'walk' anyway);
  // every other pose (stretch, putDown, book, …) holds its first frame there
  const walking = isWalkPose(pose);
  const still = reduced ? !walking : (focus && !typing && !walking && !needsMe(a.level)) || holdsStill(a);
  if (still) {
    out.fi = 0;
    out.untilNext = Infinity;
  } else if (simT !== undefined && onSlowClock(a, simT)) {
    // the actor's clock as it was at the slow clock's last step: it changes only on a step
    const step = slowStep(widget);
    const last = slowTick(simT, step);
    out.fi = frameIndex(anim, Math.max(0, a.t - (simT - last)));
    out.untilNext = last + step - simT;
  } else {
    out.fi = frameIndex(anim, a.t);
    out.untilNext = frameRemaining(anim, a.t);
  }
  const fi = out.fi;
  const fr = anim.frames[fi] ?? anim.frames[0]!;
  out.anim = anim;
  out.fi = fi;
  out.flip = facing === 'left';
  out.posture = posture;
  out.pose = pose;
  out.facing = facing;
  out.seated = seated;
  out.headTop = Math.round(a.y) - CHAR_AY + 3 + fr.hy;
  out.clip = Math.min(fr.clip, 26);
  return out;
}

export function newVisual(): ActorVisual {
  return { anim: animFor('stand', 'down', 'idle'), fi: 0, flip: false, posture: 'stand', pose: 'idle', facing: 'down', seated: false, headTop: 0, clip: 26, untilNext: Infinity };
}

/** world-space hit box of a character (sprite bounds, slightly inset) */
export function actorBox(a: Actor, v: ActorVisual, out: Float32Array): Float32Array {
  const x = Math.round(a.x);
  const y = Math.round(a.y) - CHAR_AY;
  out[0] = x - 6;
  out[1] = Math.min(y + 2, v.headTop - 2) - (a.beh.headIcon && a.beh.headIcon !== 'zz' && !a.textBubble ? BUBBLE_H + 2 : 0);
  out[2] = x + 6;
  out[3] = y + Math.min(v.clip, 26);
  return out;
}

// ------------------------------------------------------------------ static layer

/** (WP11) planks: lower contrast and saturation than before, so people read first (§3.1) */
const FLOOR = { a: '#d9bf9b', b: '#d4b994', c: '#ddc5a3', seam: '#cbb08c', joint: '#c4a782', knot: '#ceb38f' };
/** the widget island keeps the warmer planks (it is a small object on the user's desktop) */
const FLOOR_WARM = { a: '#dfaa72', b: '#d8a168', c: '#e4b27b', seam: '#c58f59', joint: '#b98149', knot: '#c99258' };

function drawPlanks(g: CanvasRenderingContext2D, X: number, Y: number, W: number, H: number, FLOOR = FLOOR_WARM): void {
  const PH = 4;
  const PL = 28;
  for (let row = 0; row * PH < H; row++) {
    const y = Y + row * PH;
    const shift = Math.floor(hash01(row, 3) * PL);
    for (let sx = -shift; sx < W; sx += PL) {
      const seg = Math.floor((sx + shift) / PL);
      const r = hash01(seg + 17, row);
      g.fillStyle = r < 0.34 ? FLOOR.a : r < 0.67 ? FLOOR.b : FLOOR.c;
      const x0 = Math.max(0, sx);
      const x1 = Math.min(W, sx + PL);
      g.fillRect(X + x0, y, x1 - x0, PH - 1);
      if (sx >= 0) {
        g.fillStyle = FLOOR.joint;
        g.fillRect(X + sx, y, 1, PH - 1);
      }
      if (r > 0.86 && x1 - x0 > 12) {
        g.fillStyle = FLOOR.knot;
        g.fillRect(X + x0 + 5 + Math.floor(r * 20) % 8, y + 1, 2, 1);
      }
    }
    g.fillStyle = FLOOR.seam;
    g.fillRect(X, y + PH - 1, W, 1);
  }
}

const RUGS: Record<number, readonly [string, string, string]> = {
  0: ['#c9b5d6', '#a68cb9', '#dccdea'],
  1: ['#b6d2c4', '#8db4a0', '#cfe5da'],
  2: ['#dcc6a4', '#baa07a', '#ecdcc0'],
  3: ['#b8c7e0', '#93a7c9', '#d0dbee'],
  10: ['#c98d6e', '#a9694c', '#e2b293'],
  9: ['#d7bba6', '#bc9d88', '#e6d1c0']
};

/** (WP11) area rugs by department theme: muted, so the people on them stay the subject */
const THEME_RUGS: Record<DepartmentTheme | 'temp', readonly [string, string, string]> = {
  finance: ['#bccbb4', '#a1b498', '#cfdbc8'],
  data: ['#b9c6da', '#9dadc6', '#cdd7e7'],
  docs: ['#d8cbb0', '#c0b092', '#e5dbc6'],
  engineering: ['#bebbcc', '#a3a0b6', '#d0cedb'],
  design: ['#d8bfc2', '#c1a3a8', '#e6d1d4'],
  general: ['#cdc8b8', '#b4ad99', '#ddd8cb'],
  temp: ['#c9c5d1', '#afaabb', '#d9d6df']
};

function drawRug(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, variant: number, colors?: readonly [string, string, string]): void {
  const [base, border, light] = colors ?? RUGS[variant] ?? RUGS[0]!;
  g.fillStyle = border;
  g.fillRect(x + 1, y, w - 2, h);
  g.fillRect(x, y + 1, w, h - 2);
  g.fillStyle = base;
  g.fillRect(x + 2, y + 2, w - 4, h - 4);
  g.fillStyle = light;
  for (let i = x + 4; i < x + w - 4; i += 2) {
    g.fillRect(i, y + 4, 1, 1);
    g.fillRect(i, y + h - 5, 1, 1);
  }
  for (let j = y + 4; j < y + h - 4; j += 2) {
    g.fillRect(x + 4, j, 1, 1);
    g.fillRect(x + w - 5, j, 1, 1);
  }
  if (variant === 10) {
    // runner: chevrons along the length
    g.fillStyle = light;
    for (let i = x + 10; i < x + w - 10; i += 10) {
      const cy = y + Math.floor(h / 2);
      g.fillRect(i, cy - 2, 1, 1);
      g.fillRect(i + 1, cy - 1, 1, 1);
      g.fillRect(i + 2, cy, 1, 1);
      g.fillRect(i + 1, cy + 1, 1, 1);
      g.fillRect(i, cy + 2, 1, 1);
    }
  }
  if (variant === 9) {
    // lounge rug: diamond motif
    g.fillStyle = light;
    for (let j = y + 10; j < y + h - 8; j += 12) {
      for (let i = x + 12; i < x + w - 10; i += 14) {
        g.fillRect(i, j - 2, 1, 1);
        g.fillRect(i - 1, j - 1, 3, 1);
        g.fillRect(i - 2, j, 5, 1);
        g.fillRect(i - 1, j + 1, 3, 1);
        g.fillRect(i, j + 2, 1, 1);
      }
    }
    g.fillStyle = border;
    for (let j = y + 3; j < y + h - 3; j += 3) {
      g.fillRect(x - 1, j, 1, 1);
      g.fillRect(x + w, j, 1, 1);
    }
  }
}

const WALL = { cap: '#3b2a3f', capHi: '#5b425f', paper: '#f4e4c8', stripe: '#eddabb', dot: '#e2cba6', paperM: '#e3ebdc', stripeM: '#d7e2d2' };

function drawBackWall(g: CanvasRenderingContext2D, world: WorldDef): void {
  const W = world.cols * TILE;
  const x0 = TILE;
  const x1 = W - TILE;
  const split = (world.meetingRoom ? world.meetingRoom.tx - 1 : world.cols) * TILE + 8;
  g.fillStyle = WALL.cap;
  g.fillRect(0, 0, W, 6);
  g.fillStyle = WALL.capHi;
  g.fillRect(x0, 5, x1 - x0, 1);
  // wallpaper (warm in the workspace, sage in the meeting room)
  g.fillStyle = WALL.paper;
  g.fillRect(x0, 6, split - x0, 28);
  g.fillStyle = WALL.paperM;
  g.fillRect(split, 6, x1 - split, 28);
  for (let x = x0 + 2; x < x1; x += 8) {
    g.fillStyle = x < split ? WALL.stripe : WALL.stripeM;
    g.fillRect(x, 6, 3, 28);
  }
  g.fillStyle = WALL.dot;
  for (let y = 11, k = 0; y < 32; y += 7, k++) for (let x = x0 + 6 + (k % 2) * 4; x < split; x += 8) g.fillRect(x, y, 1, 1);
  g.fillStyle = 'rgba(59,42,63,0.16)';
  g.fillRect(x0, 6, x1 - x0, 2);
  // chair rail + wainscot + baseboard
  g.fillStyle = PAL.cream2;
  g.fillRect(x0, 33, x1 - x0, 1);
  g.fillStyle = PAL.wood2;
  g.fillRect(x0, 34, x1 - x0, 2);
  g.fillStyle = PAL.plum2;
  g.fillRect(x0, 36, x1 - x0, 9);
  for (let x = x0 + 4; x < x1 - 4; x += 32) {
    g.fillStyle = PAL.plum1;
    g.fillRect(x, 37, 28, 1);
    g.fillRect(x, 37, 1, 7);
    g.fillStyle = PAL.plum3;
    g.fillRect(x + 1, 43, 27, 1);
    g.fillRect(x + 27, 38, 1, 6);
  }
  g.fillStyle = PAL.wood1;
  g.fillRect(x0, 45, x1 - x0, 3);
  g.fillStyle = PAL.wood2;
  g.fillRect(x0, 45, x1 - x0, 1);
  g.fillStyle = 'rgba(43,29,43,0.2)';
  g.fillRect(x0, 48, x1 - x0, 2);
}

function drawOuterWalls(g: CanvasRenderingContext2D, world: WorldDef): void {
  const W = world.cols * TILE;
  const H = world.rows * TILE;
  g.fillStyle = WALL.cap;
  g.fillRect(0, 0, TILE, H);
  g.fillRect(W - TILE, 0, TILE, H);
  g.fillRect(0, H - TILE, W, TILE);
  g.fillStyle = WALL.capHi;
  g.fillRect(TILE - 1, 5, 1, H - TILE - 5);
  g.fillRect(W - TILE, 5, 1, H - TILE - 5);
  g.fillRect(TILE - 1, H - TILE, W - 2 * TILE + 2, 1);
  g.fillStyle = 'rgba(43,29,43,0.16)';
  g.fillRect(TILE, 48, 2, H - TILE - 48);
  g.fillRect(W - TILE - 2, 48, 2, H - TILE - 48);
  // tiny rivets on the caps
  g.fillStyle = '#4a3550';
  for (let y = 24; y < H - TILE; y += 32) {
    g.fillRect(6, y, 3, 1);
    g.fillRect(W - 9, y, 3, 1);
  }
  for (let x = 24; x < W - TILE; x += 32) g.fillRect(x, H - 8, 3, 1);
}

function bakeOfficeStatic(world: WorldDef, L: SceneLayout, areas: readonly (AreaView | null)[]): HTMLCanvasElement {
  const c = makeCanvas(L.W, L.H);
  const g = ctxOf(c);
  drawPlanks(g, 0, 0, L.W, L.H, FLOOR);
  for (let ty = 0; ty < world.rows; ty++) {
    for (let tx = 0; tx < world.cols; tx++) {
      const t = tileAt(world, tx, ty);
      const x = tx * TILE;
      const y = ty * TILE;
      if (t === 'm') {
        g.fillStyle = '#a9b3c4';
        g.fillRect(x, y, TILE, TILE);
        g.fillStyle = '#a1abbd';
        for (let j = 0; j < TILE; j += 4) for (let i = (j / 4) % 2 ? 2 : 0; i < TILE; i += 4) g.fillRect(x + i, y + j, 2, 2);
      } else if (t === 'l' || (t === 'G' && world.meetingRoom && ty === world.meetingRoom.ty + world.meetingRoom.h && tileAt(world, tx, ty + 1) === 'l')) {
        // the lounge floor (its glass wall's tiles too, where the lounge lies right below them)
        for (let j = 0; j < 2; j++) {
          for (let i = 0; i < 2; i++) {
            g.fillStyle = (i + j + tx + ty) % 2 ? '#eee2cc' : '#e6d7bd';
            g.fillRect(x + i * 8, y + j * 8, 8, 8);
          }
        }
      } else if (t === 't') {
        g.fillStyle = '#a3a1b2';
        g.fillRect(x, y, TILE, TILE);
        g.fillStyle = '#b3b1c1';
        g.fillRect(x, y, TILE, 1);
        g.fillRect(x, y, 1, TILE);
        g.fillStyle = '#8f8da0';
        g.fillRect(x, y + TILE - 1, TILE, 1);
        g.fillRect(x + TILE - 1, y, 1, TILE);
      }
    }
  }
  // door mat in front of the elevator (the 'd' tiles)
  {
    let x0 = Infinity;
    let x1 = -1;
    let y0 = Infinity;
    let y1 = -1;
    for (let ty = 0; ty < world.rows; ty++) {
      for (let tx = 0; tx < world.cols; tx++) {
        if (tileAt(world, tx, ty) !== 'd') continue;
        x0 = Math.min(x0, tx);
        x1 = Math.max(x1, tx);
        y0 = Math.min(y0, ty);
        y1 = Math.max(y1, ty);
      }
    }
    if (x1 >= 0) {
      const mx = x0 * TILE + 2;
      const my = y0 * TILE + 3;
      const mw = (x1 - x0 + 1) * TILE - 4;
      const mh = (y1 - y0 + 1) * TILE - 6;
      g.fillStyle = '#5e4a46';
      g.fillRect(mx, my, mw, mh);
      g.fillStyle = '#7d625a';
      g.fillRect(mx + 2, my + 2, mw - 4, mh - 4);
      g.fillStyle = '#8e7268';
      for (let i = mx + 4; i < mx + mw - 4; i += 3) g.fillRect(i, my + 3, 1, mh - 6);
    }
  }
  for (const fd of world.furniture) {
    if (fd.kind === 'rug') drawRug(g, fd.tx * TILE + 3, fd.ty * TILE + 3, fd.w * TILE - 6, fd.h * TILE - 6, fd.variant ?? 0);
    // the study's rug: a low sage
    if (fd.kind === 'studyRug') drawRug(g, fd.tx * TILE + 3, fd.ty * TILE + 3, fd.w * TILE - 6, fd.h * TILE - 6, 0, ['#b4c2ae', '#94a48e', '#c9d4c3']);
  }
  // (WP11) a rug per department area in its theme colour; an empty area has none
  for (const area of world.areas) {
    const v = areas[area.index];
    if (!v) continue;
    const r = area.rug;
    // the long table stands on the bare floor (a rug of no size)
    if (r.w <= 0 || r.h <= 0) continue;
    drawRug(g, r.tx * TILE + 3, r.ty * TILE + 3, r.w * TILE - 6, r.h * TILE - 6, 0, THEME_RUGS[v.temp ? 'temp' : v.theme]);
  }
  // vertical glass partition (meeting room, west side): framed panes with a few reflections,
  // chunky jambs where the doorway opens, and the doorway itself a plain open gap (no leaf)
  const mr = world.meetingRoom;
  if (mr) {
    const gx = mr.tx - 1;
    const x = gx * TILE + 6;
    const bottom = mr.ty + mr.h;
    const jamb = (y: number): void => {
      g.fillStyle = PAL.ink;
      g.fillRect(x - 3, y - 2, 9, 5);
      g.fillStyle = PAL.grey3;
      g.fillRect(x - 2, y - 1, 7, 3);
    };
    for (let ty = mr.ty; ty < bottom; ) {
      if (tileAt(world, gx, ty) !== 'G') {
        ty++;
        continue;
      }
      let end = ty;
      while (end < bottom && tileAt(world, gx, end) === 'G') end++;
      const y0 = ty * TILE;
      const y1 = end * TILE;
      g.fillStyle = 'rgba(175,220,238,0.42)';
      g.fillRect(x - 4, y0, 12, y1 - y0);
      g.fillStyle = PAL.ink;
      g.fillRect(x - 5, y0, 1, y1 - y0);
      g.fillRect(x + 8, y0, 1, y1 - y0);
      for (let y = y0; y <= y1; y += TILE * 2) g.fillRect(x - 5, Math.min(y, y1 - 2), 14, 2);
      g.fillStyle = 'rgba(255,255,255,0.75)';
      for (let y = y0 + 4; y < y1 - 8; y += TILE * 2) {
        for (let i = 0; i < 6; i++) g.fillRect(x - 3 + Math.floor(i / 2), y + 10 - i * 2, 1, 2);
        for (let i = 0; i < 4; i++) g.fillRect(x + 2 + Math.floor(i / 2), y + 14 - i * 2, 1, 2);
      }
      // a jamb on each side of an opening
      if (ty > mr.ty) jamb(y0);
      if (end < bottom) jamb(y1);
      ty = end;
    }
    // the far jamb of a doorway that runs down to the room's south wall
    if (tileAt(world, gx, bottom - 1) !== 'G') jamb(bottom * TILE);
  }
  drawBackWall(g, world);
  drawOuterWalls(g, world);
  return c;
}

function bakeWidgetStatic(L: SceneLayout): HTMLCanvasElement {
  const c = makeCanvas(L.W, L.H);
  const g = ctxOf(c);
  const X = L.ox;
  const Y = L.oy;
  const w = WIDGET_ISLAND.w;
  const h = WIDGET_ISLAND.h;
  // soft shadow
  g.fillStyle = 'rgba(30,20,35,0.18)';
  g.fillRect(X + 5, Y + h + 6, w - 10, 2);
  g.fillStyle = 'rgba(30,20,35,0.1)';
  g.fillRect(X + 10, Y + h + 8, w - 20, 1);
  // slab thickness (front face)
  g.fillStyle = PAL.ink;
  g.fillRect(X, Y + h - 1, w, 7);
  g.fillRect(X + 1, Y + h + 6, w - 2, 1);
  g.fillStyle = PAL.wood2;
  g.fillRect(X + 1, Y + h, w - 2, 5);
  g.fillStyle = PAL.wood3;
  g.fillRect(X + 1, Y + h, w - 2, 1);
  g.fillStyle = PAL.wood1;
  g.fillRect(X + 1, Y + h + 4, w - 2, 1);
  for (let i = 14; i < w - 2; i += 22) g.fillRect(X + i, Y + h + 1, 1, 3);
  // top surface
  drawPlanks(g, X, Y, w, h);
  g.fillStyle = PAL.ink;
  g.fillRect(X, Y - 1, w, 1);
  g.fillRect(X - 1, Y, 1, h + 5);
  g.fillRect(X + w, Y, 1, h + 5);
  g.fillStyle = '#f0c48c';
  g.fillRect(X, Y, w, 1);
  g.fillStyle = 'rgba(120,70,40,0.25)';
  g.fillRect(X, Y + h - 2, w, 1);
  // rounded corners
  g.clearRect(X - 1, Y - 1, 1, 1);
  g.clearRect(X + w, Y - 1, 1, 1);
  g.clearRect(X - 1, Y + h + 5, 1, 2);
  g.clearRect(X + w, Y + h + 5, 1, 2);
  // small rug under the desks
  drawRug(g, X + 2 * TILE + 6, Y + 6, 8 * TILE - 12, h - 12, 1);
  return c;
}

/**
 * How bright a ceiling light pool is (0 … 1, before the hour's ceiling level): the meeting room's
 * only during a meeting; a group's (v0.3.0) full only over real work — someone there working,
 * waiting for the user or stuck (their desk lamp is on) — otherwise its dim `idle` glow.
 */
export function ceilingFactor(c: CeilingLightDef, f: Pick<FrameInfo, 'occ' | 'meetingLights'>): number {
  if (c.meeting) return f.meetingLights ? 1 : 0;
  if (!c.spots) return 1;
  for (let i = 0; i < c.spots.length; i++) {
    const a = f.occ.get(c.spots[i]!);
    if (a && a.beh.lamp !== 'off') return 1;
  }
  return c.idle ?? 0;
}

// ------------------------------------------------------------------ renderer

/** (WP11) ground halo under a person who needs the user (banded pixel ellipse) */
function haloSprite(color: string, rx: number, ry: number, strong: boolean): HTMLCanvasElement {
  return bake(rx * 2 + 1, ry * 2 + 1, (p) => {
    const g = p.g;
    g.fillStyle = color;
    for (let y = -ry; y <= ry; y++) {
      for (let x = -rx; x <= rx; x++) {
        const q = Math.sqrt((x * x) / (rx * rx) + (y * y) / (ry * ry));
        if (q > 1) continue;
        g.globalAlpha = strong ? (q < 0.55 ? 0.62 : q < 0.82 ? 0.78 : 1) : q < 0.6 ? 0.22 : q < 0.85 ? 0.3 : 0.42;
        // the strong halo's rim is a deeper amber, so it holds its edge on the warm floor
        g.fillStyle = strong && q >= 0.82 ? mixHex(color, '#b0650a', 0.45) : color;
        g.fillRect(x + rx, y + ry, 1, 1);
      }
    }
    g.globalAlpha = 1;
  });
}

/** soft foot shadow (two tones) */
const footShadow = (): HTMLCanvasElement =>
  bake(14, 5, (p) => {
    p.r(3, 0, 8, 5, 'rgba(43,29,43,0.14)').r(0, 1, 14, 3, 'rgba(43,29,43,0.14)');
    p.r(3, 1, 8, 3, 'rgba(43,29,43,0.14)').r(1, 2, 12, 1, 'rgba(43,29,43,0.1)');
  });

const SELECT = '#fffaf0';

export class SceneRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly layout: SceneLayout;
  readonly widget: boolean;
  /** widget: opaque-pixel mask of the static island (pointerOverContent) */
  readonly islandMask: Uint8Array | null;
  private readonly g: CanvasRenderingContext2D;
  private staticLayer: HTMLCanvasElement;
  private readonly mask: HTMLCanvasElement | null;
  private readonly built: BuiltFurniture;
  private readonly pool = new LightPool();
  private readonly presence = new LightPool();
  private readonly lights: LightLayer;
  private readonly sorted: Actor[] = [];
  private readonly vis = newVisual();
  private readonly sil: HTMLCanvasElement;
  private readonly silg: CanvasRenderingContext2D;
  private readonly rings: [HTMLCanvasElement, HTMLCanvasElement];
  private readonly halos: { waiting: HTMLCanvasElement; maybe: HTMLCanvasElement; error: HTMLCanvasElement };
  private readonly shadow = footShadow();
  /** world rects (x0, y0, x1, y1) of the name plates, by area index */
  private readonly plates: Float32Array;
  private keepClear = new Float32Array(0);
  private spaceVersion = -1;
  private standKey = '';
  /** the furniture's drawables + the standing desks in use, sorted by y */
  private drawList: readonly Drawable[];
  private areaKey = '';

  constructor(readonly world: WorldDef) {
    this.widget = world.name === 'widget';
    this.layout = layoutFor(world);
    const { W, H } = this.layout;
    this.canvas = makeCanvas(W, H);
    this.g = ctxOf(this.canvas);
    this.staticLayer = this.widget ? bakeWidgetStatic(this.layout) : bakeOfficeStatic(world, this.layout, []);
    this.mask = this.widget ? makeCanvas(W, H) : null;
    this.built = buildFurniture(world);
    this.drawList = this.built.drawables;
    this.sil = makeCanvas(16, 26);
    this.silg = ctxOf(this.sil);
    this.rings = [0, 1].map((k) =>
      bake(18, 8, (p) => {
        p.ellipse(9, 4, 8, 3, k ? SELECT : '#e8e2f4');
        p.g.globalCompositeOperation = 'destination-out';
        p.ellipse(9, 4, 6, 2, '#000');
        p.g.globalCompositeOperation = 'source-over';
      })
    ) as [HTMLCanvasElement, HTMLCanvasElement];
    this.halos = {
      waiting: haloSprite(LEGEND_COLOR.waiting, 13, 6, true),
      maybe: haloSprite(LEGEND_COLOR.maybeWaiting, 12, 5, false),
      error: haloSprite(LEGEND_COLOR.error, 12, 5, false)
    };
    this.plates = new Float32Array(world.areas.length * 4);
    world.areas.forEach((a, i) => {
      this.plates[i * 4] = a.plateX - PLATE.w / 2;
      this.plates[i * 4 + 1] = a.plateY;
      this.plates[i * 4 + 2] = a.plateX + PLATE.w / 2;
      this.plates[i * 4 + 3] = a.plateY + PLATE.h;
    });
    const beams: BeamSource[] = [];
    if (this.widget) {
      const data = ctxOf(this.staticLayer).getImageData(0, 0, W, H).data;
      const m = new Uint8Array(W * H);
      for (let i = 0; i < m.length; i++) m[i] = data[i * 4 + 3]! > 0 ? 1 : 0;
      this.islandMask = m;
    } else {
      this.islandMask = null;
      for (const fd of world.furniture) {
        if (fd.kind === 'window') beams.push({ x: fd.tx * TILE + 3, w: 24, y: 49, dir: 'down' });
        else if (fd.kind === 'sideWindow') beams.push({ x: fd.tx * TILE, w: fd.h * TILE - 12, y: fd.ty * TILE + 6, dir: 'left' });
      }
    }
    this.lights = new LightLayer(W, H, this.widget, beams);
  }

  /** drawables (furniture) — exposed for tests */
  get drawables(): readonly Drawable[] {
    return this.built.drawables;
  }

  /** the light map's static part was rebuilt this many times (perf checks) */
  get lightRebuilds(): number {
    return this.lights.rebuilds;
  }

  /** world rect of the name plate of `area` (x0, y0, x1, y1), shown or not */
  plateRect(area: number): [number, number, number, number] | null {
    const p = this.plates;
    if (area < 0 || area * 4 >= p.length) return null;
    return [p[area * 4]!, p[area * 4 + 1]!, p[area * 4 + 2]!, p[area * 4 + 3]!];
  }

  /** rebake the static layer when the areas' departments / themes change (rugs) */
  private syncSpace(f: FrameInfo): void {
    if (this.widget || f.spaceVersion === this.spaceVersion) return;
    this.spaceVersion = f.spaceVersion;
    // deliverables (box + "×N" badge) a head bubble must not cover
    const clear: number[] = [];
    for (const [spot, v] of f.desks) {
      if (!v.delivery) continue;
      const a = deliveryAnchor(this.world, spot, f.occ.has(spot), v.stand);
      // (with the "×N" badge on its top edge)
      if (a) clear.push(a[0] - DELIVERY_SLOT.w / 2, a[1] - DELIVERY_SLOT.h, a[0] + DELIVERY_SLOT.w / 2, a[1] + DELIVERY_BOX.down);
    }
    this.keepClear = Float32Array.from(clear);
    // overflow standing desks come and go with their people: merged into the sorted drawables
    let stand = '';
    for (const [spot, v] of f.desks) if (v.stand) stand += `${spot},`;
    if (stand !== this.standKey) {
      this.standKey = stand;
      const D = [...this.built.drawables];
      for (const [spot, v] of f.desks) if (v.stand) D.push(standDeskDrawable(spot, v.stand.x, v.stand.y));
      // a stable sort keeps the built order of equal y
      this.drawList = D.sort((a, b) => a.y - b.y);
    }
    let key = '';
    for (const v of f.areas) key += v ? `${v.temp ? 'temp' : v.theme},` : '-,';
    if (key === this.areaKey) return;
    this.areaKey = key;
    this.staticLayer = bakeOfficeStatic(this.world, this.layout, f.areas);
  }

  render(list: readonly Actor[], f: FrameInfo, selected: AgentId | null, hovered: AgentId | null): void {
    const g = this.g;
    const { W, H, ox, oy } = this.layout;
    this.syncSpace(f);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    if (this.widget) g.clearRect(0, 0, W, H);
    g.drawImage(this.staticLayer, 0, 0);
    g.setTransform(1, 0, 0, 1, ox, oy);
    // focus mode: the room holds still (screens, steam, blinking lamps) — agents keep their clocks;
    // (v0.3.0) otherwise the room runs on its own clock, which stands still while the office is
    // at rest (nobody walks or works: engine.ts, loop/scheduler.ts) so a static scene needs no frames
    const liveT = f.t;
    if (f.focus) f.t = f.focusT;
    else if (f.roomT !== undefined) f.t = f.roomT;
    for (const w of this.built.wall) w.draw(g, f);

    // characters sorted by foot y (insertion sort, reused array)
    const arr = this.sorted;
    arr.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (a.hidden || a.alpha <= 0.01) continue;
      let j = arr.length;
      arr.push(a);
      while (j > 0 && (arr[j - 1]!.y > a.y || (arr[j - 1]!.y === a.y && arr[j - 1]!.order > a.order))) {
        arr[j] = arr[j - 1]!;
        j--;
      }
      arr[j] = a;
    }
    const D = this.drawList;
    let i = 0;
    let j = 0;
    while (i < D.length || j < arr.length) {
      if (j >= arr.length || (i < D.length && D[i]!.y <= arr[j]!.y)) D[i++]!.draw(g, f);
      else {
        const a = arr[j++]!;
        // (WP11) the halo goes right under its person: over the chair and the floor around
        // them, under whatever stands in front
        this.drawHalo(g, a);
        this.drawActor(g, a, f, liveT, a.id === selected, a.id === hovered);
      }
    }
    // (WP11) the meeting room rests in the dark while unused (its glass keeps the reflections)
    const mr = this.world.meetingRoom;
    if (mr && !f.meetingLights) {
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = '#c4c2d8';
      g.fillRect(mr.tx * TILE, 0, mr.w * TILE, (mr.ty + mr.h) * TILE - 8);
      g.globalCompositeOperation = 'source-over';
    }

    // the light layer
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (this.mask) {
      const mg = ctxOf(this.mask);
      mg.globalCompositeOperation = 'copy';
      mg.drawImage(this.canvas, 0, 0);
      mg.globalCompositeOperation = 'source-over';
    }
    this.lighting(f, arr);
    if (this.mask) {
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(this.mask, 0, 0);
      g.globalCompositeOperation = 'source-over';
    }

    f.t = liveT;
    // head icons stay bright (after lighting)
    g.setTransform(1, 0, 0, 1, ox, oy);
    for (let k = 0; k < arr.length; k++) this.drawIcons(g, arr[k]!, f);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
  }

  private drawHalo(g: CanvasRenderingContext2D, a: Actor): void {
    if (a.leaving || a.alpha < 0.5) return;
    const img = a.level === 'waiting' ? this.halos.waiting : a.level === 'maybeWaiting' ? this.halos.maybe : a.level === 'error' ? this.halos.error : null;
    if (!img) return;
    // seated behind a desk the feet are hidden: the halo rings the chair and the body instead
    const behind = a.atSpot && a.seat === 'deskBehind';
    g.globalAlpha = a.alpha;
    g.drawImage(img, Math.round(a.x) - (img.width >> 1), Math.round(a.y) - (behind ? 11 : 3) - (img.height >> 1));
    g.globalAlpha = 1;
  }

  /**
   * `simT`: sim time. `f.t` is the room's clock while the room is drawn (frozen at rest, the focus
   * time in focus mode); a sprite on the slow clock steps on sim time, as loop/activity.ts declares
   * its next frame — on the room's clock the frame painted would not be the one declared.
   */
  private drawActor(g: CanvasRenderingContext2D, a: Actor, f: FrameInfo, simT: number, selected: boolean, hovered: boolean): void {
    const v = resolveVisual(a, f.reduced, this.vis, f.focus, this.widget, simT);
    const sp = spritesFor(a.app, a.accent);
    const x = Math.round(a.x);
    const y = Math.round(a.y);
    const s = smallSprites();
    g.globalAlpha = a.alpha;
    if (!v.seated) g.drawImage(this.shadow, x - 7, y - 3);
    // (v0.3.0) a helper sits on the same office chair as everyone (never a small stool)
    else if (a.seat === 'stool') g.drawImage(s.chairDown, x - 7, y - 17);
    if (selected && (!v.seated || v.posture === 'lap' || v.posture === 'sofa')) {
      const k = f.reduced ? 0 : Math.floor(f.t / 320) % 2;
      g.drawImage(this.rings[k]!, x - 9, y - 4);
    }
    if (selected || hovered) {
      // selection: a light outline instead of the dark one
      const img = sp.frame(v.anim, v.fi, v.flip);
      const sg = this.silg;
      sg.globalCompositeOperation = 'copy';
      sg.drawImage(img, 0, 0);
      sg.globalCompositeOperation = 'source-in';
      sg.fillStyle = SELECT;
      sg.fillRect(0, 0, 16, 26);
      sg.globalCompositeOperation = 'source-over';
      const ix = x - CHAR_AX;
      const iy = y - CHAR_AY;
      g.globalAlpha = a.alpha * (selected ? 1 : 0.8);
      g.drawImage(this.sil, ix - 1, iy);
      g.drawImage(this.sil, ix + 1, iy);
      g.drawImage(this.sil, ix, iy - 1);
      if (!v.seated) g.drawImage(this.sil, ix, iy + 1);
      g.globalAlpha = a.alpha;
      g.drawImage(img, ix, iy);
    } else {
      g.drawImage(sp.framed(v.anim, v.fi, v.flip), x - CHAR_AX - 1, y - CHAR_AY - 1);
    }
    if (a.carry) drawCarry(g, a.carry, v, x, y);
    g.globalAlpha = 1;
  }

  /** whether a world rect overlaps a shown name plate or a deliverable (no head icon ever covers one) */
  private overPlate(x0: number, y0: number, x1: number, y1: number, f: FrameInfo): boolean {
    const p = this.plates;
    for (let i = 0; i < f.areas.length && i * 4 < p.length; i++) {
      if (!f.areas[i]) continue;
      if (x0 < p[i * 4 + 2]! && x1 > p[i * 4]! && y0 < p[i * 4 + 3]! && y1 > p[i * 4 + 1]!) return true;
    }
    const k = this.keepClear;
    for (let i = 0; i + 3 < k.length; i += 4) if (x0 < k[i + 2]! && x1 > k[i]! && y0 < k[i + 3]! && y1 > k[i + 1]!) return true;
    return false;
  }

  private drawIcons(g: CanvasRenderingContext2D, a: Actor, f: FrameInfo): void {
    if (a.alpha < 0.5) return;
    const v = resolveVisual(a, f.reduced, this.vis, f.focus, this.widget, f.t);
    const b = a.beh;
    const cx = Math.round(a.x);
    const top = v.headTop;
    const t = a.t;
    if (isLongWait(a, f.t)) {
      // needed the user for over 2 minutes: a faint ring breathes outwards (2 s), never a flash;
      // it steps on the slow clock (8 / 4 steps a breath), so a wait all day stays cheap
      const color = a.level === 'error' ? LEGEND_COLOR.error : a.level === 'maybeWaiting' ? LEGEND_COLOR.maybeWaiting : LEGEND_COLOR.waiting;
      const ph = pulsePhase(f.t, slowStep(this.widget), f.reduced);
      const rx = 10 + Math.round(ph * 4);
      const ry = 9 + Math.round(ph * 3);
      g.globalAlpha = f.reduced ? 0.4 : 0.55 * (1 - ph);
      g.drawImage(ringCanvas(rx, ry, color), cx - rx, top + 6 - ry);
      g.globalAlpha = 1;
    }
    if (a.textBubble && b.headIcon !== 'zz') {
      // the overlay draws a text bubble (with the same marker) for this agent instead
    } else if (b.headIcon === 'zz') {
      if (a.atSpot) {
        const [big, small] = zCanvases();
        if (f.reduced) g.drawImage(big, cx + 3, top - 8);
        else {
          // rising on the slow clock (a nap can last all day)
          const zt = slowTick(f.t, slowStep(this.widget));
          for (let k = 0; k < 2; k++) {
            const ph = ((zt + k * 1000) % 2000) / 2000;
            g.globalAlpha = 1 - ph * 0.85;
            g.drawImage(k ? small : big, cx + 2 + Math.round(ph * 5), top - 4 - Math.round(ph * 10));
          }
          g.globalAlpha = 1;
        }
      }
    } else if (b.headIcon && (a.atSpot || b.headIcon === 'exclaim' || b.headIcon === 'question')) {
      const frame = b.headIcon === 'dots' ? (f.reduced ? 2 : Math.floor(t / 420) % 3) : 0;
      let bx = cx - 5;
      let by = top - BUBBLE_H - 2;
      if (!this.widget && this.overPlate(bx, by - 1, bx + 11, by + BUBBLE_H, f)) {
        // beside the head instead: the right side, else the left side
        by = top - 3;
        bx = this.overPlate(cx + 6, by - 1, cx + 17, by + BUBBLE_H, f) && !this.overPlate(cx - 17, by - 1, cx - 6, by + BUBBLE_H, f) ? cx - 17 : cx + 6;
      }
      if ((b.headIcon === 'exclaim' || b.headIcon === 'question') && !f.reduced) by -= markerBob(a, f.t, this.widget);
      g.drawImage(headIconCanvas(b.headIcon, frame), bx, by);
    }
    // the tool badge for anyone at work, seated or standing (a standing desk, the island's coffee spot)
    if (b.toolIcon && a.atSpot && a.snap.status === 'working') {
      g.drawImage(toolBadgeCanvas(b.toolIcon), cx + 5, top - 2);
    }
    if (b.sweat) {
      const k = f.reduced ? 0 : sweatStep(a, f.t, this.widget);
      if (k < 5) g.drawImage(sweatCanvas(), cx - 9, top + 3 + k);
    }
    if (v.pose === 'celebrate' && !f.reduced && b.headIcon === 'check') {
      // confetti
      for (let k = 0; k < 5; k++) {
        const ph = ((t + k * 260) % 1300) / 1300;
        const ang = k * 1.3 + 0.4;
        g.fillStyle = CONFETTI[k % CONFETTI.length]!;
        g.fillRect(cx + Math.round(Math.cos(ang) * (4 + ph * 9)), top - 4 + Math.round(-Math.sin(ang) * 5 + ph * ph * 12), 1, 1);
      }
    }
  }

  private lighting(f: FrameInfo, people: readonly Actor[]): void {
    const L = f.light;
    const pool = this.pool;
    const { ox, oy } = this.layout;
    pool.clear();
    // the widget gets no ceiling pools: overall ambient + small desk-lamp halos only
    if (L.ceiling > 0.01 && !this.widget) {
      for (const c of this.built.ceiling) {
        const k = ceilingFactor(c, f);
        if (k > 0) pool.add(c.x, c.y, c.r, '#ffd9a0', c.a * L.ceiling * k);
      }
    }
    const D = this.drawList;
    for (let i = 0; i < D.length; i++) D[i]!.lights?.(pool, f);
    if (L.darkness > 0.05) {
      for (const w of this.built.wall) w.lights?.(pool, f);
      // name plates are lit signs: readable at any hour
      const p = this.plates;
      for (let i = 0; i < f.areas.length && i * 4 < p.length; i++) {
        if (!f.areas[i]) continue;
        // two small pools along the sign: it reads, but does not spotlight an empty area
        const third = (p[i * 4 + 2]! - p[i * 4]!) / 3;
        pool.add(p[i * 4]! + third, p[i * 4 + 1]! + 5, 15, '#efe9f6', 0.6);
        pool.add(p[i * 4]! + 2 * third, p[i * 4 + 1]! + 5, 15, '#efe9f6', 0.6);
      }
    }
    // people stay readable at any hour; the one waiting stands in the warmest pool of the room
    const pr = this.presence;
    pr.clear();
    if (!this.widget) {
      const night = L.darkness > 0.05;
      for (let i = 0; i < people.length; i++) {
        const a = people[i]!;
        if (a.alpha < 0.5) continue;
        const x = Math.round(a.x);
        const y = Math.round(a.y);
        // (r >= 20: also bloomed, by day too — LightLayer.apply)
        if (a.level === 'waiting' && !a.leaving) pr.add(x, y - 8, 30, LEGEND_COLOR.waiting, 0.95);
        else if (a.level === 'maybeWaiting' && !a.leaving) pr.add(x, y - 8, 20, LEGEND_COLOR.maybeWaiting, 0.55);
        else if (a.level === 'error' && !a.leaving) pr.add(x, y - 8, 20, '#ff8a80', 0.55);
        if (night) pr.add(x, y - 12, 13, '#d8d2ee', 0.5 * L.darkness);
      }
    }
    this.lights.apply(this.g, L, pool, pr, ox, oy);
  }
}

const CONFETTI = ['#ea8296', '#78d3bf', '#76abe0', '#a9d46b', '#fbf0d9'] as const;

/**
 * (v0.3.0) What a person carries in a beat (sim/scripts.ts): a document, a notebook (a question),
 * the document with its ✓, the grey document of a request that is gone, the result of a turn.
 * No amber: that colour is the waiting person's halo alone.
 */
let carrySprites: Record<Carry, HTMLCanvasElement> | null = null;

function carrySprite(c: Carry): HTMLCanvasElement {
  if (!carrySprites) {
    const O = PAL.ink;
    const paper = (fill: string, line: string) =>
      bake(5, 6, (p) => {
        p.box(0, 0, 5, 6, fill, O);
        p.hl(1, 2, 3, line).hl(1, 3, 2, line);
      });
    carrySprites = {
      doc: paper('#fbf6ea', '#9b98ad'),
      notebook: bake(5, 6, (p) => {
        p.box(0, 0, 5, 6, '#4f6a9a', O);
        p.vl(1, 1, 4, '#3a4f78').px(3, 2, '#dfe6f2');
      }),
      docOk: bake(5, 6, (p) => {
        p.box(0, 0, 5, 6, '#fbf6ea', O);
        p.px(1, 3, '#3f9a5a').px(2, 4, '#3f9a5a').px(3, 3, '#3f9a5a').px(3, 2, '#3f9a5a');
      }),
      docGrey: paper('#c9c6d2', '#8f8c9e'),
      // a request that may be running now: the document with a grey "?" (never amber)
      docMaybe: bake(5, 7, (p) => {
        p.box(0, 0, 5, 7, '#fbf6ea', O);
        p.hl(1, 1, 3, '#7d7a8c').px(3, 2, '#7d7a8c').px(2, 3, '#7d7a8c').px(2, 5, '#7d7a8c');
      }),
      result: bake(5, 6, (p) => {
        p.box(0, 0, 5, 6, '#fbf6ea', O);
        p.r(1, 1, 3, 1, LEGEND_COLOR.delivered).hl(1, 3, 3, '#9b98ad');
      })
    };
  }
  return carrySprites[c];
}

/** the ✓ that the held document gets when the user allowed it */
let checkMark: HTMLCanvasElement | null = null;

function drawCarry(g: CanvasRenderingContext2D, c: Carry, v: ActorVisual, x: number, y: number): void {
  if (isWalkPose(v.pose)) {
    // in the hand on the viewer's side (from behind: beside the body)
    const dx = v.facing === 'left' ? -7 : v.facing === 'right' ? 3 : v.facing === 'up' ? 4 : 2;
    g.drawImage(carrySprite(c), x + dx, y - 12);
    return;
  }
  // holding the document up: it gets its ✓ (the pose draws the document itself)
  if (c === 'docOk' && v.pose === 'holdFile') {
    checkMark ??= bake(5, 4, (p) => {
      p.px(0, 1, '#3f9a5a').px(1, 2, '#3f9a5a').px(2, 3, '#3f9a5a').px(3, 2, '#3f9a5a').px(4, 1, '#3f9a5a').px(4, 0, '#3f9a5a');
    });
    g.drawImage(checkMark, x - 2, v.headTop + 14);
  }
}
