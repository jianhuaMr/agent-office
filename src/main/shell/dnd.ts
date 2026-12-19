/**
 * (v0.3.0) Do-not-disturb, the pure part (docs/OFFICE.md §8.5). The operating system's own focus
 * / do-not-disturb state cannot be read reliably on every platform, so nothing is guessed from it:
 * the office has its own, turned on from the tray / menu bar ("勿扰 ▸ 1 小时 / 到明天早上 /
 * 直到我关掉 / 关闭") or by an optional daily schedule in Settings.
 *
 * All wall-clock times are local and built with the `Date(y, m, d, h, min)` constructor, so a
 * daylight-saving change moves them the way the clock on the wall moves (a schedule from 12:00
 * still starts at 12:00 local on the day of the change).
 */
import { hhmmMinutes, type DndSchedule, type DndSettings, type DndState, DND_OFF } from '@shared/me';

export type DndChoice = 'hour' | 'morning' | 'forever' | 'off';

/** "到明天早上": the next 08:00 local */
export const DND_MORNING_HOUR = 8;

function localAt(base: Date, dayOffset: number, minutes: number): number {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, Math.floor(minutes / 60), minutes % 60, 0, 0).getTime();
}

/** the next 08:00 local after `now` (today's when it is still to come) */
export function nextMorning(now: number): number {
  const d = new Date(now);
  const today = localAt(d, 0, DND_MORNING_HOUR * 60);
  return today > now ? today : localAt(d, 1, DND_MORNING_HOUR * 60);
}

/**
 * The scheduled stretch `now` falls in ({ start, end } epoch ms), or null. An end at or before
 * the start crosses midnight (22:00–07:00); start === end is no stretch at all.
 */
export function scheduleWindowAt(schedule: DndSchedule | undefined, now: number): { start: number; end: number } | null {
  if (!schedule?.enabled) return null;
  const s = hhmmMinutes(schedule.start);
  const e = hhmmMinutes(schedule.end);
  if (s === null || e === null || s === e) return null;
  const d = new Date(now);
  const cross = e <= s ? 1 : 0;
  // a stretch that started yesterday (crossing midnight) or today
  for (const day of [-1, 0]) {
    const start = localAt(d, day, s);
    const end = localAt(d, day + cross, e);
    if (start <= now && now < end) return { start, end };
  }
  return null;
}

/** the next start of a scheduled stretch after `now`, or null (no schedule) */
export function nextScheduleStart(schedule: DndSchedule | undefined, now: number): number | null {
  if (!schedule?.enabled) return null;
  const s = hhmmMinutes(schedule.start);
  const e = hhmmMinutes(schedule.end);
  if (s === null || e === null || s === e) return null;
  const d = new Date(now);
  for (const day of [0, 1, 2]) {
    const start = localAt(d, day, s);
    if (start > now) return start;
  }
  return null;
}

export interface DndInputs {
  settings: DndSettings | undefined;
  /** "直到我关掉": on until turned off (kept in memory: a restart ends it) */
  forever: boolean;
}

export interface DndDecision {
  state: DndState;
  /** when to decide again (epoch ms), or null: only a change of the inputs changes it */
  nextChange: number | null;
}

/**
 * Whether do-not-disturb is on at `now`. Turned on by hand wins over the schedule (it is the
 * later, explicit choice); a stretch turned off by hand (`skipUntil`) stays off to its end.
 */
export function decideDnd(input: DndInputs, now: number): DndDecision {
  const set = input.settings;
  const window = scheduleWindowAt(set?.schedule, now);
  const skipped = window !== null && typeof set?.skipUntil === 'number' && set.skipUntil >= window.end;
  const nextStart = nextScheduleStart(set?.schedule, now);
  if (input.forever) return { state: { active: true, until: null, source: 'manual' }, nextChange: null };
  const until = set?.until;
  if (typeof until === 'number' && until > now) {
    // a scheduled stretch that goes on past the manual end takes over then
    return { state: { active: true, until, source: 'manual' }, nextChange: until };
  }
  if (window && !skipped) return { state: { active: true, until: window.end, source: 'schedule' }, nextChange: window.end };
  const next = [window?.end ?? null, nextStart].filter((x): x is number => x !== null);
  return { state: DND_OFF, nextChange: next.length ? Math.min(...next) : null };
}

/**
 * What a choice in the tray menu changes: the stored part (`until`, `skipUntil`; null = clear)
 * and the in-memory "until I turn it off".
 */
export function applyDndChoice(
  choice: DndChoice,
  settings: DndSettings | undefined,
  now: number
): { until: number | null; skipUntil: number | null; forever: boolean } {
  switch (choice) {
    case 'hour':
      return { until: now + 60 * 60_000, skipUntil: settings?.skipUntil ?? null, forever: false };
    case 'morning':
      return { until: nextMorning(now), skipUntil: settings?.skipUntil ?? null, forever: false };
    case 'forever':
      return { until: null, skipUntil: settings?.skipUntil ?? null, forever: true };
    case 'off': {
      // off now, also when the schedule has it on: that stretch stays off to its end
      const window = scheduleWindowAt(settings?.schedule, now);
      return { until: null, skipUntil: window ? window.end : null, forever: false };
    }
  }
}

/** stored values that no longer mean anything (an end in the past) — cleared at start */
export function staleDndKeys(settings: DndSettings | undefined, now: number): { until?: true; skipUntil?: true } {
  const out: { until?: true; skipUntil?: true } = {};
  if (typeof settings?.until === 'number' && settings.until <= now) out.until = true;
  if (typeof settings?.skipUntil === 'number' && settings.skipUntil <= now) out.skipUntil = true;
  return out;
}
