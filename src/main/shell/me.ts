/**
 * (v0.3.0) "Me" in the main process (docs/OFFICE.md §8.2, §8.5): whether the computer is in use
 * (mePresence.ts) and do-not-disturb (dnd.ts), as one `MeState` (src/shared/me.ts).
 *
 * Other main modules read it with `meState()` / `onMeState(cb)` (the notifier holds notifications
 * while do-not-disturb is on); the shell starts the controller (`startMe`), pushes every change to
 * the windows ('me:state') and feeds presence to the collaboration record
 * (`registry.setMePresent`). Electron-free: the idle time, the power events, the clock and the
 * settings store are injected (unit tests drive them).
 */
import { DEFAULT_ME_STATE, defaultMeSettings, type MeState } from '@shared/me';
import type { SettingsStore } from '../contracts';
import { applyDndChoice, decideDnd, staleDndKeys, type DndChoice } from './dnd';
import { ME_POLL_MS, PRESENCE_START, stepPresence, type PresenceEvent, type PresenceState } from './mePresence';

/* ------------------------------ module-level API ------------------------------ */

let current: MeState = DEFAULT_ME_STATE;
const listeners = new Set<(s: MeState) => void>();

/** the person's state now (presence unknown and do-not-disturb off until the shell starts it) */
export function meState(): MeState {
  return current;
}

/** called with every change of `meState()`; returns the unsubscribe */
export function onMeState(cb: (s: MeState) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function publish(next: MeState, log: (line: string) => void): void {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  for (const cb of [...listeners]) {
    try {
      cb(next);
    } catch (err) {
      log(`me listener failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/* --------------------------------- controller --------------------------------- */

/** the power events presence listens to (Electron's powerMonitor) */
export type PowerEvent = 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume';

export interface MeDeps {
  settings: SettingsStore;
  /** seconds since the last input (powerMonitor.getSystemIdleTime) */
  idleSeconds: () => number;
  /** subscribe to a power event; returns the unsubscribe */
  onPower: (event: PowerEvent, cb: () => void) => () => void;
  now?: () => number;
  pollMs?: number;
  log?: (line: string) => void;
}

export interface MeController {
  state(): MeState;
  /** a choice of the tray's "勿扰" submenu */
  chooseDnd(choice: DndChoice): void;
  /** poll the idle time now (tests; the timer does it every 15 s) */
  poll(): void;
  dispose(): void;
}

export function startMe(deps: MeDeps): MeController {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((l: string) => console.log(`[me] ${l}`));
  const { settings } = deps;
  let presence: PresenceState = PRESENCE_START;
  let forever = false;
  let disposed = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let dndTimer: ReturnType<typeof setTimeout> | null = null;

  const watching = (): boolean => (settings.get().me ?? defaultMeSettings()).presence;

  function recompute(): void {
    if (disposed) return;
    const t = now();
    const d = decideDnd({ settings: settings.get().dnd, forever }, t);
    if (dndTimer) clearTimeout(dndTimer);
    dndTimer = null;
    if (d.nextChange !== null) {
      // setTimeout holds at most ~24.8 days; a sleep delays it (resume decides again)
      dndTimer = setTimeout(recompute, Math.min(Math.max(0, d.nextChange - t) + 50, 2 ** 31 - 1));
      dndTimer.unref?.();
    }
    publish({ present: watching() ? presence.present : null, dnd: d.state }, log);
  }

  function step(e: PresenceEvent): void {
    if (disposed || !watching()) return;
    presence = stepPresence(presence, e);
    recompute();
  }

  function poll(): void {
    if (disposed || !watching()) return;
    let idle = 0;
    try {
      idle = deps.idleSeconds();
    } catch {
      idle = 0;
    }
    step({ kind: 'poll', idleSec: idle, now: now() });
  }

  function syncWatching(): void {
    if (watching()) {
      if (!pollTimer) {
        presence = PRESENCE_START;
        pollTimer = setInterval(poll, deps.pollMs ?? ME_POLL_MS);
        pollTimer.unref?.();
        poll();
      }
    } else if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
      presence = PRESENCE_START;
    }
    recompute();
  }

  // stored ends that have passed while the app was closed mean nothing any more
  const stale = staleDndKeys(settings.get().dnd, now());
  if (stale.until || stale.skipUntil) settings.update({ dnd: { ...(stale.until ? { until: 0 } : {}), ...(stale.skipUntil ? { skipUntil: 0 } : {}) } });

  const offs = [
    deps.onPower('lock-screen', () => step({ kind: 'lock' })),
    deps.onPower('unlock-screen', () => step({ kind: 'unlock' })),
    deps.onPower('suspend', () => step({ kind: 'suspend' })),
    deps.onPower('resume', () => {
      step({ kind: 'resume', now: now() });
      recompute(); // timers did not run while asleep
    }),
    settings.onChange((next, prev) => {
      if ((next.me?.presence ?? true) !== (prev.me?.presence ?? true)) syncWatching();
      else if (JSON.stringify(next.dnd) !== JSON.stringify(prev.dnd)) recompute();
    })
  ];
  syncWatching();

  return {
    state: () => current,
    chooseDnd(choice) {
      if (disposed) return;
      const r = applyDndChoice(choice, settings.get().dnd, now());
      forever = r.forever;
      settings.update({ dnd: { until: r.until ?? 0, skipUntil: r.skipUntil ?? 0 } });
      recompute();
      log(`do-not-disturb: ${choice}`);
    },
    poll,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of offs) off();
      if (pollTimer) clearInterval(pollTimer);
      if (dndTimer) clearTimeout(dndTimer);
      pollTimer = dndTimer = null;
      // a later start (tests) begins from "unknown, off" again
      publish(DEFAULT_ME_STATE, log);
    }
  };
}
