/**
 * (WP11) The few words the office space itself shows (zh-CN default + en): the temporary
 * project group's plate, the wall info screen. Kept apart from text.ts (people lane).
 */
import type { Locale } from '../../../../shared/types';

export interface SpaceStrings {
  /** the temporary project group's plate */
  tempGroup: string;
  /** info screen labels */
  waiting: string;
  working: string;
  today: string;
  /** guessed waits, shown apart (TRUST.md §2.4) */
  maybe: string;
  /** stopped on an error, shown apart in red */
  error: string;
  /** the deliverable of a text-only answer (no file) */
  note: string;
  /** info screen when nothing was delivered yet */
  nothingYet: string;
}

const ZH: SpaceStrings = {
  tempGroup: '临时项目组',
  waiting: '等你',
  working: '工作中',
  today: '今日交付',
  maybe: '可能',
  error: '出错',
  note: '一条答复',
  nothingYet: '今天还没有交付'
};

const EN: SpaceStrings = {
  tempGroup: 'Temporary projects',
  waiting: 'Waiting',
  working: 'Working',
  today: 'Delivered today',
  maybe: 'Maybe',
  error: 'Errors',
  note: 'a reply',
  nothingYet: 'Nothing delivered yet'
};

export function spaceStrings(locale: Locale): SpaceStrings {
  return locale === 'en' ? EN : ZH;
}
