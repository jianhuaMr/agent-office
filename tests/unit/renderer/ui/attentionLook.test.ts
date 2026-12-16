/**
 * (WP9) The office list, its group badges and the detail pill follow the attention level
 * (docs/TRUST.md §2.4–§2.6), never the raw status.
 */
import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, FeedItem } from '@shared/types';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { buildGroups, firstAtLevel, officeRoster, toneLabel, toneOf } from '../../../../src/renderer/src/store/selectors';
import { statusLineKey, toolRowState } from '../../../../src/renderer/src/ui/lib/timeline';
import { translate } from '../../../../src/renderer/src/i18n';
import { createOfficeStore, feedLook } from '../../../../src/renderer/src/store/store';
import { moreLine, rosterLayout } from '../../../../src/renderer/src/ui/widget/model';
import { buildRoster, countAttention } from '@shared/attention';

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
    expect(g?.error).toBe(1);
  });

  it('count a lead and their interns as one person, like the top bar and the widget', () => {
    const lead = agent('lead', { status: 'working' });
    const intern = agent('kid', { status: 'waiting', kind: 'subagent', parentId: 'lead', waiting: { reason: 'permission', certain: true } });
    const agents = { lead, kid: intern };
    const [g] = buildGroups(agents, ['lead', 'kid'], '', 'zh-CN');
    expect(g?.waiting).toBe(1);
    expect(g?.working).toBe(0);
  });
});

describe('top bar (TRUST.md §2.6)', () => {
  const cast = [
    agent('w1', { status: 'working' }),
    agent('q1', { status: 'waiting', waiting: { reason: 'permission', certain: true }, statusSince: NOW - 60_000 }),
    agent('q0', { status: 'waiting', waiting: { reason: 'permission', certain: true }, statusSince: NOW - 300_000 }),
    agent('m1', { status: 'waiting', waiting: { reason: 'question', certain: false } }),
    agent('e1', { status: 'error' }),
    agent('d1', { status: 'idle', delivery }),
    agent('c1', { status: 'idle' }),
    agent('c2', { status: 'resting' })
  ];
  const agents = Object.fromEntries(cast.map((a) => [a.id, a]));

  it('counts with countAttention(buildRoster(...)): errors and deliveries apart, idle only calm', () => {
    const c = countAttention(officeRoster(agents));
    expect(c).toMatchObject({ working: 1, waiting: 2, maybeWaiting: 1, error: 1, delivered: 1, calm: 2 });
  });

  it('each counter jumps only to its own kind: 等你 to who waited longest, never to a guess', () => {
    const roster = officeRoster(agents);
    expect(firstAtLevel(roster, 'waiting')).toBe('q0');
    expect(firstAtLevel(roster, 'maybeWaiting')).toBe('m1');
    expect(firstAtLevel(roster, 'error')).toBe('e1');
    expect(firstAtLevel(officeRoster({ m1: agents.m1! }), 'waiting')).toBeNull();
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

describe('widget "+N" card (WP9)', () => {
  it('words errors apart from waits, and guessed waits apart from certain ones', () => {
    const cast = [
      agent('a0', { status: 'working' }),
      agent('a1', { status: 'waiting', waiting: { reason: 'permission', certain: true } }),
      agent('a2', { status: 'error' }),
      agent('a3', { status: 'waiting', waiting: { reason: 'question', certain: false } }),
      agent('a4', { status: 'working' })
    ];
    const more = rosterLayout(buildRoster(cast), 1).more;
    expect(more?.count).toBe(4);
    // a1 (certain wait) takes the only card; the error and the guess are worded apart, not as 等你
    expect(moreLine(more!, 'zh-CN')).toBe('1 人出错 · 1 人可能在等你');
    const mixed = rosterLayout(
      buildRoster([agent('d0', { status: 'working' }), ...cast.slice(1, 4), agent('d9', { status: 'waiting', waiting: { reason: 'input', certain: true } })]),
      1
    ).more;
    expect(moreLine(mixed!, 'zh-CN')).toBe('含 1 人等你 · 1 人出错 · 1 人可能在等你');
    const onlyError = rosterLayout(buildRoster([agent('b0', { status: 'working' }), agent('b1', { status: 'error' })]), 1).more;
    // b1 (error) outranks b0 and takes the card; b0 is the "+1"
    expect(moreLine(onlyError!, 'zh-CN')).toBe('1 人工作中');
    const errorsHidden = rosterLayout(
      buildRoster([agent('c0', { status: 'waiting', waiting: { reason: 'permission', certain: true } }), agent('c1', { status: 'error' })]),
      1
    ).more;
    expect(moreLine(errorsHidden!, 'zh-CN')).toBe('1 人出错');
  });
});
