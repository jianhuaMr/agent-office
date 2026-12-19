import { describe, expect, it } from 'vitest';
import type { FeedItem, FeedKind, Locale } from '@shared/types';
import { en } from '../../../../src/renderer/src/i18n/en';
import { zhCN } from '../../../../src/renderer/src/i18n/zh-CN';
import { interpolate, makeT, placeholdersOf, resolveLocale, translate } from '../../../../src/renderer/src/i18n';
import { activityPhrase, agentPhrase, localizeFeed, shortTarget, waitingPhrase } from '../../../../src/renderer/src/i18n/agentText';
import { formatDuration, formatRelativeTime, formatTokens } from '../../../../src/renderer/src/i18n/format';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';

const LOCALES: Locale[] = ['zh-CN', 'en'];

describe('dictionaries', () => {
  it('zh-CN and en have exactly the same keys', () => {
    const zk = Object.keys(zhCN).sort();
    const ek = Object.keys(en).sort();
    expect(ek).toEqual(zk);
  });

  it('every key uses the same placeholders in both locales', () => {
    const mismatches: string[] = [];
    for (const key of Object.keys(zhCN) as (keyof typeof zhCN)[]) {
      const a = placeholdersOf(zhCN[key]);
      const b = placeholdersOf(en[key]);
      if (a.join(',') !== b.join(',')) mismatches.push(`${key}: zh{${a.join(',')}} en{${b.join(',')}}`);
    }
    expect(mismatches).toEqual([]);
  });

  it('no value is empty', () => {
    for (const dict of [zhCN, en] as Record<string, string>[]) {
      for (const [k, v] of Object.entries(dict)) expect(v.trim(), k).not.toBe('');
    }
  });

  it('the precise-mode update text says what its preview shows, per transport', () => {
    // command: 0.2.x command lines are rewritten (connect timeout), and PermissionRequest is added
    expect(zhCN['hooks.update.body.command']).toContain('要加和要改的每一行');
    expect(zhCN['hooks.update.body.command']).toContain('请求授权');
    expect(en['hooks.update.body.command']).toContain('every line added or changed');
    // http: additions only, and never PermissionRequest (http hooks are synchronous)
    expect(zhCN['hooks.update.body.http']).not.toContain('请求授权');
    expect(en['hooks.update.body.http']).not.toContain('permission requested');
  });

  it('the leftover-entries line does not call old-token entries harmless', () => {
    // they still run on every event; an http one is answered 404 → a hook error in Claude Code.
    // The count covers every settings file checked, not only the primary settings.json.
    expect(zhCN['hooks.leftovers']).toContain('hook 出错');
    expect(zhCN['hooks.leftovers']).not.toMatch(/^settings\.json/);
    expect(en['hooks.leftovers']).toContain('hook error');
    expect(en['hooks.leftovers']).not.toMatch(/deliver nothing/);
  });

  it('carries the required product copy', () => {
    expect(zhCN['office.empty.strip']).toBe('还没有会话 · 你在 Claude 里开始工作，同事就会坐回位子');
    expect(zhCN['about.privacyBody']).toContain('所有数据都在本地处理，不上传任何内容');
  });
});

describe('translate / interpolate', () => {
  it('interpolates params and leaves unknown placeholders', () => {
    expect(interpolate('{a} + {b} = {c}', { a: 1, b: 'two' })).toBe('1 + two = {c}');
    expect(interpolate('plain')).toBe('plain');
  });

  it('placeholdersOf returns sorted unique names', () => {
    expect(placeholdersOf('{b} {a} {b}')).toEqual(['a', 'b']);
    expect(placeholdersOf('none')).toEqual([]);
  });

  it('translates in both locales and makeT is cached per locale', () => {
    expect(translate('zh-CN', 'time.minutesAgo', { n: 3 })).toBe('3 分钟前');
    expect(translate('en', 'time.minutesAgo', { n: 3 })).toContain('3');
    expect(makeT('en')).toBe(makeT('en'));
    expect(makeT('en')('common.close')).toBe(en['common.close']);
  });

  it('resolveLocale', () => {
    expect(resolveLocale('auto', 'en')).toBe('en');
    expect(resolveLocale('auto', 'zh-CN')).toBe('zh-CN');
    expect(resolveLocale('zh-CN', 'en')).toBe('zh-CN');
    expect(resolveLocale('en', 'zh-CN')).toBe('en');
  });
});

describe('formatters', () => {
  it('formatTokens', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(-5)).toBe('0');
    expect(formatTokens(Number.NaN)).toBe('0');
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1000)).toBe('1K');
    expect(formatTokens(1234)).toBe('1.2K');
    expect(formatTokens(45_600)).toBe('45.6K');
    expect(formatTokens(123_456)).toBe('123K');
    expect(formatTokens(999_960)).toBe('1M');
    expect(formatTokens(3_400_000)).toBe('3.4M');
    expect(formatTokens(2_100_000_000)).toBe('2.1B');
  });

  it('formatRelativeTime', () => {
    const now = 1_765_000_000_000;
    const m = 60_000;
    expect(formatRelativeTime(now - 10_000, now, 'zh-CN')).toBe('刚刚');
    expect(formatRelativeTime(now + 5_000, now, 'zh-CN')).toBe('刚刚');
    expect(formatRelativeTime(now - 50_000, now, 'zh-CN')).toBe('1 分钟前');
    expect(formatRelativeTime(now - 3 * m, now, 'zh-CN')).toBe('3 分钟前');
    expect(formatRelativeTime(now - 2 * 60 * m, now, 'zh-CN')).toBe('2 小时前');
    expect(formatRelativeTime(now - 30 * 60 * m, now, 'zh-CN')).toBe('昨天');
    expect(formatRelativeTime(now - 3 * 24 * 60 * m, now, 'zh-CN')).toBe('3 天前');
    expect(formatRelativeTime(now - 3 * m, now, 'en')).toBe(translate('en', 'time.minutesAgo', { n: 3 }));
  });

  it('formatDuration', () => {
    expect(formatDuration(12_400, 'zh-CN')).toBe('12 秒');
    expect(formatDuration(192_000, 'zh-CN')).toBe('3 分 12 秒');
    expect(formatDuration(3_720_000, 'zh-CN')).toBe('1 小时 2 分');
    expect(formatDuration(-5, 'zh-CN')).toBe('0 秒');
    expect(formatDuration(192_000, 'en')).toBe(translate('en', 'dur.minutes', { m: 3, s: 12 }));
  });
});

describe('agent phrases', () => {
  const now = 1_765_000_000_000;
  it('shortTarget keeps the file name for file activities only', () => {
    expect(shortTarget('writing', '…/ui/App.tsx')).toBe('App.tsx');
    expect(shortTarget('reading', 'C:\\src\\main.ts')).toBe('main.ts');
    expect(shortTarget('running', 'npm run build')).toBe('npm run build');
  });

  it('activityPhrase', () => {
    expect(activityPhrase('writing', 'src/App.tsx', 'zh-CN')).toBe('正在编辑 App.tsx');
    expect(activityPhrase('none', undefined, 'zh-CN')).toBe('');
    expect(activityPhrase('thinking', undefined, 'zh-CN')).toBe(zhCN['phrase.thinking']);
  });

  it('waitingPhrase', () => {
    expect(waitingPhrase('permission', 'Bash', 'zh-CN')).toBe('等你授权 Bash');
    expect(waitingPhrase('permission', undefined, 'en')).toBe(en['phrase.waitingPermissionNoTool']);
    expect(waitingPhrase('question', undefined, 'en')).toBe(en['phrase.waitingQuestion']);
    expect(waitingPhrase('input', undefined, 'en')).toBe(en['phrase.waitingInput']);
    expect(waitingPhrase('unknown', undefined, 'en')).toBe(en['phrase.waitingUnknown']);
  });

  it('agentPhrase covers every status in both locales', () => {
    const statuses = ['working', 'waiting', 'done', 'idle', 'resting', 'error', 'offline'] as const;
    for (const locale of LOCALES) {
      for (const status of statuses) {
        const a = makeFakeAgent({ id: `a-${status}`, status, title: 'Ship it' }, now);
        const s = agentPhrase(a, locale);
        expect(s.length, `${locale}/${status}`).toBeGreaterThan(0);
        expect(s).not.toMatch(/\{\w+\}/);
      }
    }
    const done = makeFakeAgent({ id: 'd', status: 'done', title: 'Ship it' }, now);
    // a finished turn with nothing unseen is calm: never "刚完成" / "Just finished"
    expect(agentPhrase(done, 'zh-CN')).toBe('空闲，等新任务');
    expect(agentPhrase(done, 'en')).not.toMatch(/just finished/i);
  });
});

describe('localizeFeed', () => {
  const base = (kind: FeedKind, params: Record<string, string | number> = {}): FeedItem => ({
    id: `f-${kind}`,
    at: 0,
    agentId: 'a',
    agentName: '小橙',
    level: 'info',
    kind,
    text: `english ${kind}`,
    params
  });

  const cases: [FeedKind, Record<string, string | number>][] = [
    ['arrived', { project: 'agent-office' }],
    ['arrived', {}],
    ['left', {}],
    ['finished', { durationSec: 192, title: 'Fix bug' }],
    ['finished', { durationSec: 5 }],
    ['finished', {}],
    ['waiting', { reason: 'permission', tool: 'Bash' }],
    ['waiting', { reason: 'permission' }],
    ['waiting', { reason: 'question' }],
    ['waiting', { reason: 'input' }],
    ['waiting', {}],
    ['error', { message: 'boom' }],
    ['error', {}],
    ['subagent', { child: '豆芽', description: 'find usages' }],
    ['subagent', { child: '豆芽' }],
    ['tool', { tool: 'Edit', summary: 'src/App.tsx', activity: 'writing' }],
    ['tool', { tool: 'Bash', summary: 'npm test', activity: 'running' }],
    ['tool', { tool: 'Read' }],
    ['prompt', { text: 'please fix' }],
    ['prompt', {}]
  ];

  it('localizes every kind (with and without params) in both locales', () => {
    for (const locale of LOCALES) {
      for (const [kind, params] of cases) {
        const s = localizeFeed(base(kind, params), locale);
        const label = `${locale}/${kind}/${JSON.stringify(params)}`;
        expect(s.length, label).toBeGreaterThan(0);
        expect(s, label).not.toMatch(/\{\w+\}/);
        expect(s, label).not.toBe(`english ${kind}`);
      }
    }
  });

  it('uses the documented params', () => {
    expect(localizeFeed(base('arrived', { project: 'agent-office' }), 'zh-CN')).toContain('agent-office');
    expect(localizeFeed(base('finished', { durationSec: 192, title: 'Fix bug' }), 'zh-CN')).toContain('3 分 12 秒');
    expect(localizeFeed(base('finished', { durationSec: 192, title: 'Fix bug' }), 'zh-CN')).toContain('Fix bug');
    expect(localizeFeed(base('waiting', { reason: 'permission', tool: 'Bash' }), 'zh-CN')).toContain('Bash');
    expect(localizeFeed(base('error', { message: 'boom' }), 'en')).toContain('boom');
    expect(localizeFeed(base('subagent', { child: '豆芽', description: 'find usages' }), 'en')).toContain('find usages');
    expect(localizeFeed(base('prompt', { text: 'please fix' }), 'en')).toContain('please fix');
    for (const locale of LOCALES) expect(localizeFeed(base('left'), locale)).toContain('小橙');
  });

  it('accepts numeric params sent as strings', () => {
    expect(localizeFeed(base('finished', { durationSec: '65', title: 'X' }), 'zh-CN')).toContain('1 分 5 秒');
  });

  it('falls back to the item text for unknown kinds', () => {
    const odd = { ...base('left'), kind: 'mystery' as FeedKind, text: 'Something happened' };
    expect(localizeFeed(odd, 'zh-CN')).toBe('Something happened');
  });
});
