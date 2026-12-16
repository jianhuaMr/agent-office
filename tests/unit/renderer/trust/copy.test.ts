/** (WP9) Words and counts: guesses say they are guesses; unconfirmed never claims work (TRUST.md §2.3/§2.4). */
import { describe, expect, it } from 'vitest';
import { buildRoster, countAttention } from '@shared/attention';
import type { AgentSnapshot } from '@shared/types';
import { agentPhrase } from '../../../../src/renderer/src/i18n/agentText';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { awayDigest, cardLine, pillText, poseFor, rosterLayout, statusLine, timeLabel } from '../../../../src/renderer/src/ui/widget/model';

const NOW = 1_800_000_000_000;
const M = 60_000;

const unconfirmed = (patch: Partial<AgentSnapshot> = {}): AgentSnapshot =>
  makeFakeAgent(
    {
      id: 'u',
      displayName: '阿灰',
      status: 'working',
      activity: 'running',
      statusSince: NOW - 20 * M,
      lastActivityAt: NOW - 6 * M,
      unconfirmedSince: NOW - 3 * M,
      currentTool: { id: 't', name: 'Bash', activity: 'running', summary: 'npm test', startedAt: NOW - 6 * M },
      ...patch
    },
    NOW
  );
const sure = (id: string): AgentSnapshot =>
  makeFakeAgent({ id, status: 'waiting', activity: 'running', waiting: { reason: 'permission', certain: true }, statusSince: NOW - M }, NOW);
const maybe = (id: string): AgentSnapshot =>
  makeFakeAgent({ id, status: 'waiting', activity: 'running', waiting: { reason: 'permission', certain: false }, statusSince: NOW - M }, NOW);

describe('unconfirmed copy', () => {
  it('cards, rows and lists say we cannot confirm, how long it is silent and what was last seen', () => {
    const [e] = buildRoster([unconfirmed()]);
    expect(e!.level).toBe('unconfirmed');
    expect(poseFor(e!)).toEqual({ pose: 'idle', uncertain: true });
    expect(statusLine(e!, NOW, 'zh-CN')).toBe('暂时无法确认 · 已 6 分钟没有新动静（最后在：运行 npm test）');
    expect(cardLine(e!, NOW, 'zh-CN')).toBe('暂时无法确认');
    expect(timeLabel(e!, NOW, 'zh-CN')).toBe('6分无动静');
    expect(agentPhrase(unconfirmed(), 'zh-CN')).toBe('暂时无法确认（最后在：运行 npm test）');
    for (const s of [statusLine(e!, NOW, 'zh-CN'), cardLine(e!, NOW, 'zh-CN'), agentPhrase(unconfirmed(), 'zh-CN')]) {
      expect(s).not.toMatch(/正在/);
    }
  });

  it('office agents whose process still runs say so', () => {
    const [e] = buildRoster([unconfirmed({ origin: 'office', processRunning: true })]);
    expect(statusLine(e!, NOW, 'zh-CN')).toBe('暂时无法确认 · 已 6 分钟没有新动静（最后在：运行 npm test） · 进程仍在运行');
    expect(statusLine(e!, NOW, 'en')).toMatch(/^Unconfirmed · no new activity for 6 min \(last: running npm test\) · process still running$/);
  });

  it('the calm pill counts unconfirmed agents apart from the working ones', () => {
    const c = countAttention(buildRoster([unconfirmed(), makeFakeAgent({ id: 'w', status: 'working', activity: 'writing' }, NOW)]));
    expect(pillText(c, 'zh-CN')).toEqual({ hot: false, text: '1 人工作中 · 1 人暂时无法确认' });
  });
});

describe('certain and guessed waits are counted and worded apart', () => {
  it('pill: "1 人等你 · 1 人可能在等你"', () => {
    const c = countAttention(buildRoster([sure('a'), maybe('b')]));
    expect(pillText(c, 'zh-CN').text).toBe('1 人等你 · 1 人可能在等你');
  });

  it('away digest: separate rows', () => {
    const d = awayDigest([sure('a'), maybe('b')], NOW - 30 * M, 30 * M, NOW)!;
    expect(d.waiting.map((e) => e.agent.id)).toEqual(['a']);
    expect(d.maybe.map((e) => e.agent.id)).toEqual(['b']);
  });

  it('"+N" card: needsMe and maybe apart', () => {
    const crew = [...['x1', 'x2', 'x3'].map((id) => makeFakeAgent({ id, status: 'idle' }, NOW)), sure('a'), maybe('b')];
    const layout = rosterLayout(buildRoster(crew), 2);
    expect(layout.more).toMatchObject({ count: 3, needsMe: 0 });
    const layout2 = rosterLayout(buildRoster([sure('a1'), sure('a2'), maybe('b')]), 1);
    expect(layout2.more).toMatchObject({ count: 2, needsMe: 2, maybe: 1 });
  });

  it('a guessed wait in the office list says "可能"', () => {
    expect(agentPhrase(maybe('b'), 'zh-CN')).toMatch(/^可能/);
    expect(agentPhrase(sure('a'), 'zh-CN')).not.toMatch(/^可能/);
  });
});
