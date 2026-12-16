/**
 * "While you were away" detection (docs/WIDGET.md §7). The shell polls the system idle time
 * (`powerMonitor.getSystemIdleTime()`, seconds) every `AWAY_POLL_MS`; once the user has been idle
 * for `AWAY_MIN_MS` and then becomes active again, the widget gets `ui:returned`.
 *
 * `stepAway` is the pure decision (unit-tested); `AwayWatcher` drives it with a timer.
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
    return { state: {}, returned: { awayMs: Math.max(0, end - state.awaySince), since: state.awaySince } };
  }
  return { state };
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

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
