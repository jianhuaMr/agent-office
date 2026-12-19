/**
 * (v0.3.0) What the people in the scene need from the frame loop (pure, no DOM): whether anyone
 * moved, whether a continuous effect is on screen, when the next discrete change is due, and a
 * signature of everything about them a frame shows (loop/scheduler.ts decides from these).
 *
 * The rules mirror what render/scene.ts (`drawIcons`) and the engine's overlay draw — keep them
 * in step: an effect drawn from a clock must either be `ambient` here or declare its next change.
 */
import { needsMe } from '../../../../shared/attention';
import { newVisual, PULSE_AFTER_MS, resolveVisual } from '../render/scene';
import type { Actor } from '../sim/sim';
import { nextBoundary } from './scheduler';

/** "…" dots on a thinking head (scene.ts drawIcons) */
export const DOTS_PERIOD_MS = 420;
/** a "!" / "?" marker and the widget's needs-me bubble bob */
export const BOB_PERIOD_MS = 300;
/** sweat drops */
export const SWEAT_PERIOD_MS = 140;
/** an office speech bubble fades out over its last 400 ms (engine.ts drawOverlay) */
export const BUBBLE_FADE_MS = 400;

export interface ScanOptions {
  reduced: boolean;
  focus: boolean;
  widget: boolean;
  /** sim time now (ms) */
  time: number;
}

export interface SceneActivity {
  /** someone visible is at work (status working, not unconfirmed): the room's own animations run */
  working: boolean;
  /** a continuous effect is on screen (a sleeper's "zZ", a long wait's pulse ring, confetti, a fading bubble) */
  ambient: boolean;
  /** ms of sim time until the next discrete change of a person (Infinity: none) */
  nextIn: number;
}

export function newActivity(): SceneActivity {
  return { working: false, ambient: false, nextIn: Infinity };
}

function shown(a: Actor): boolean {
  return !a.hidden && a.alpha > 0.01;
}

export class ActivityTracker {
  /** x, y, alpha, hidden at the last `mark` */
  private readonly pos = new WeakMap<Actor, Float64Array>();
  private readonly vis = newVisual();
  private cur: unknown[] = [];
  private committed: unknown[] = [];
  private curLen = 0;
  private committedLen = -1;

  /** remember where everyone is (call before advancing the simulation) */
  mark(list: readonly Actor[]): void {
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      let p = this.pos.get(a);
      if (!p) {
        p = new Float64Array(4);
        this.pos.set(a, p);
      }
      p[0] = a.x;
      p[1] = a.y;
      p[2] = a.alpha;
      p[3] = a.hidden ? 1 : 0;
    }
  }

  /** whether anyone moved, faded, appeared or was folded away since `mark` */
  moved(list: readonly Actor[]): boolean {
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      const p = this.pos.get(a);
      if (!p) return true;
      if (p[0] !== a.x || p[1] !== a.y || p[2] !== a.alpha || p[3] !== (a.hidden ? 1 : 0)) return true;
    }
    return false;
  }

  /** what the people need: working, continuous effects, the next discrete change */
  scan(list: readonly Actor[], o: ScanOptions, out: SceneActivity): SceneActivity {
    out.working = false;
    out.ambient = false;
    let next = Infinity;
    const v = this.vis;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (!shown(a)) continue;
      if (a.snap.status === 'working' && a.level !== 'unconfirmed') out.working = true;
      // the sprite: its next frame (breathing, a blink, typing …)
      resolveVisual(a, o.reduced, v, o.focus, o.widget);
      if (v.untilNext < next) next = v.untilNext;
      if (a.alpha < 0.5) continue;
      const b = a.beh;
      // a long wait's pulse ring: starts PULSE_AFTER_MS into the level, then breathes continuously
      if (needsMe(a.level) && a.atSpot && !a.leaving) {
        const left = a.levelSince + PULSE_AFTER_MS - o.time;
        if (left > 0) next = Math.min(next, left);
        else if (!o.reduced) out.ambient = true;
      }
      if (!o.reduced) {
        if (a.textBubble && b.headIcon !== 'zz') {
          // the widget's text bubble bobs like the "!" it replaces (engine.ts drawHud)
          if (o.widget && a.level !== 'working') next = Math.min(next, nextBoundary(a.t, BOB_PERIOD_MS) - a.t);
        } else if (b.headIcon === 'zz') {
          if (a.atSpot) out.ambient = true;
        } else if (b.headIcon === 'dots') {
          if (a.atSpot) next = Math.min(next, nextBoundary(a.t, DOTS_PERIOD_MS) - a.t);
        } else if (b.headIcon === 'exclaim' || b.headIcon === 'question') {
          next = Math.min(next, nextBoundary(a.t, BOB_PERIOD_MS) - a.t);
        }
        if (b.sweat) next = Math.min(next, nextBoundary(a.t, SWEAT_PERIOD_MS) - a.t);
        if (v.pose === 'celebrate' && b.headIcon === 'check') out.ambient = true;
      }
      // an office speech bubble: shown until bubbleUntil, fading over its last 400 ms
      if (!o.widget && a.bubble) {
        const left = a.bubbleUntil - o.time;
        if (o.reduced) next = Math.min(next, Math.max(0, left));
        else if (left > BUBBLE_FADE_MS) next = Math.min(next, left - BUBBLE_FADE_MS);
        else out.ambient = true;
      }
    }
    out.nextIn = next;
    return out;
  }

  /**
   * Signature of everything about the people a frame shows; true when it differs from the one
   * last `commit`ted (the last painted frame). `extra`: scene values outside the people.
   */
  differs(list: readonly Actor[], o: ScanOptions, extra: readonly unknown[]): boolean {
    const s = this.cur;
    let n = 0;
    const v = this.vis;
    for (let i = 0; i < extra.length; i++) s[n++] = extra[i];
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      s[n++] = a;
      s[n++] = a.hidden;
      if (a.hidden) continue;
      resolveVisual(a, o.reduced, v, o.focus, o.widget);
      s[n++] = Math.round(a.x);
      s[n++] = Math.round(a.y);
      s[n++] = Math.round(a.alpha * 255);
      s[n++] = v.anim;
      s[n++] = v.fi;
      s[n++] = v.flip;
      s[n++] = a.atSpot;
      s[n++] = a.seat;
      s[n++] = a.phase;
      s[n++] = a.level;
      s[n++] = a.snap;
      s[n++] = a.beh.headIcon;
      s[n++] = a.beh.toolIcon;
      s[n++] = a.beh.screen;
      s[n++] = a.beh.lamp;
      s[n++] = a.beh.sweat;
      s[n++] = a.bubble;
      s[n++] = a.textBubble;
      s[n++] = a.placed;
      s[n++] = a.children;
      s[n++] = a.leaving;
      s[n++] = a.app;
    }
    this.curLen = n;
    if (n !== this.committedLen) return true;
    const c = this.committed;
    for (let i = 0; i < n; i++) if (s[i] !== c[i]) return true;
    return false;
  }

  /** the last `differs` signature is what is on screen now */
  commit(): void {
    const t = this.committed;
    this.committed = this.cur;
    this.cur = t;
    this.committedLen = this.curLen;
  }
}
