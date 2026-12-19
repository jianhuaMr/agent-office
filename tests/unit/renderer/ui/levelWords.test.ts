/**
 * (WP9) TRUST.md §2.6: one set of words. In English every attention level has one word on every
 * surface — tags, pills, the top bar, toasts, widget cards and counts, the office name tag and
 * island chip, and the tray. Counts may add a number and a plural "s"; nothing else may differ.
 */
import { describe, expect, it } from 'vitest';
import { statusLabel } from '@shared/tools';
import { translate, translateCount, type MessageKey } from '../../../../src/renderer/src/i18n';
import { engineStrings } from '../../../../src/renderer/src/engine/text';
import { maybePhrase } from '../../../../src/renderer/src/i18n/agentText';

// the tray's strings live in the main process (outside this project's type check): load them at run time
const SHELL_I18N = '../../../../src/main/shell/i18n';
const { t: shellT } = (await import(/* @vite-ignore */ SHELL_I18N)) as {
  t: (locale: 'en' | 'zh-CN', key: string, params?: Record<string, string | number>) => string;
};

const L = 'en' as const;
const tr = (key: MessageKey, n = 2): string => translate(L, key, { n });
const S = engineStrings(L);

/** "2 more need you" / "incl. 2 delivered" / " · 1 in error" / "Status changed to “X”" → the word */
function word(s: string): string {
  const quoted = /“(.+)”/.exec(s);
  return (quoted ? quoted[1]! : s)
    .toLowerCase()
    .replace(/[·]/g, ' ')
    .replace(/\{n\}|\d+/g, ' ')
    .replace(/\b(incl\.|more|in)\s/g, ' ')
    .replace(/\bneeds you\b/, 'need you')
    .replace(/\berrors\b/, 'error')
    .replace(/\s+/g, ' ')
    .trim();
}

const SURFACES: Record<string, string[]> = {
  waiting: [
    statusLabel('waiting', L),
    tr('wdg.level.waiting'),
    tr('top.waiting'),
    tr('toast.waiting'),
    tr('wdg.card.unknown'),
    tr('wdg.pill.waiting'),
    tr('wdg.more.needs'),
    tr('wdg.more.allNeed'),
    S.foldedNeed(2)
  ],
  maybeWaiting: [
    tr('wdg.level.maybeWaiting'),
    tr('wdg.card.maybe'),
    tr('top.maybe'),
    tr('toast.maybeWaiting'),
    tr('tl.statusMaybe'),
    tr('wdg.pill.maybe'),
    tr('wdg.more.maybe'),
    tr('wdg.away.maybe'),
    S.maybeWaiting,
    S.foldedMaybe(2),
    shellT(L, 'tray.maybeDetail'),
    shellT(L, 'tray.maybeTooltip', { n: 2 }),
    shellT(L, 'tray.maybeHeader', { n: 2 })
  ],
  error: [
    statusLabel('error', L),
    tr('wdg.level.error'),
    tr('wdg.card.error'),
    tr('top.error'),
    tr('toast.error'),
    ...[1, 2].flatMap((n) => [
      translateCount(L, 'wdg.pill.error', n),
      translateCount(L, 'wdg.more.error', n),
      translateCount(L, 'wdg.away.error', n),
      S.foldedError(n),
      shellT(L, 'tray.errorTooltip', { n }),
      shellT(L, 'tray.errorHeader', { n })
    ])
  ],
  delivered: [
    tr('wdg.level.delivered'),
    tr('top.delivered'),
    tr('wdg.pill.delivered'),
    tr('wdg.more.delivered'),
    tr('phrase.deliveredNoTitle'),
    S.toReview,
    shellT(L, 'tray.delivered')
  ],
  idle: [statusLabel('idle', L), tr('wdg.level.calm'), tr('top.idle'), tr('wdg.pill.calm'), tr('wdg.more.calm'), S.idle],
  unconfirmed: [
    tr('wdg.level.unconfirmed'),
    tr('wdg.card.unconfirmed'),
    tr('top.unconfirmed'),
    tr('wdg.pill.unconfirmed'),
    tr('wdg.more.unconfirmed'),
    S.unconfirmed,
    shellT(L, 'tray.unconfirmed')
  ]
};

describe('English level words (TRUST.md §2.6)', () => {
  it.each(Object.entries(SURFACES))('%s: one word on every surface', (_level, texts) => {
    expect(new Set(texts.map(word))).toHaveLength(1);
  });

  it('the words are the legend words; counts say "1 error" / "2 errors"', () => {
    expect(word(SURFACES.waiting![0]!)).toBe('need you');
    expect(word(SURFACES.maybeWaiting![0]!)).toBe('may need you');
    expect(SURFACES.error![0]).toBe('Error');
    expect(word(SURFACES.delivered![0]!)).toBe('delivered');
    expect(SURFACES.idle![0]).toBe('Idle');
    expect(statusLabel('resting', L)).toBe('Resting');
    expect(translateCount(L, 'wdg.pill.error', 1)).toBe('1 error');
    expect(translateCount(L, 'wdg.pill.error', 2)).toBe('2 errors');
    expect(S.foldedError(1)).toBe('1 error');
    // Chinese keeps one form
    expect(translateCount('zh-CN', 'wdg.pill.error', 1)).toBe('1 人出错');
  });

  it('a guess is "Maybe needs your approval", not "Maybe Needs your approval"', () => {
    expect(maybePhrase('Needs your approval', L)).toBe('Maybe needs your approval');
    expect(maybePhrase('等你授权', 'zh-CN')).toBe('可能等你授权');
  });
});
