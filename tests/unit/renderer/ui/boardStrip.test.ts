import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, FeedItem } from '@shared/types';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { boardDuration, buildStrip, demoCount, JUST_FINISHED_MS, rowsThatFit, type StripInput } from '../../../../src/renderer/src/ui/board/strip';

const NOW = 1_800_000_000_000;
const M = 60_000;

const waiting = (id: string, over: Partial<AgentSnapshot> = {}): AgentSnapshot =>
  makeFakeAgent({ id, displayName: id, status: 'waiting', waiting: { reason: 'permission', certain: true }, statusSince: NOW - 3 * M, ...over }, NOW);
const maybe = (id: string): AgentSnapshot =>
  makeFakeAgent({ id, displayName: id, status: 'waiting', waiting: { reason: 'permission', certain: false }, statusSince: NOW - 2 * M }, NOW);
const working = (id: string, over: Partial<AgentSnapshot> = {}): AgentSnapshot =>
  makeFakeAgent({ id, displayName: id, status: 'working', activity: 'writing', statusSince: NOW - M, turnStartedAt: NOW - 5 * M, ...over }, NOW);
const delivered = (id: string, at = NOW - 4 * M): AgentSnapshot =>
  makeFakeAgent({ id, displayName: id, status: 'idle', delivery: { at, durationSec: 60, edits: 1, commands: 0 } }, NOW);
const idle = (id: string): AgentSnapshot => makeFakeAgent({ id, displayName: id, status: 'idle' }, NOW);
const finished = (agentId: string, at: number, title?: string): FeedItem => ({
  id: `f-${agentId}-${at}`,
  at,
  agentId,
  agentName: agentId,
  level: 'success',
  kind: 'finished',
  text: 'finished',
  ...(title ? { params: { title } } : {})
});

function strip(agents: AgentSnapshot[], over: Partial<StripInput> = {}) {
  return buildStrip({ agents, feed: [], staff: null, now: NOW, locale: 'zh-CN', maxRows: 5, ...over });
}
const ids = (m: ReturnType<typeof strip>, key: 'needs' | 'busy' | 'done') => m.groups.find((g) => g.key === key)!.rows.map((r) => r.id);

describe('board strip', () => {
  it('three groups in a fixed order: needs you, working, just finished', () => {
    const m = strip([idle('i'), delivered('d'), working('w'), waiting('a')]);
    expect(m.empty).toBe(false);
    expect(m.groups.map((g) => g.key)).toEqual(['needs', 'busy', 'done']);
    expect(ids(m, 'needs')).toEqual(['a']);
    expect(ids(m, 'busy')).toEqual(['w']);
    expect(ids(m, 'done')).toEqual(['d']);
  });

  it('a guessed wait stays a guess: its own tag, after the certain ones', () => {
    const m = strip([maybe('m'), waiting('a'), makeFakeAgent({ id: 'e', displayName: 'e', status: 'error', statusSince: NOW - M }, NOW)]);
    const rows = m.groups[0]!.rows;
    expect(rows.map((r) => r.id)).toEqual(['a', 'e', 'm']);
    expect(rows.map((r) => r.tag)).toEqual(['等你处理', '出错了', '可能在等你']);
    expect(rows[2]!.tone).toBe('maybeWaiting');
    expect(rows[0]!.time).toBe('等了3分');
  });

  it('working rows carry no tag; "cannot tell right now" comes after and says so', () => {
    const m = strip([working('u', { unconfirmedSince: NOW - 2 * M }), working('w')]);
    const rows = m.groups[1]!.rows;
    expect(rows.map((r) => r.id)).toEqual(['w', 'u']);
    expect(rows[0]!.tag).toBe('');
    expect(rows[0]!.time).toBe('5分');
    expect(rows[1]!.tag).toBe('暂时无法确认');
  });

  it('one row per person: the most urgent of their sessions', () => {
    const m = strip([working('w1', { staffId: 'p1' }), waiting('w2', { staffId: 'p1' }), working('w3', { staffId: 'p2' })]);
    expect(ids(m, 'needs')).toEqual(['w2']);
    expect(ids(m, 'busy')).toEqual(['w3']);
  });

  it('just finished: unseen deliveries, then turns that ended in the last 30 minutes, never twice', () => {
    const feed = [
      finished('f1', NOW - 5 * M, 'Fixed the rounding'),
      finished('f2', NOW - JUST_FINISHED_MS - M),
      finished('d', NOW - 4 * M),
      finished('f3', NOW - 10 * M)
    ];
    const m = strip([delivered('d'), idle('f1'), idle('f3')], { feed });
    const done = m.groups[2]!.rows;
    expect(done.map((r) => r.id)).toEqual(['d', 'f1', 'f3']);
    expect(done[0]!.tag).toBe('交付待看');
    expect(done[1]).toMatchObject({ tone: 'finished', tag: '', line: '完成：Fixed the rounding', time: '5分前' });
    expect(done[2]!.line).toBe('完成了一轮工作');
  });

  it('a finished subagent is not a row; a person already shown elsewhere is not repeated', () => {
    const sub = makeFakeAgent({ id: 's', displayName: 's', kind: 'subagent', status: 'idle' }, NOW);
    const m = strip([sub, working('w')], { feed: [finished('s', NOW - M), finished('w', NOW - M)] });
    expect(ids(m, 'done')).toEqual([]);
  });

  it('too many rows: the first ones, and "+N" for the rest', () => {
    const m = strip(
      Array.from({ length: 7 }, (_, i) => working(`w${i}`)),
      { maxRows: 3 }
    );
    expect(m.groups[1]!.rows).toHaveLength(3);
    expect(m.groups[1]!.more).toBe(4);
    expect(m.groups[0]!.more).toBe(0);
    expect(strip([working('a'), working('b')], { maxRows: 0 }).groups[1]!.rows).toHaveLength(1);
  });

  it('an empty office: one plain line (no groups of zeros)', () => {
    expect(strip([]).empty).toBe(true);
    expect(strip([], { feed: [finished('gone', NOW - M)] }).empty).toBe(false);
    // people who are idle are in the office: the groups show, each with "none"
    expect(strip([idle('i')]).empty).toBe(false);
  });

  it('English wording', () => {
    const m = strip([maybe('m'), working('w')], { locale: 'en', feed: [finished('x', NOW - 20_000)] });
    expect(m.groups[0]!.rows[0]!.time).toMatch(/^waited /);
    expect(m.groups[2]!.rows[0]!.line).toBe('Finished a turn');
  });

  it('minute-grained durations, rows that fit a band', () => {
    expect(boardDuration(20_000, 'zh-CN')).toBe('不到1分');
    expect(boardDuration(20_000, 'en')).toBe('<1m');
    expect(boardDuration(3 * M + 20_000, 'zh-CN')).toBe('3分');
    expect(rowsThatFit(250, 30, 52)).toBe(4);
    expect(rowsThatFit(50, 26, 25)).toBe(1);
    expect(rowsThatFit(10, 30, 52)).toBe(1);
  });

  it('demo people are marked on every row they appear in, real people never; the board counts them', () => {
    const demoWait = waiting('dw', { origin: 'demo' });
    const demoDone = delivered('dd');
    demoDone.origin = 'demo';
    const demoFinished = { ...idle('df'), origin: 'demo' as const };
    const m = strip([demoWait, waiting('rw'), working('rk'), demoDone, demoFinished], { feed: [finished('df', NOW - 5 * M)] });
    const rows = m.groups.flatMap((g) => g.rows);
    const demo = Object.fromEntries(rows.map((r) => [r.id, r.demo]));
    expect(demo).toEqual({ dw: true, rw: false, rk: false, dd: true, df: true });
    // the invented wait still says what it is, and is marked as demo next to it
    const needs = m.groups[0]!.rows;
    expect(needs.find((r) => r.id === 'dw')).toMatchObject({ tag: '等你处理', demo: true });
    expect(demoCount([demoWait, waiting('rw'), demoDone])).toBe(2);
    expect(demoCount([waiting('rw'), working('rk')])).toBe(0);
  });
});
