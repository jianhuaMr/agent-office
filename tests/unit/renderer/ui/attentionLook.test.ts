/**
 * (WP9) The office list, its group badges and the detail pill follow the attention level
 * (docs/TRUST.md §2.4–§2.6), never the raw status.
 */
import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, FeedItem } from '@shared/types';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { buildGroups, toneLabel, toneOf } from '../../../../src/renderer/src/store/selectors';
import { statusLineKey, toolRowState } from '../../../../src/renderer/src/ui/lib/timeline';
import { translate } from '../../../../src/renderer/src/i18n';
import { createOfficeStore, feedLook } from '../../../../src/renderer/src/store/store';

const NOW = 1_800_000_000_000;
const p = { key: '/work/demo', cwd: '/work/demo', name: 'demo' };
const agent = (id: string, extra: Partial<AgentSnapshot> = {}): AgentSnapshot => makeFakeAgent({ id, project: p, ...extra }, NOW);
const delivery = { at: NOW - 5_000, durationSec: 30, edits: 1, commands: 0 };

describe('toneOf / toneLabel', () => {
  it('an idle or resting agent with an unseen delivery is blue 交付待看', () => {
    for (const status of ['idle', 'resting', 'done'] as const) {
      const a = agent('a', { status, delivery });
      expect(toneOf(a)).toBe('delivered');
      expect(toneLabel(a, 'zh-CN')).toBe('交付待看');
    }
  });

  it('a finished turn already acknowledged is calm, not blue 刚完成', () => {
    const a = agent('a', { status: 'done' });
    expect(toneOf(a)).toBe('calm');
    expect(toneLabel(a, 'zh-CN')).not.toBe('刚完成');
    expect(toneLabel(agent('b', { status: 'resting' }), 'zh-CN')).toBe('休息中');
  });

  it('a guessed wait and a silent worker keep their own looks', () => {
    const maybe = agent('a', { status: 'waiting', waiting: { reason: 'question', certain: false } });
    expect(toneOf(maybe)).toBe('maybeWaiting');
    expect(toneLabel(maybe, 'zh-CN')).toBe('可能在等你');
    const silent = agent('b', { status: 'working', unconfirmedSince: NOW - 60_000 });
    expect(toneOf(silent)).toBe('unconfirmed');
    expect(toneLabel(silent, 'zh-CN')).toBe('暂时无法确认');
    const sure = agent('c', { status: 'waiting', waiting: { reason: 'permission', certain: true } });
    expect(toneOf(sure)).toBe('waiting');
  });
});

describe('group badges', () => {
  it('count by attention level: certain and guessed waits apart, a silent worker never as working', () => {
    const cast = [
      agent('w1', { status: 'working' }),
      agent('w2', { status: 'working', unconfirmedSince: NOW - 90_000 }),
      agent('q1', { status: 'waiting', waiting: { reason: 'permission', certain: true } }),
      agent('q2', { status: 'waiting', waiting: { reason: 'question', certain: false } }),
      agent('q3', { status: 'waiting', waiting: { reason: 'question', certain: false } }),
      agent('e1', { status: 'error' }),
      agent('d1', { status: 'idle', delivery })
    ];
    const agents = Object.fromEntries(cast.map((a) => [a.id, a]));
    const [g] = buildGroups(agents, cast.map((a) => a.id), '', 'zh-CN');
    expect(g?.working).toBe(1);
    expect(g?.unconfirmed).toBe(1);
    expect(g?.waiting).toBe(1);
    expect(g?.maybe).toBe(2);
  });
});

describe('timeline (WP9)', () => {
  it('an open tool of a silent agent is not "running"', () => {
    expect(toolRowState({}, { active: true })).toBe('running');
    expect(toolRowState({}, { active: true, unconfirmedSince: NOW })).toBe('silent');
    expect(toolRowState({}, { active: false, unconfirmedSince: NOW })).toBe('unfinished');
    expect(toolRowState({ endedAt: NOW }, { active: true, unconfirmedSince: NOW })).toBe('ended');
  });

  it('a guessed wait is worded as a guess, never as 等你处理', () => {
    expect(statusLineKey({ status: 'waiting', uncertain: true })).toBe('tl.statusMaybe');
    expect(statusLineKey({ status: 'waiting' })).toBe('tl.status');
    expect(translate('zh-CN', 'tl.statusMaybe')).toContain('可能在等你');
    expect(translate('zh-CN', 'tl.statusMaybe')).not.toContain('等你处理');
  });
});

describe('toasts and feed rows (WP9)', () => {
  const item = (params?: Record<string, string | number>): FeedItem => ({
    id: 'f',
    at: NOW,
    kind: 'waiting',
    level: 'warning',
    agentId: 'a',
    agentName: 'A',
    text: 'x',
    params
  });

  it('a guessed wait gets the pale-amber "maybe" look and the guess heading', () => {
    expect(feedLook(item({ certain: 0 }))).toBe('maybe');
    expect(feedLook(item({ certain: 1 }))).toBe('warning');
    expect(feedLook(item())).toBe('warning');
    const store = createOfficeStore();
    store.getState().addFeed(item({ certain: 0 }), true);
    expect(store.getState().toasts[0]?.level).toBe('maybe');
    expect(translate('zh-CN', 'toast.maybeWaiting')).toBe('可能在等你');
  });
});
