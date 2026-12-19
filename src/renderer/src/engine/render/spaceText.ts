/**
 * (WP11) The few words the office space itself shows (zh-CN default + en): the temporary
 * project group's plate, the wall info screen, (v0.3.0) the meeting room's sign and the note on a
 * colleague's desk. Kept apart from text.ts (people lane). No running totals (no "today N").
 */
import type { Locale } from '../../../../shared/types';

export interface SpaceStrings {
  /** the temporary project group's plate */
  tempGroup: string;
  /** info screen labels */
  waiting: string;
  working: string;
  /** guessed waits, shown apart (TRUST.md §2.4) */
  maybe: string;
  /** stopped on an error, shown apart in red */
  error: string;
  /** the deliverable of a text-only answer (no file) */
  note: string;
  /** (v0.3.0) the wall screen's second line (wallLine.ts): the user */
  me: string;
  /** (v0.3.0) "刚完成：" before a colleague's name and file */
  justDone: string;
  /** (v0.3.0) back from an absence: what finished and what waits (the widget's away digest) */
  whileAway: (finished: number, waiting: number) => string;
  /** (v0.3.0) the note on the desk of a colleague the user works with right now */
  withMe: string;
  /** (v0.3.0) the sign on the meeting room's glass */
  meetingRoom: string;
}

const ZH: SpaceStrings = {
  tempGroup: '临时项目组',
  waiting: '等你',
  working: '工作中',
  maybe: '可能',
  error: '出错',
  note: '一条答复',
  me: '我',
  justDone: '刚完成：',
  whileAway: (f, w) => `你不在时：完成 ${f} · 等你 ${w}`,
  withMe: '和你在做',
  meetingRoom: '会议室'
};

const EN: SpaceStrings = {
  tempGroup: 'Temporary projects',
  waiting: 'Waiting',
  working: 'Working',
  maybe: 'Maybe',
  error: 'Errors',
  note: 'a reply',
  me: 'Me',
  justDone: 'Just done: ',
  whileAway: (f, w) => `While you were away: ${f} done · ${w} waiting`,
  withMe: 'With you',
  meetingRoom: 'Meeting room'
};

export function spaceStrings(locale: Locale): SpaceStrings {
  return locale === 'en' ? EN : ZH;
}
