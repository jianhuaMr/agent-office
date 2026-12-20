/**
 * (v0.3.0) "Me": the pure decisions — is the computer in use (mePresence.ts) and is
 * do-not-disturb on (dnd.ts): manual ends, the daily schedule across midnight and across a
 * daylight-saving change (local wall-clock times), an end already in the past.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanMeName, clockText, dndUntilKind, hhmmMinutes, meShownPresent, type DndSettings } from '@shared/me';
import { applyDndChoice, decideDnd, nextMorning, nextScheduleStart, scheduleWindowAt, staleDndKeys } from '../../../src/main/shell/dnd';
import { ME_AWAY_AFTER_MS, PRESENCE_START, stepPresence, type PresenceEvent, type PresenceState } from '../../../src/main/shell/mePresence';

// local wall-clock times: run in a zone with daylight saving, whatever the machine's zone is
let savedTz: string | undefined;
beforeAll(() => {
  savedTz = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
});
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

/** epoch ms of a local wall-clock time */
const at = (y: number, mo: number, d: number, h: number, mi = 0): number => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
const MIN = 60_000;

function run(events: PresenceEvent[], from: PresenceState = PRESENCE_START): PresenceState {
  return events.reduce((s, e) => stepPresence(s, e), from);
}

describe('presence: is the computer in use', () => {
  const T = 1_800_000_000_000;
  it('unknown until the first poll, then present while there was input in the last 5 minutes', () => {
    expect(PRESENCE_START.present).toBe(null);
    expect(run([{ kind: 'poll', idleSec: 0, now: T }]).present).toBe(true);
    expect(run([{ kind: 'poll', idleSec: 299, now: T }]).present).toBe(true);
  });

  it('away after 5 minutes without input; present again on input', () => {
    let s = run([{ kind: 'poll', idleSec: ME_AWAY_AFTER_MS / 1000, now: T }]);
    expect(s.present).toBe(false);
    s = stepPresence(s, { kind: 'poll', idleSec: 2, now: T + 15_000 });
    expect(s.present).toBe(true);
  });

  it('screen lock: away at once, whatever the idle time; unlock: present', () => {
    let s = run([{ kind: 'poll', idleSec: 1, now: T }, { kind: 'lock' }]);
    expect(s.present).toBe(false);
    // typing at the lock screen is input, but the screen is still locked
    s = stepPresence(s, { kind: 'poll', idleSec: 0, now: T + 15_000 });
    expect(s.present).toBe(false);
    s = stepPresence(s, { kind: 'unlock' });
    expect(s.present).toBe(true);
    expect(s.locked).toBe(false);
  });

  it('sleep: away at once; after the wake only input seen since the wake makes it present', () => {
    let s = run([{ kind: 'poll', idleSec: 1, now: T }, { kind: 'suspend' }]);
    expect(s.present).toBe(false);
    // a poll that slipped in while going to sleep decides nothing
    expect(stepPresence(s, { kind: 'poll', idleSec: 0, now: T + 1 }).present).toBe(false);
    s = stepPresence(s, { kind: 'resume', now: T + 3_600_000 });
    expect(s.present).toBe(false);
    // the idle counter restarted with the wake: 15 s idle 15 s after the wake is no input
    s = stepPresence(s, { kind: 'poll', idleSec: 15, now: T + 3_615_000 });
    expect(s.present).toBe(false);
    // an idle counter that kept counting through the sleep is no input either
    expect(stepPresence(s, { kind: 'poll', idleSec: 4000, now: T + 3_630_000 }).present).toBe(false);
    // input 3 s ago, 30 s after the wake
    s = stepPresence(s, { kind: 'poll', idleSec: 3, now: T + 3_630_000 });
    expect(s.present).toBe(true);
    expect(s.asleep).toBe(false);
  });

  it('unlock after a sleep is input', () => {
    const s = run([{ kind: 'suspend' }, { kind: 'resume', now: T }, { kind: 'lock' }, { kind: 'unlock' }]);
    expect(s).toEqual({ present: true, locked: false, asleep: false });
  });

  it('a bad idle reading counts as input (never away by mistake)', () => {
    expect(run([{ kind: 'poll', idleSec: Number.NaN, now: T }]).present).toBe(true);
    expect(run([{ kind: 'poll', idleSec: -5, now: T }]).present).toBe(true);
  });

  it('unknown is shown as present (display only)', () => {
    expect(meShownPresent({ present: null })).toBe(true);
    expect(meShownPresent({ present: true })).toBe(true);
    expect(meShownPresent({ present: false })).toBe(false);
    expect(meShownPresent(null)).toBe(true);
  });
});

describe('do-not-disturb schedule (local time)', () => {
  const lunch = { enabled: true, start: '12:00', end: '13:30' };
  const night = { enabled: true, start: '22:00', end: '07:00' };

  it('parses HH:MM strictly', () => {
    expect(hhmmMinutes('00:00')).toBe(0);
    expect(hhmmMinutes('13:30')).toBe(810);
    expect(hhmmMinutes('23:59')).toBe(1439);
    for (const bad of ['24:00', '7:00', '12:60', '', 'noon', 1230, null]) expect(hhmmMinutes(bad)).toBe(null);
  });

  it('a stretch within one day', () => {
    expect(scheduleWindowAt(lunch, at(2026, 1, 14, 11, 59))).toBe(null);
    expect(scheduleWindowAt(lunch, at(2026, 1, 14, 12, 0))).toEqual({ start: at(2026, 1, 14, 12), end: at(2026, 1, 14, 13, 30) });
    expect(scheduleWindowAt(lunch, at(2026, 1, 14, 13, 29))).not.toBe(null);
    expect(scheduleWindowAt(lunch, at(2026, 1, 14, 13, 30))).toBe(null);
    expect(nextScheduleStart(lunch, at(2026, 1, 14, 13, 30))).toBe(at(2026, 1, 15, 12));
    expect(nextScheduleStart(lunch, at(2026, 1, 14, 9))).toBe(at(2026, 1, 14, 12));
  });

  it('a stretch across midnight', () => {
    expect(scheduleWindowAt(night, at(2026, 1, 14, 21, 59))).toBe(null);
    expect(scheduleWindowAt(night, at(2026, 1, 14, 23))).toEqual({ start: at(2026, 1, 14, 22), end: at(2026, 1, 15, 7) });
    // after midnight: the stretch that started yesterday
    expect(scheduleWindowAt(night, at(2026, 1, 15, 3))).toEqual({ start: at(2026, 1, 14, 22), end: at(2026, 1, 15, 7) });
    expect(scheduleWindowAt(night, at(2026, 1, 15, 7))).toBe(null);
  });

  it('off, start === end or an invalid time: no stretch', () => {
    expect(scheduleWindowAt({ ...lunch, enabled: false }, at(2026, 1, 14, 12, 30))).toBe(null);
    expect(scheduleWindowAt({ enabled: true, start: '12:00', end: '12:00' }, at(2026, 1, 14, 12))).toBe(null);
    expect(scheduleWindowAt({ enabled: true, start: 'x', end: '12:00' }, at(2026, 1, 14, 12))).toBe(null);
    expect(nextScheduleStart({ ...lunch, enabled: false }, at(2026, 1, 14, 9))).toBe(null);
    expect(scheduleWindowAt(undefined, at(2026, 1, 14, 12))).toBe(null);
  });

  it('daylight saving: the schedule follows the wall clock (a 23 h and a 25 h night)', () => {
    // Europe/Berlin: 2026-03-29 02:00 -> 03:00, 2026-10-25 03:00 -> 02:00
    const spring = scheduleWindowAt(night, at(2026, 3, 29, 3));
    expect(spring).toEqual({ start: at(2026, 3, 28, 22), end: at(2026, 3, 29, 7) });
    expect(spring!.end - spring!.start).toBe(8 * 60 * MIN);
    expect(new Date(spring!.end).getHours()).toBe(7);
    const autumn = scheduleWindowAt(night, at(2026, 10, 25, 3));
    expect(autumn!.end - autumn!.start).toBe(10 * 60 * MIN);
    expect(new Date(autumn!.end).getHours()).toBe(7);
    // lunch on the day of the change starts at 12:00 local
    expect(new Date(nextScheduleStart(lunch, at(2026, 3, 29, 1))!).getHours()).toBe(12);
    // the next morning after a night with a change is 08:00 local
    expect(new Date(nextMorning(at(2026, 3, 28, 23))).getHours()).toBe(8);
    expect(nextMorning(at(2026, 3, 28, 23)) - at(2026, 3, 28, 23)).toBe(8 * 60 * MIN);
  });

  it('"until tomorrow morning" is the next 08:00 (today\'s when it is still to come)', () => {
    expect(nextMorning(at(2026, 1, 14, 18))).toBe(at(2026, 1, 15, 8));
    expect(nextMorning(at(2026, 1, 15, 2))).toBe(at(2026, 1, 15, 8));
    expect(nextMorning(at(2026, 1, 15, 8))).toBe(at(2026, 1, 16, 8));
  });
});

describe('do-not-disturb decision', () => {
  const schedule = { enabled: true, start: '12:00', end: '13:30' };
  const base: DndSettings = { schedule };
  // Build the wall-clock fixture after the outer beforeAll has selected the test zone.
  let now: number;
  beforeAll(() => {
    now = at(2026, 1, 14, 10);
  });

  it('off by default', () => {
    expect(decideDnd({ settings: { schedule: { ...schedule, enabled: false } }, forever: false }, now)).toEqual({
      state: { active: false, until: null, source: null },
      nextChange: null
    });
  });

  it('manual with an end; an end in the past is off', () => {
    const d = decideDnd({ settings: { ...base, until: now + 60 * MIN }, forever: false }, now);
    expect(d).toEqual({ state: { active: true, until: now + 60 * MIN, source: 'manual' }, nextChange: now + 60 * MIN });
    const past = decideDnd({ settings: { ...base, until: now - 1 }, forever: false }, now);
    expect(past.state.active).toBe(false);
    // the next change is the schedule's start
    expect(past.nextChange).toBe(at(2026, 1, 14, 12));
    expect(staleDndKeys({ ...base, until: now - 1, skipUntil: now - 5 }, now)).toEqual({ until: true, skipUntil: true });
    expect(staleDndKeys({ ...base, until: now + 1 }, now)).toEqual({});
  });

  it('"until I turn it off" has no end', () => {
    expect(decideDnd({ settings: base, forever: true }, now)).toEqual({ state: { active: true, until: null, source: 'manual' }, nextChange: null });
  });

  it('the schedule turns it on and off', () => {
    const noon = at(2026, 1, 14, 12, 15);
    expect(decideDnd({ settings: base, forever: false }, noon)).toEqual({
      state: { active: true, until: at(2026, 1, 14, 13, 30), source: 'schedule' },
      nextChange: at(2026, 1, 14, 13, 30)
    });
    expect(decideDnd({ settings: base, forever: false }, at(2026, 1, 14, 13, 30)).state.active).toBe(false);
  });

  it('manual wins over the schedule; the schedule takes over after a manual end inside it', () => {
    const t = at(2026, 1, 14, 11, 30);
    const d = decideDnd({ settings: { ...base, until: at(2026, 1, 14, 12, 30) }, forever: false }, t);
    expect(d.state).toEqual({ active: true, until: at(2026, 1, 14, 12, 30), source: 'manual' });
    const after = decideDnd({ settings: { ...base, until: at(2026, 1, 14, 12, 30) }, forever: false }, at(2026, 1, 14, 12, 30));
    expect(after.state).toEqual({ active: true, until: at(2026, 1, 14, 13, 30), source: 'schedule' });
  });

  it('turned off by hand during a scheduled stretch: off to its end, on again the next day', () => {
    const t = at(2026, 1, 14, 12, 15);
    const choice = applyDndChoice('off', base, t);
    expect(choice).toEqual({ until: null, skipUntil: at(2026, 1, 14, 13, 30), forever: false });
    const settings: DndSettings = { ...base, skipUntil: choice.skipUntil! };
    const d = decideDnd({ settings, forever: false }, t);
    expect(d.state.active).toBe(false);
    expect(d.nextChange).toBe(at(2026, 1, 14, 13, 30));
    expect(decideDnd({ settings, forever: false }, at(2026, 1, 15, 12, 5)).state.source).toBe('schedule');
  });

  it('tray choices', () => {
    expect(applyDndChoice('hour', base, now)).toEqual({ until: now + 60 * MIN, skipUntil: null, forever: false });
    expect(applyDndChoice('morning', base, now)).toEqual({ until: at(2026, 1, 15, 8), skipUntil: null, forever: false });
    expect(applyDndChoice('forever', base, now)).toEqual({ until: null, skipUntil: null, forever: true });
    expect(applyDndChoice('off', base, now)).toEqual({ until: null, skipUntil: null, forever: false });
  });
});

describe('words', () => {
  it('names are trimmed, one line, at most 12 characters (never the OS user name: there is no default from it)', () => {
    expect(cleanMeName('  小  明 \n')).toBe('小 明');
    expect(cleanMeName('一二三四五六七八九十一二三四')).toBe('一二三四五六七八九十一二');
    expect(cleanMeName(42)).toBe('');
  });

  it('the end of do-not-disturb: today, a later day, or none', () => {
    const t = at(2026, 1, 14, 10);
    expect(clockText(at(2026, 1, 14, 13, 5))).toBe('13:05');
    expect(dndUntilKind(null, t)).toBe('forever');
    expect(dndUntilKind(at(2026, 1, 14, 13, 30), t)).toBe('today');
    expect(dndUntilKind(at(2026, 1, 15, 8), t)).toBe('tomorrow');
  });
});
