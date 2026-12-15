/**
 * DemoSource — runs a DemoScenario according to `settings.demoMode`:
 *   'on'   : always
 *   'auto' : only while no non-demo agent is in the office (status != offline),
 *            re-evaluated every few seconds
 *   'off'  : never
 * Stopping the demo ends every demo session (`session.end` -> they walk out).
 */
import type { NormalizedEvent } from '@shared/events';
import type { Locale, Settings } from '@shared/types';
import { DemoScenario } from './model/demo';

export interface DemoSourceOptions {
  emit: (es: NormalizedEvent[]) => void;
  /** true while a real (non-demo) agent is present */
  hasRealAgents: () => boolean;
  locale: () => Locale;
  now?: () => number;
  /** tick interval (ms, default 1000) */
  tickMs?: number;
  /** 'auto' re-evaluation interval (ms, default 3000) */
  evaluateMs?: number;
  seed?: number;
}

export class DemoSource {
  private readonly opts: DemoSourceOptions;
  private readonly clock: () => number;
  private mode: Settings['demoMode'] = 'off';
  private scenario: DemoScenario | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastEval = Number.NEGATIVE_INFINITY;
  private enabled = false;

  constructor(opts: DemoSourceOptions) {
    this.opts = opts;
    this.clock = opts.now ?? (() => Date.now());
  }

  get running(): boolean {
    return this.scenario !== undefined;
  }

  /** Start ticking (call once the initial transcript load is done). */
  start(mode: Settings['demoMode']): void {
    this.mode = mode;
    this.enabled = true;
    if (!this.timer) {
      this.timer = setInterval(() => this.tick(), this.opts.tickMs ?? 1000);
      this.timer.unref?.();
    }
    this.evaluate(true);
  }

  setMode(mode: Settings['demoMode']): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (this.enabled) this.evaluate(true);
  }

  /** One step: (re)evaluate 'auto' and emit due scenario events. Public for tests. */
  tick(now: number = this.clock()): void {
    if (!this.enabled) return;
    if (now - this.lastEval >= (this.opts.evaluateMs ?? 3000)) this.evaluate(false, now);
    if (this.scenario) {
      const es = this.scenario.advance(now);
      if (es.length) this.opts.emit(es);
    }
  }

  stop(): void {
    this.enabled = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.end(this.clock());
  }

  private evaluate(force: boolean, now: number = this.clock()): void {
    this.lastEval = now;
    const want = this.mode === 'on' || (this.mode === 'auto' && !this.opts.hasRealAgents());
    if (want && !this.scenario) {
      this.scenario = new DemoScenario({ startAt: now, seed: this.opts.seed, locale: this.opts.locale() });
      const es = this.scenario.advance(now);
      if (es.length) this.opts.emit(es);
    } else if (!want && this.scenario) {
      this.end(now);
    } else if (force && this.scenario) {
      this.scenario.locale = this.opts.locale();
    }
  }

  private end(now: number): void {
    const sc = this.scenario;
    if (!sc) return;
    this.scenario = undefined;
    const es = sc.endAll(now);
    if (es.length) this.opts.emit(es);
  }
}
