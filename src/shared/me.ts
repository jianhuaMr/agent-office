/**
 * (v0.3.0) "Me" in the office (docs/OFFICE.md §8.2, §8.5): the person's own seat, whether the
 * computer is in use, and do-not-disturb. The main process owns the state (src/main/shell/me.ts)
 * and pushes it to every window ('me:state'); the notifier reads it there.
 *
 * Presence is only "is this computer in use" (system idle time, screen lock, sleep). It never
 * says anything about what the person does, nor about the sessions.
 */
import type { AppearanceOverride } from './staff';

export type DndSource = 'manual' | 'schedule';

export interface DndState {
  active: boolean;
  /** epoch ms it ends; null: until turned off (or not active) */
  until: number | null;
  /** why it is on; null while off */
  source: DndSource | null;
}

export interface MeState {
  /** the computer is in use; null: cannot tell (just started, or presence turned off in Settings) */
  present: boolean | null;
  dnd: DndState;
}

export const DND_OFF: DndState = { active: false, until: null, source: null };
export const DEFAULT_ME_STATE: MeState = { present: null, dnd: DND_OFF };

/** whether my figure sits at the desk: unknown counts as present (for display only) */
export function meShownPresent(state: Pick<MeState, 'present'> | null | undefined): boolean {
  return state?.present !== false;
}

/** Settings → 我 */
export interface MeSettings {
  /** the name tag; '' = the default ("我" / "Me"). Never the OS user name. */
  name: string;
  /** the wardrobe (the same choices as the staff's) */
  appearance?: AppearanceOverride;
  /** watch whether the computer is in use; off: my figure always sits at the desk and nothing is polled */
  presence: boolean;
}

/** a daily quiet time, local wall-clock "HH:MM"; end <= start crosses midnight */
export interface DndSchedule {
  enabled: boolean;
  start: string;
  end: string;
}

export interface DndSettings {
  /** do-not-disturb turned on by hand with an end time (epoch ms); absent / 0: none */
  until?: number;
  /** turned off by hand during a scheduled stretch: the schedule stays quiet until this time (epoch ms) */
  skipUntil?: number;
  schedule: DndSchedule;
}

export const ME_NAME_MAX = 12;

export function defaultMeSettings(): MeSettings {
  return { name: '', presence: true };
}

export function defaultDndSettings(): DndSettings {
  return { schedule: { enabled: false, start: '12:00', end: '13:30' } };
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** minutes after midnight of a valid "HH:MM", else null */
export function hhmmMinutes(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = HHMM.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** "08:05" (local wall clock) of an epoch ms */
export function clockText(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** a name as stored: trimmed, one line, at most ME_NAME_MAX characters ('' = default) */
export function cleanMeName(v: unknown): string {
  if (typeof v !== 'string') return '';
  return Array.from(v.replace(/\s+/g, ' ').trim()).slice(0, ME_NAME_MAX).join('');
}

/**
 * How the end of do-not-disturb is said everywhere (tray, Settings): 'forever' (until turned off),
 * 'today' (an HH:MM later today) or 'tomorrow' (an HH:MM on a later day).
 */
export function dndUntilKind(until: number | null, now: number): 'forever' | 'today' | 'tomorrow' {
  if (until === null) return 'forever';
  const a = new Date(now);
  const b = new Date(until);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate() ? 'today' : 'tomorrow';
}
