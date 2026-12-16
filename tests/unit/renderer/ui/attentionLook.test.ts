/**
 * (WP9) The office list, its group badges and the detail pill follow the attention level
 * (docs/TRUST.md §2.4–§2.6), never the raw status.
 */
import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, FeedItem, TimelineEntry } from '@shared/types';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { buildGroups, firstAtLevel, officeRoster, toneLabel, toneOf } from '../../../../src/renderer/src/store/selectors';
import { awaitingToolEntry, statusLineKey, toolRowNote, toolRowState } from '../../../../src/renderer/src/ui/lib/timeline';
import { translate } from '../../../../src/renderer/src/i18n';
import { createOfficeStore, feedLook } from '../../../../src/renderer/src/store/store';
import { hotLevel, levelWord, moreLine, rosterLayout, statusLine } from '../../../../src/renderer/src/ui/widget/model';
import { agentPhrase } from '../../../../src/renderer/src/i18n/agentText';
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

describe('list row text (INT-TRUTH-1)', () => {
  it('an idle or resting agent with an unseen delivery says 交付待看, never 空闲 or 打盹', () => {
    const d = { ...delivery, items: [{ path: '/work/demo/12月对账.xlsx', name: '12月对账.xlsx', kind: 'sheet' as const }] };
    const idle = agent('i', { status: 'idle', delivery: d, title: undefined });
    const resting = agent('r', { status: 'resting', delivery: d, title: '核对银行流水' });
    expect(agentPhrase(idle, 'zh-CN')).toBe('交付待看：12月对账.xlsx');
    expect(agentPhrase(resting, 'zh-CN')).toBe('交付待看：核对银行流水');
    expect(agentPhrase(agent('n', { status: 'resting', delivery, title: undefined }), 'en')).toBe('To review');
    expect(agentPhrase(agent('c', { status: 'idle' }), 'zh-CN')).toBe('空闲，等新任务');
    // searching for "空闲" finds the calm agent only
    const cast = [idle, resting, agent('c', { status: 'idle' })];
    const agents = Object.fromEntries(cast.map((a) => [a.id, a]));
    expect(buildGroups(agents, ['i', 'r', 'c'], '空闲', 'zh-CN').flatMap((g) => g.rows.map((r) => r.agent.id))).toEqual(['c']);
  });

  it('the widget calls a finished turn with nothing to show calm, not 刚完成 (INT-TRUTH-6)', () => {
    const done = agent('d', { status: 'done', title: 'x' });
    const [e] = buildRoster([done]);
    expect(e?.level).toBe('calm');
    expect(statusLine(e!, NOW, 'zh-CN')).toBe('空闲，等新任务');
  });

  it('a finished turn with no unseen delivery reads 空闲 in the row, the interns card and search (renderer-truth-1)', () => {
    // interrupted, empty, still being checked, or an intern's report: done, but nothing to review
    const lead = agent('l', { status: 'done', title: '整理报销单' });
    const intern = agent('k', { status: 'done', title: undefined, parentId: 'l' });
    for (const a of [lead, intern]) {
      expect(agentPhrase(a, 'zh-CN')).toBe('空闲，等新任务');
      expect(agentPhrase(a, 'zh-CN')).not.toContain('刚完成');
      expect(agentPhrase(a, 'en')).not.toMatch(/just finished/i);
    }
    const agents = { l: lead };
    expect(buildGroups(agents, ['l'], '空闲', 'zh-CN').flatMap((g) => g.rows.map((r) => r.agent.id))).toEqual(['l']);
    const [e] = buildRoster([lead]);
    expect(statusLine(e!, NOW, 'zh-CN')).toBe(agentPhrase(lead, 'zh-CN'));
  });
});

describe('widget calm word (renderer-truth-2)', () => {
  it('a resting person is 休息中 in the widget too, an idle one 空闲 — the words of the list and the name tag', () => {
    const resting = agent('r', { status: 'resting' });
    const idle = agent('i', { status: 'idle' });
    for (const locale of ['zh-CN', 'en'] as const) {
      for (const a of [resting, idle]) {
        const [e] = buildRoster([a]);
        expect(e?.level).toBe('calm');
        expect(levelWord(e!, locale)).toBe(toneLabel(a, locale));
      }
    }
    expect(levelWord(buildRoster([resting])[0]!, 'zh-CN')).toBe('休息中');
    expect(levelWord(buildRoster([idle])[0]!, 'zh-CN')).toBe('空闲');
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

  it('a silent agent\'s open tool says "no news since" the last evidence, not since we stopped trusting it', () => {
    const silent = agent('s', { status: 'working', lastActivityAt: NOW - 300_000, unconfirmedSince: NOW - 60_000 });
    const state = toolRowState({}, { active: true, unconfirmedSince: silent.unconfirmedSince });
    expect(toolRowNote(state, silent)).toEqual({ key: 'tl.noNewsSince', time: NOW - 300_000 });
  });

  it('the tool waiting for approval is not running: no timer, "等你授权"', () => {
    expect(toolRowState({}, { active: true, awaitingApproval: true })).toBe('awaiting');
    expect(toolRowState({}, { active: true, awaitingApproval: true, unconfirmedSince: NOW })).toBe('awaiting');
    expect(toolRowState({ endedAt: NOW }, { active: true, awaitingApproval: true })).toBe('ended');
    const sure = agent('w', { status: 'waiting', waiting: { reason: 'permission', certain: true } });
    expect(toolRowNote('awaiting', sure)?.key).toBe('tl.awaitingApproval');
    expect(translate('zh-CN', 'tl.awaitingApproval')).toBe('等你授权');
    const guess = agent('g', { status: 'waiting', waiting: { reason: 'permission', certain: false } });
    expect(toolRowNote('awaiting', guess)?.key).toBe('tl.maybeAwaitingApproval');
  });

  it('the awaited tool is the newest open tool of the live turn (the one the approval names)', () => {
    const tool = (name: string, endedAt?: number) => ({ name, activity: 'run', summary: name, startedAt: NOW, ...(endedAt ? { endedAt } : {}) });
    const entries = [
      { id: 'old', at: NOW - 600_000, kind: 'tool', tool: tool('Bash') },
      { id: 'read', at: NOW - 20_000, kind: 'tool', tool: tool('Read', NOW - 19_000) },
      { id: 'bash', at: NOW - 10_000, kind: 'tool', tool: tool('Bash') },
      { id: 'edit', at: NOW - 5_000, kind: 'tool', tool: tool('Edit') }
    ] as unknown as TimelineEntry[];
    const turn = { status: 'waiting' as const, turnStartedAt: NOW - 60_000 };
    expect(awaitingToolEntry(entries, { ...turn, waiting: { reason: 'permission', certain: true } })).toBe('edit');
    const named = { reason: 'permission' as const, certain: true, approval: { requestId: 'r', toolName: 'Bash', summary: '', input: {}, createdAt: NOW } };
    expect(awaitingToolEntry(entries, { ...turn, waiting: named })).toBe('bash');
    expect(awaitingToolEntry(entries, { ...turn, status: 'working' })).toBeUndefined();
    expect(awaitingToolEntry(entries, { ...turn, waiting: { reason: 'question', certain: true } })).toBeUndefined();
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

  it('with nobody needing the user, names the deliveries and silent people hidden in it', () => {
    const cast = [
      agent('x0', { status: 'working' }),
      agent('x1', { status: 'working' }),
      agent('x2', { status: 'idle', delivery }),
      agent('x3', { status: 'idle', delivery: { ...delivery, at: NOW - 9_000 } }),
      agent('x4', { status: 'working', unconfirmedSince: NOW - 60_000 })
    ];
    // the two deliveries take the shown cards first; one more delivery stays hidden with the others
    const more = rosterLayout(buildRoster([...cast, agent('x5', { status: 'idle', delivery: { ...delivery, at: NOW - 20_000 } })]), 2).more;
    expect(more?.needsMe).toBe(0);
    expect(moreLine(more!, 'zh-CN')).toBe('2 人工作中 · 含 1 份交付 · 1 人无动静');
  });
});

describe('widget colour (TRUST.md §2.6)', () => {
  it('follows the most urgent level: certain wait amber > error red > only guesses pale amber', () => {
    expect(hotLevel({ waiting: 1, error: 2, maybeWaiting: 3 })).toBe('waiting');
    expect(hotLevel({ waiting: 0, error: 1, maybeWaiting: 3 })).toBe('error');
    expect(hotLevel({ waiting: 0, error: 0, maybeWaiting: 1 })).toBe('maybeWaiting');
    expect(hotLevel({ waiting: 0, error: 0, maybeWaiting: 0 })).toBeNull();
  });
});
