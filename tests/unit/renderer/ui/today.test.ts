/**
 * (v0.3.0) 【今天】 list builder: words the collaboration record's moments (synthetic fixtures),
 * newest first, today and yesterday apart, a request and its outcome on one line, no counts.
 */
import { describe, expect, it } from 'vitest';
import type { CollabMoment, CollabState } from '@shared/collab';
import type { AgentSnapshot } from '@shared/types';
import { buildToday, startOfLocalDay } from '../../../../src/renderer/src/ui/lib/today';

const DAY = new Date(2026, 11, 19, 0, 0, 0).getTime();
const at = (h: number, m: number, dayOffset = 0): number => DAY + dayOffset * 86_400_000 + (h * 60 + m) * 60_000;
const NOW = at(15, 0);

function agent(id: string, name: string, project: string, over: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id,
    sessionId: id,
    kind: 'main',
    origin: 'cli',
    displayName: name,
    avatarSeed: 1,
    project: { key: `/w/${project}`, cwd: `/w/${project}`, name: project },
    status: 'idle',
    activity: 'none',
    statusSince: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 1 },
    createdAt: 0,
    lastActivityAt: 0,
    ...over
  };
}

let n = 0;
function m(kind: CollabMoment['kind'], agentId: string | null, startAt: number, over: Partial<CollabMoment> = {}): CollabMoment {
  n += 1;
  return { id: `m${n}`, kind, agentId, startAt, endAt: startAt, certainty: 'certain', evidence: [], live: false, ...over };
}
const state = (moments: CollabMoment[]): CollabState => ({ seq: 1, me: { presence: 'present' }, moments });

const AGENTS: Record<string, AgentSnapshot> = {
  blue: agent('blue', '阿蓝', '财务'),
  green: agent('green', '阿绿', '官网', {
    delivery: { at: at(11, 30), durationSec: 60, edits: 1, commands: 0, items: [{ path: '/w/官网/季度分析.pptx', name: '季度分析.pptx', kind: 'slides' }] }
  })
};

const texts = (rows: { time: string; text: string }[]) => rows.map((r) => `${r.time} ${r.text}`);

describe('buildToday', () => {
  it('words each moment, newest first; a request and its outcome are one line', () => {
    const s = state([
      m('handover', 'blue', at(10, 42)),
      m('workingWith', 'blue', at(10, 50), { endAt: at(11, 20) }),
      m('asksMe', 'blue', at(11, 5), { reason: 'permission', endAt: at(11, 6) }),
      m('approved', 'blue', at(11, 6), { reason: 'permission' }),
      m('delivery', 'green', at(11, 30), { files: 2 }),
      m('asksMe', 'green', at(12, 0), { reason: 'question', endAt: at(12, 1) }),
      m('approved', 'green', at(12, 1), { reason: 'question' }),
      m('asksMe', 'blue', at(13, 0), { reason: 'permission', endAt: at(13, 1) }),
      m('longRun', 'blue', at(13, 1), { certainty: 'likely', endAt: at(13, 4) }),
      m('approved', 'blue', at(13, 4)),
      m('asksMe', 'blue', at(14, 0), { reason: 'permission', endAt: at(14, 1) }),
      m('notApproved', 'blue', at(14, 1)),
      m('asksMe', 'green', at(14, 10), { reason: 'permission', endAt: at(14, 12) }),
      m('requestGone', 'green', at(14, 12)),
      m('asksMe', 'blue', at(14, 50), { reason: 'permission', endAt: undefined }),
      m('awaySummary', null, at(14, 55))
    ]);
    expect(texts(buildToday(s, NOW, AGENTS, 'zh-CN').today)).toEqual([
      '14:50 阿蓝 来找你确认（在等你）',
      '14:10 阿绿 来找你确认（请求不见了）',
      '14:00 阿蓝 来找你确认（未执行）',
      '13:00 阿蓝 来找你确认（已同意）',
      '12:00 阿绿 来问你问题（已回答）',
      '11:30 阿绿 交付了 季度分析.pptx',
      '11:05 阿蓝 来找你确认（已同意）',
      '10:50 你和 阿蓝 一起在做',
      '10:42 你交代给 阿蓝 · 财务'
    ]);
  });

  it('a request still going on reads "maybe running" while it is a long run', () => {
    const s = state([m('asksMe', 'blue', at(14, 0), { reason: 'permission', endAt: at(14, 1) }), m('longRun', 'blue', at(14, 1), { endAt: undefined })]);
    expect(texts(buildToday(s, NOW, AGENTS, 'zh-CN').today)).toEqual(['14:00 阿蓝 来找你确认（可能已在运行）']);
  });

  it('yesterday apart; older days and outcomes without their request are left out', () => {
    const s = state([
      m('handover', 'blue', at(23, 50, -2)),
      m('handover', 'blue', at(9, 0, -1)),
      m('delivery', 'blue', at(18, 0, -1), { files: 1 }),
      m('approved', 'green', at(9, 30)),
      m('handover', 'green', at(9, 40))
    ]);
    const list = buildToday(s, NOW, AGENTS, 'zh-CN');
    expect(texts(list.today)).toEqual(['09:40 你交代给 阿绿 · 官网']);
    // a delivery whose files are no longer on the desk keeps its line, without a count
    expect(texts(list.yesterday)).toEqual(['18:00 阿蓝 交付了文件', '09:00 你交代给 阿蓝 · 财务']);
  });

  it('a colleague who left is "a colleague", demo moments say so, English works', () => {
    const s = state([m('handover', 'gone', at(10, 0)), m('handover', 'blue', at(11, 0), { demo: true })]);
    expect(texts(buildToday(s, NOW, AGENTS, 'zh-CN').today)).toEqual(['11:00 你交代给 阿蓝 · 财务（演示）', '10:00 你交代给 一位同事']);
    const r = buildToday(s, NOW, AGENTS, 'en').today;
    expect(r.map((x) => x.text)).toEqual(['You handed 阿蓝 a task · 财务 (demo)', 'You handed a colleague a task']);
    expect(r[0]).toMatchObject({ agentId: 'blue', demo: true });
  });

  it('no counts, totals or streaks anywhere; empty record → empty lists', () => {
    expect(buildToday(undefined, NOW, AGENTS, 'zh-CN')).toEqual({ today: [], yesterday: [] });
    const many = state(Array.from({ length: 30 }, (_, i) => m('delivery', 'blue', at(9, i), { files: 3 })));
    for (const r of buildToday(many, NOW, AGENTS, 'zh-CN').today) expect(r.text).not.toMatch(/\d/);
  });

  it('local midnight', () => {
    expect(startOfLocalDay(at(15, 0))).toBe(DAY);
    expect(startOfLocalDay(DAY)).toBe(DAY);
  });
});
