/**
 * "While you were away" detection (docs/WIDGET.md §7). The shell polls the system idle time
 * (`powerMonitor.getSystemIdleTime()`, seconds) every `AWAY_POLL_MS`; once the user has been idle
 * for `AWAY_MIN_MS` and then becomes active again, the widget gets `ui:returned`.
 *
 * `stepAway` is the pure decision (unit-tested); `AwayWatcher` drives it with a timer. A system
 * sleep also starts a stretch (`markSuspended`, powerMonitor 'suspend' / 'resume').
 */

export const AWAY_POLL_MS = 15_000;
export const AWAY_MIN_MS = 5 * 60_000;

export interface AwayState {
  /** epoch ms the current idle stretch began, once it has lasted >= AWAY_MIN_MS */
  awaySince?: number;
}

export interface AwayReturn {
  awayMs: number;
  since: number;
}

/**
 * One poll. `idleSec` = system idle time now. Away starts when idle reaches `minMs`; the user is
 * back as soon as the idle time drops below it again (any input resets the system counter).
 */
export function stepAway(state: AwayState, idleSec: number, now: number, minMs = AWAY_MIN_MS): { state: AwayState; returned?: AwayReturn } {
  const idleMs = Number.isFinite(idleSec) && idleSec > 0 ? idleSec * 1000 : 0;
  if (idleMs >= minMs) {
    // keep the earliest start of this stretch (the idle counter keeps growing while away)
    const since = state.awaySince ?? now - idleMs;
    return { state: { awaySince: Math.min(since, now - idleMs) } };
  }
  if (state.awaySince !== undefined) {
    // back: the stretch ended `idleMs` ago (the last input)
    const end = now - idleMs;
    const awayMs = Math.max(0, end - state.awaySince);
    // (v0.3.0) a stretch started by a system sleep can be short: only an absence of minMs counts
    return awayMs >= minMs ? { state: {}, returned: { awayMs, since: state.awaySince } } : { state: {} };
  }
  return { state };
}

/**
 * (v0.3.0) The system is going to sleep (powerMonitor 'suspend'): the stretch starts now, or
 * at the last input. Timers do not run during sleep and the idle counter may be small after
 * waking, so without this a sleep that began before 5 minutes of idle (lid closed) was never
 * seen. The 5-minute rule still applies when the user is back (stepAway). Screen lock is not
 * hooked: timers keep running while locked and the idle time keeps growing, so polling sees it.
 */
export function markSuspended(state: AwayState, idleSec: number, now: number): AwayState {
  const idleMs = Number.isFinite(idleSec) && idleSec > 0 ? idleSec * 1000 : 0;
  const since = now - idleMs;
  return { awaySince: state.awaySince === undefined ? since : Math.min(state.awaySince, since) };
}

export interface AwayWatcherDeps {
  idleSeconds: () => number;
  onReturned: (r: AwayReturn) => void;
  now?: () => number;
  pollMs?: number;
}

export class AwayWatcher {
  private state: AwayState = {};
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: AwayWatcherDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), this.deps.pollMs ?? AWAY_POLL_MS);
    this.timer.unref?.();
  }

  poll(): void {
    let idle = 0;
    try {
      idle = this.deps.idleSeconds();
    } catch {
      return;
    }
    const res = stepAway(this.state, idle, (this.deps.now ?? Date.now)());
    this.state = res.state;
    if (res.returned) this.deps.onReturned(res.returned);
  }

  /** powerMonitor 'suspend' */
  suspend(): void {
    let idle = 0;
    try {
      idle = this.deps.idleSeconds();
    } catch {
      /* treat as active */
    }
    this.state = markSuspended(this.state, idle, (this.deps.now ?? Date.now)());
  }

  /** powerMonitor 'resume': check at once instead of at the next tick */
  resume(): void {
    this.poll();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
