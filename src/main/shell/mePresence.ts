/**
 * (v0.3.0) Is the computer in use? (docs/OFFICE.md §8.2) The pure decision behind my figure at
 * my desk: the system idle time (`powerMonitor.getSystemIdleTime()`, polled every 15 s), screen
 * lock / unlock and system sleep / wake. Nothing else is read: never what the person does, never
 * anything about the sessions.
 *
 * - away after `ME_AWAY_AFTER_MS` (5 min) without input, at once on screen lock or sleep
 * - present again on input (the idle time drops below the limit) or on unlock (typing the
 *   password is input)
 * - after a wake, input must be seen first: the idle counter may restart at 0 on wake, so a
 *   small idle time alone does not say somebody is there. Input after the wake shows as an idle
 *   time shorter than the time since the wake.
 * - unknown (null) until the first poll
 */

export const ME_POLL_MS = 15_000;
export const ME_AWAY_AFTER_MS = 5 * 60_000;

export interface PresenceState {
  /** last decision; null: not known yet */
  present: boolean | null;
  /** the screen is locked (lock-screen seen, unlock-screen not yet) */
  locked: boolean;
  /** the system is asleep, or woke at `wokeAt` and no input has been seen since */
  asleep: boolean;
  wokeAt?: number;
}

export const PRESENCE_START: PresenceState = { present: null, locked: false, asleep: false };

export type PresenceEvent =
  | { kind: 'poll'; idleSec: number; now: number }
  | { kind: 'lock' }
  | { kind: 'unlock' }
  | { kind: 'suspend' }
  | { kind: 'resume'; now: number };

function idleMsOf(idleSec: number): number {
  return Number.isFinite(idleSec) && idleSec > 0 ? idleSec * 1000 : 0;
}

export function stepPresence(s: PresenceState, e: PresenceEvent, awayAfterMs = ME_AWAY_AFTER_MS): PresenceState {
  switch (e.kind) {
    case 'lock':
      return { ...s, locked: true, present: false };
    case 'unlock':
      // the password was typed: someone is there (a sleep before the lock is over too)
      return { present: true, locked: false, asleep: false };
    case 'suspend':
      return { ...s, asleep: true, wokeAt: undefined, present: false };
    case 'resume':
      return { ...s, asleep: true, wokeAt: e.now, present: false };
    case 'poll': {
      const idleMs = idleMsOf(e.idleSec);
      let asleep = s.asleep;
      let wokeAt = s.wokeAt;
      if (asleep) {
        // still asleep (no resume seen yet): nothing to decide; woke: input since the wake?
        if (wokeAt === undefined || !(idleMs < e.now - wokeAt)) return { ...s, present: false };
        asleep = false;
        wokeAt = undefined;
      }
      if (s.locked) return { ...s, asleep, wokeAt, present: false };
      return { present: idleMs < awayAfterMs, locked: false, asleep, wokeAt };
    }
  }
}
