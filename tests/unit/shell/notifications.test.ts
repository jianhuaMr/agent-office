import { describe, expect, it } from 'vitest';
import type { FeedItem, Locale, Settings } from '../../../src/shared/types';
import { defaultSettings } from '@shared/settings';
import {
  FeedNotifier,
  NotificationLimiter,
  notifyKindOf,
  notifyVerdict,
  type DndDigest,
  type NotifyItem,
  type NotifyKind,
  type NotifyVerdict,
  type ShownNotification
} from '../../../src/main/shell/notifications';

const item = (agentId: string, kind: 'waiting' | 'finished' = 'waiting'): NotifyItem => ({
  key: `${agentId}:${kind}`,
  agentId,
  agentName: agentId.toUpperCase(),
  kind,
  title: `${agentId} title`,
  body: `${agentId} body`
});

describe('NotificationLimiter', () => {
  it('shows the first, coalesces bursts inside the global window', () => {
    const l = new NotificationLimiter(30_000, 3_000);
    expect(l.offer(item('a'), 1000)).toBe('show');
    expect(l.offer(item('b'), 1500)).toBe('queued');
    expect(l.offer(item('c'), 2000)).toBe('queued');
    expect(l.flushAt()).toBe(4000);
    expect(l.flush(3999)).toBeNull();
    const d = l.flush(4000);
    expect(d?.type).toBe('coalesced');
    expect(d && d.type === 'coalesced' ? d.items.map((i) => i.agentId) : []).toEqual(['b', 'c']);
    expect(l.flushAt()).toBeNull();
    expect(l.flush(9999)).toBeNull();
  });

  it('a single queued item is delivered as single', () => {
    const l = new NotificationLimiter();
    l.offer(item('a'), 0);
    expect(l.offer(item('b'), 100)).toBe('queued');
    expect(l.flush(3000)).toEqual({ type: 'single', item: item('b') });
  });

  it('rate-limits per key (30s) and keeps the newest queued version of a key', () => {
    const l = new NotificationLimiter(30_000, 3_000);
    expect(l.offer(item('a'), 0)).toBe('show');
    expect(l.offer(item('a'), 10_000)).toBe('dropped');
    expect(l.offer(item('a'), 29_999)).toBe('dropped');
    expect(l.offer(item('a'), 30_000)).toBe('show');
    // different kind of the same agent is a different key
    expect(l.offer(item('a', 'finished'), 40_000)).toBe('show');

    expect(l.offer(item('b'), 40_100)).toBe('queued');
    const newer = { ...item('b'), body: 'newer' };
    expect(l.offer(newer, 40_200)).toBe('queued');
    expect(l.pendingCount).toBe(1);
    expect(l.flush(43_000)).toEqual({ type: 'single', item: newer });
  });

  it('after the global window passes, an item shows immediately', () => {
    const l = new NotificationLimiter(30_000, 3_000);
    l.offer(item('a'), 0);
    expect(l.offer(item('b'), 3_000)).toBe('show');
  });
});

const settings = (over: Partial<Settings['notifications']> = {}): Pick<Settings, 'notifications'> => ({
  notifications: { waiting: true, finished: true, ...over }
});

const feed = (agentId: string, kind: FeedItem['kind'], params: FeedItem['params'] = {}, agentName = `name-${agentId}`): FeedItem => ({
  id: `${agentId}-${kind}-${Math.random()}`,
  at: 0,
  agentId,
  agentName,
  level: 'info',
  kind,
  text: '',
  params
});

function harness(
  opts: { locale?: Locale; focused?: boolean; prefs?: Partial<Settings['notifications']>; demo?: string[]; digest?: (since: number) => DndDigest } = {}
) {
  let now = 1_000_000;
  let dnd = false;
  const shown: ShownNotification[] = [];
  const timers: Array<{ fn: () => void; at: number; cancelled: boolean }> = [];
  let focused = opts.focused ?? false;
  const notifier = new FeedNotifier({
    settings: () => settings(opts.prefs),
    locale: () => opts.locale ?? 'en',
    isMainFocused: () => focused,
    show: (n) => shown.push(n),
    ...(opts.demo ? { isDemo: (id: string) => opts.demo?.includes(id) ?? false } : {}),
    dnd: () => dnd,
    ...(opts.digest ? { digest: opts.digest } : {}),
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { fn, at: now + ms, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    }
  });
  const advance = (ms: number) => {
    now += ms;
    for (const t of [...timers]) {
      if (!t.cancelled && t.at <= now) {
        t.cancelled = true;
        t.fn();
      }
    }
  };
  const setDnd = (v: boolean) => {
    dnd = v;
    notifier.setDnd(v);
  };
  return { notifier, shown, timers, advance, setFocused: (v: boolean) => (focused = v), setDnd, now: () => now };
}

describe('FeedNotifier', () => {
  it('(v0.3.0) demo people never notify: neither waits nor deliveries', () => {
    const h = harness({ demo: ['demo-1'] });
    expect(h.notifier.describe(feed('demo-1', 'waiting', { reason: 'permission', tool: 'Bash', certain: 1 }))).toBeNull();
    expect(h.notifier.describe(feed('demo-1', 'finished', { durationSec: 300, title: 'Report' }))).toBeNull();
    h.notifier.handle(feed('demo-1', 'waiting', { reason: 'permission', certain: 1 }));
    h.advance(60_000);
    expect(h.shown).toEqual([]);
    // a real person next to them still notifies
    h.notifier.handle(feed('real-1', 'waiting', { reason: 'permission', certain: 1 }));
    expect(h.shown).toHaveLength(1);
  });

  it('waiting: permission with tool, question (en + zh-CN); input and unknown waits do not notify', () => {
    const h = harness();
    expect(h.notifier.describe(feed('a', 'waiting', { reason: 'permission', tool: 'Bash' }, '小橙'))).toMatchObject({
      title: '小橙 needs you',
      body: 'Asks to use Bash',
      key: 'a:waiting'
    });
    expect(h.notifier.describe(feed('a', 'waiting', { reason: 'permission' }))?.body).toBe('Asks for your permission');
    expect(h.notifier.describe(feed('a', 'waiting', { reason: 'question' }))?.body).toBe('Has a question for you');
    // (v0.3.0) an idle session waiting for the next prompt blocks nothing: not a notification
    expect(h.notifier.describe(feed('a', 'waiting', { reason: 'input' }))).toBeNull();
    expect(h.notifier.describe(feed('a', 'waiting', { reason: 'unknown', message: 'Claude needs your\n attention' }))).toBeNull();
    expect(h.notifier.describe(feed('a', 'waiting', {}))).toBeNull();

    const zh = harness({ locale: 'zh-CN' });
    expect(zh.notifier.describe(feed('a', 'waiting', { reason: 'permission', tool: 'Edit' }, '小橙'))).toMatchObject({
      title: '小橙 需要你',
      body: '请求授权：Edit'
    });
  });

  it('(v0.3.0) errors: only an expired login notifies', () => {
    const h = harness({ locale: 'zh-CN' });
    expect(h.notifier.describe(feed('a', 'error', { message: 'API Error: 500' }))).toBeNull();
    expect(h.notifier.describe(feed('a', 'error', { message: 'x', errorKind: 'rateLimit' }))).toBeNull();
    expect(h.notifier.describe(feed('a', 'error', { message: 'x', errorKind: 'auth' }, '阿蓝'))).toMatchObject({
      title: '阿蓝 需要你',
      body: '登录失效了，需要你重新登录 Claude',
      kind: 'authError'
    });
  });

  it('finished: only long turns, only when enabled and the main window is not focused', () => {
    const h = harness();
    expect(h.notifier.describe(feed('a', 'finished', { durationSec: 29 }))).toBeNull();
    expect(h.notifier.describe(feed('a', 'finished', { durationSec: 95, title: 'Fix login' }))).toMatchObject({
      title: 'name-a finished',
      body: 'Fix login · took 1m 35s'
    });
    expect(h.notifier.describe(feed('a', 'finished', { durationSec: 3700 }))?.body).toBe('Took 1h 1m');
    h.setFocused(true);
    expect(h.notifier.describe(feed('a', 'finished', { durationSec: 95 }))).toBeNull();

    const off = harness({ prefs: { finished: false, waiting: false } });
    expect(off.notifier.describe(feed('a', 'finished', { durationSec: 95 }))).toBeNull();
    expect(off.notifier.describe(feed('a', 'waiting', { reason: 'question' }))).toBeNull();
    expect(h.notifier.describe(feed('a', 'tool', {}))).toBeNull();
  });

  it('waiting: heuristic (uncertain) waits are never notified, certain ones are', () => {
    const h = harness();
    expect(h.notifier.describe(feed('a', 'waiting', { reason: 'permission', tool: 'Bash', certain: 0 }))).toBeNull();
    expect(h.notifier.describe(feed('a', 'waiting', { reason: 'permission', tool: 'Bash', certain: 1 }))?.body).toBe('Asks to use Bash');
    h.notifier.handle(feed('b', 'waiting', { reason: 'permission', tool: 'Edit', certain: 0 }, 'Bob'));
    h.advance(5_000);
    expect(h.shown).toEqual([]);
    expect(h.timers).toHaveLength(0);
    h.notifier.handle(feed('b', 'waiting', { reason: 'permission', tool: 'Edit', certain: 1 }, 'Bob'));
    expect(h.shown).toEqual([{ title: 'Bob needs you', body: 'Asks to use Edit', agentId: 'b' }]);
  });

  it('falls back to a short agent id when the feed has no name', () => {
    const h = harness();
    expect(h.notifier.describe(feed('0123456789abcdef', 'waiting', { reason: 'question' }, ''))?.title).toBe('01234567 needs you');
  });

  it('delivers, rate-limits per agent and coalesces bursts into one notification', () => {
    const h = harness();
    h.notifier.handle(feed('a', 'waiting', { reason: 'permission', tool: 'Bash' }, 'Ann'));
    expect(h.shown).toEqual([{ title: 'Ann needs you', body: 'Asks to use Bash', agentId: 'a' }]);

    h.notifier.handle(feed('a', 'waiting', { reason: 'question' }, 'Ann')); // same agent+kind within 30s
    h.notifier.handle(feed('b', 'finished', { durationSec: 60 }, 'Bob'));
    h.notifier.handle(feed('c', 'waiting', { reason: 'question' }, 'Cat'));
    expect(h.shown).toHaveLength(1);
    expect(h.timers).toHaveLength(1); // one flush timer

    h.advance(3_000);
    expect(h.shown).toHaveLength(2);
    expect(h.shown[1]).toEqual({ title: '2 colleagues have updates', body: 'Bob, Cat', agentId: 'c' }); // focus the waiting one

    h.advance(30_000);
    h.notifier.handle(feed('a', 'waiting', { reason: 'question' }, 'Ann'));
    expect(h.shown.at(-1)).toEqual({ title: 'Ann needs you', body: 'Has a question for you', agentId: 'a' });
  });

  it('coalesced waiting-only title and dispose cancels pending deliveries', () => {
    const h = harness({ locale: 'zh-CN' });
    h.notifier.handle(feed('a', 'waiting', { reason: 'question' }, '甲'));
    h.notifier.handle(feed('b', 'error', { errorKind: 'auth' }, '乙'));
    h.notifier.handle(feed('c', 'waiting', { reason: 'question' }, '丙'));
    h.advance(3_000);
    expect(h.shown.at(-1)).toEqual({ title: '2 位同事需要你', body: '乙、丙', agentId: 'b' });

    h.notifier.handle(feed('d', 'waiting', { reason: 'question' }, '丁'));
    h.notifier.dispose();
    h.advance(10_000);
    expect(h.shown).toHaveLength(2);
    h.notifier.handle(feed('e', 'waiting', { reason: 'question' }, '戊'));
    expect(h.shown).toHaveLength(2);
  });
});

describe('(v0.3.0) notification policy table: kind × do-not-disturb × setting', () => {
  const prefsFor = (on: boolean): Settings['notifications'] => ({ waiting: on, finished: on });
  // [kind, setting on, dnd, verdict]
  const TABLE: Array<[NotifyKind | null, boolean, boolean, NotifyVerdict]> = [
    ['waiting', true, false, 'show'],
    ['waiting', true, true, 'hold'],
    ['waiting', false, false, 'skip'],
    ['waiting', false, true, 'skip'],
    ['authError', true, false, 'show'],
    ['authError', true, true, 'hold'],
    ['authError', false, false, 'skip'],
    ['authError', false, true, 'skip'],
    ['finished', true, false, 'show'],
    ['finished', true, true, 'hold'],
    ['finished', false, false, 'skip'],
    ['finished', false, true, 'skip'],
    [null, true, false, 'skip'],
    [null, true, true, 'skip']
  ];
  it.each(TABLE)('%s · setting %s · dnd %s → %s', (kind, on, dnd, want) => {
    expect(notifyVerdict({ kind, prefs: prefsFor(on), dnd, demo: false, mainFocused: false, durationSec: 60 })).toBe(want);
  });

  it('demo people, a focused main window and short turns are never notified', () => {
    const base = { prefs: prefsFor(true), dnd: false, demo: false, mainFocused: false, durationSec: 60 };
    expect(notifyVerdict({ ...base, kind: 'waiting', demo: true })).toBe('skip');
    expect(notifyVerdict({ ...base, kind: 'finished', mainFocused: true })).toBe('skip');
    expect(notifyVerdict({ ...base, kind: 'waiting', mainFocused: true })).toBe('show');
    expect(notifyVerdict({ ...base, kind: 'finished', durationSec: 29 })).toBe('skip');
  });

  it('only certain needs-me are a kind: certain permission / question, an expired login, a finished turn', () => {
    const f = (kind: FeedItem['kind'], params: FeedItem['params']) => notifyKindOf(feed('a', kind, params));
    expect(f('waiting', { reason: 'permission', certain: 1 })).toBe('waiting');
    expect(f('waiting', { reason: 'question' })).toBe('waiting');
    expect(f('waiting', { reason: 'permission', certain: 0 })).toBeNull();
    expect(f('waiting', { reason: 'input', certain: 1 })).toBeNull();
    expect(f('waiting', { reason: 'unknown', certain: 1 })).toBeNull();
    expect(f('error', { errorKind: 'auth' })).toBe('authError');
    expect(f('error', { message: 'boom' })).toBeNull();
    expect(f('finished', { durationSec: 60 })).toBe('finished');
    for (const k of ['arrived', 'left', 'subagent', 'tool', 'prompt'] as const) expect(f(k, {})).toBeNull();
  });

  it('"finished a turn" is off by default', () => {
    expect(defaultSettings().notifications.finished).toBe(false);
    expect(notifyVerdict({ kind: 'finished', prefs: defaultSettings().notifications, dnd: false, demo: false, mainFocused: false, durationSec: 600 })).toBe('skip');
  });
});

describe('(v0.3.0) do-not-disturb', () => {
  it('holds notifications while on, then one summary with the digest since it began', () => {
    const asked: number[] = [];
    const h = harness({ locale: 'zh-CN', digest: (since) => (asked.push(since), { waiting: 1, finished: 2 }) });
    const began = h.now();
    h.setDnd(true);
    h.notifier.handle(feed('a', 'waiting', { reason: 'permission', tool: 'Bash', certain: 1 }, '阿蓝'));
    h.notifier.handle(feed('b', 'finished', { durationSec: 90 }, '阿绿'));
    h.notifier.handle(feed('c', 'error', { errorKind: 'auth' }, '阿紫'));
    h.advance(60 * 60_000);
    expect(h.shown).toEqual([]);
    h.setDnd(true); // still on: nothing
    expect(h.shown).toEqual([]);
    h.setDnd(false);
    expect(asked).toEqual([began]);
    expect(h.shown).toEqual([{ title: '勿扰已结束', body: '勿扰期间：等你 1 · 完成 2' }]);
    // held items are not delivered afterwards
    h.advance(60_000);
    expect(h.shown).toHaveLength(1);
    // and notifications are back
    h.notifier.handle(feed('a', 'waiting', { reason: 'question' }, '阿蓝'));
    expect(h.shown.at(-1)).toMatchObject({ title: '阿蓝 需要你' });
  });

  it('no summary when nothing happened, when it was never on, or when notifications are off', () => {
    const zero = harness({ digest: () => ({ waiting: 0, finished: 0 }) });
    zero.setDnd(true);
    zero.setDnd(false);
    expect(zero.shown).toEqual([]);
    const never = harness({ digest: () => ({ waiting: 3, finished: 3 }) });
    never.setDnd(false);
    expect(never.shown).toEqual([]);
    const off = harness({ prefs: { waiting: false, finished: false }, digest: () => ({ waiting: 3, finished: 3 }) });
    off.setDnd(true);
    off.setDnd(false);
    expect(off.shown).toEqual([]);
  });

  it('a burst queued before do-not-disturb began is held too', () => {
    const h = harness({ digest: () => ({ waiting: 2, finished: 0 }) });
    h.notifier.handle(feed('a', 'waiting', { reason: 'question' }, 'Ann'));
    h.notifier.handle(feed('b', 'waiting', { reason: 'question' }, 'Bob'));
    expect(h.shown).toHaveLength(1);
    h.setDnd(true);
    h.advance(5_000);
    expect(h.shown).toHaveLength(1);
    h.setDnd(false);
    expect(h.shown.at(-1)).toEqual({ title: 'Do not disturb is over', body: 'While it was on: 2 waiting for you · 0 finished' });
  });
});

describe('notificationFailureLine', () => {
  it('logs the reason a notification was not shown, on one bounded line', async () => {
    const { notificationFailureLine } = await import('../../../src/main/shell/notifications');
    expect(notificationFailureLine('Notifications are not allowed\nfor this application')).toBe(
      'notification not shown: Notifications are not allowed for this application'
    );
    expect(notificationFailureLine(new Error('boom'))).toBe('notification not shown: boom');
    expect(notificationFailureLine('')).toBe('notification not shown: unknown error');
    expect(notificationFailureLine('x'.repeat(1000)).length).toBeLessThan(340);
  });
});
