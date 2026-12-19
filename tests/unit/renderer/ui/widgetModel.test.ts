import { describe, expect, it } from 'vitest';
import { buildRoster, countAttention } from '@shared/attention';
import type { AgentSnapshot } from '@shared/types';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { buildWidgetPreset } from '../../../../src/renderer/src/mock/widgetPresets';
import { createOfficeApiMock } from '../../../../src/renderer/src/mock/officeApiMock';
import {
  pinnedLeaveDelay,
  PILL_COLLAPSE_MS,
  QUICK_LEAVE_MS,
  activityWithElapsed,
  awayDigest,
  cardLine,
  deliveryFacts,
  domZoom,
  minutesLabel,
  nextForm,
  overlayOffset,
  pillHeads,
  pillText,
  poseFor,
  rosterLayout,
  deliveredKindOf,
  shortDuration,
  statusLine,
  timeLabel,
  waitingDetail
} from '../../../../src/renderer/src/ui/widget/model';

const NOW = 1_800_000_000_000;
const M = 60_000;

function cast(n: number): AgentSnapshot[] {
  return Array.from({ length: n }, (_, i) =>
    makeFakeAgent({ id: `a${i}`, displayName: `A${i}`, status: 'working', activity: 'writing', statusSince: NOW - i * M, turnStartedAt: NOW - i * M }, NOW)
  );
}

describe('roster layout', () => {
  it('shows everyone up to the limit, no "+N"', () => {
    const e = buildRoster(cast(5));
    expect(rosterLayout(e, 8)).toEqual({ shown: e, more: null });
    expect(rosterLayout(e, 5).more).toBeNull();
  });

  it('20 people, max 8: 8 cards in attention order + "+12"', () => {
    const entries = buildRoster(buildWidgetPreset('w20', NOW));
    const l = rosterLayout(entries, 8);
    expect(l.shown).toHaveLength(8);
    expect(l.shown.slice(0, 5).map((e) => e.level)).toEqual(['waiting', 'error', 'maybeWaiting', 'delivered', 'delivered']);
    expect(l.more).toMatchObject({ count: 12, needsMe: 0 });
    expect(l.more?.counts.working).toBe(12);
  });

  it('needs-me people always get the first cards; only when they overflow does "+N" hold some (amber)', () => {
    const agents = cast(12).map((a, i) =>
      i % 2 === 0 ? { ...a, status: 'waiting' as const, waiting: { reason: 'permission' as const, certain: true }, statusSince: NOW - (20 - i) * M } : a
    );
    const l = rosterLayout(buildRoster(agents), 4);
    expect(l.shown.every((e) => e.level === 'waiting')).toBe(true);
    expect(l.more).toMatchObject({ count: 8, needsMe: 2 });
    // waited longest first
    expect(l.shown.map((e) => e.agent.id)).toEqual(['a0', 'a2', 'a4', 'a6']);
  });

  it('a non-positive limit still shows one card', () => {
    expect(rosterLayout(buildRoster(cast(3)), 0).shown).toHaveLength(1);
  });
});

describe('pill', () => {
  it('calm: working + deliveries; hot: who needs me (certain and maybe apart) and who failed', () => {
    const w5 = buildRoster(buildWidgetPreset('w5', NOW));
    // (WP9) a guessed wait is never added to the certain count (TRUST.md §2.4)
    expect(pillText(countAttention(w5), 'zh-CN')).toEqual({ hot: true, text: '1 人等你 · 1 人可能在等你 · 1 人出错' });
    expect(pillText(countAttention(w5), 'en')).toEqual({ hot: true, text: '1 need you · 1 may need you · 1 error' });
    expect(pillHeads(w5).map((e) => e.level)).toEqual(['waiting', 'error', 'maybeWaiting']);
    const calm = buildRoster([
      ...cast(5),
      makeFakeAgent({ id: 'd', status: 'idle', delivery: { at: NOW, durationSec: 60, edits: 1, commands: 1 } }, NOW),
      makeFakeAgent({ id: 'd2', status: 'done', delivery: { at: NOW, durationSec: 60, edits: 1, commands: 1 } }, NOW)
    ]);
    expect(pillText(countAttention(calm), 'zh-CN')).toEqual({ hot: false, text: '5 人工作中 · 2 份交付' });
    expect(pillText(countAttention([]), 'zh-CN').text).toBe('办公室没人');
    expect(pillText(countAttention(buildRoster([makeFakeAgent({ id: 'i', status: 'idle' }, NOW)])), 'zh-CN').text).toBe('1 人空闲');
  });

  it('heads: at most 3', () => {
    expect(pillHeads(buildRoster(buildWidgetPreset('w20hot', NOW)))).toHaveLength(3);
  });
});

describe('text', () => {
  it('short durations for cards', () => {
    expect(shortDuration(42_000, 'zh-CN')).toBe('42秒');
    expect(shortDuration(3 * M + 5000, 'zh-CN')).toBe('3分');
    expect(shortDuration(65 * M, 'zh-CN')).toBe('1时5分');
    expect(shortDuration(65 * M, 'en')).toBe('1h5m');
    expect(shortDuration(-5, 'en')).toBe('0s');
    expect(minutesLabel(32 * M + 10_000, 'zh-CN')).toBe('32 分钟');
    expect(minutesLabel(10_000, 'zh-CN')).toBe('1 分钟');
    expect(minutesLabel(125 * M, 'en')).toBe('2 h 5 min');
  });

  it('working without readable thoughts: activity + elapsed, never "…"', () => {
    const a = makeFakeAgent(
      {
        id: 'x',
        status: 'working',
        activity: 'running',
        currentTool: { id: 't', name: 'Bash', activity: 'running', summary: 'npm test', startedAt: NOW - 42_000 }
      },
      NOW
    );
    const [e] = buildRoster([a]);
    if (!e) throw new Error('no entry');
    expect(statusLine(e, NOW, 'zh-CN')).toBe('正在运行 npm test · 42 秒');
    const thinking = makeFakeAgent({ id: 'y', status: 'working', activity: 'thinking', turnStartedAt: NOW - 12_000 }, NOW);
    expect(activityWithElapsed(thinking, NOW, 'zh-CN')).toBe('思考中 · 12 秒');
    const live = { ...thinking, liveText: { text: '  先把 parser 的\n错误分支拆出来  ', kind: 'thinking' as const, at: NOW } };
    const [le] = buildRoster([live]);
    if (!le) throw new Error('no entry');
    expect(statusLine(le, NOW, 'zh-CN')).toBe('先把 parser 的 错误分支拆出来');
    expect(statusLine(le, NOW, 'zh-CN')).not.toMatch(/^…$/);
  });

  it('card line is short; status line and hover carry the detail', () => {
    const entries = buildRoster(buildWidgetPreset('w5', NOW));
    const byLevel = (l: string) => entries.find((e) => e.level === l)!;
    expect(cardLine(byLevel('waiting'), NOW, 'zh-CN')).toBe('等你授权');
    expect(statusLine(byLevel('waiting'), NOW, 'zh-CN')).toBe('等你授权 Bash');
    expect(waitingDetail(byLevel('waiting').agent, 'zh-CN')).toBe('想运行：npm publish --access public');
    expect(cardLine(byLevel('maybeWaiting'), NOW, 'zh-CN')).toBe('可能在等你');
    expect(statusLine(byLevel('maybeWaiting'), NOW, 'zh-CN')).toBe('可能等你授权 Edit');
    expect(cardLine(byLevel('error'), NOW, 'zh-CN')).toBe('出错了');
    expect(cardLine(byLevel('waiting'), NOW, 'en')).toBe('Approve?');
    expect(cardLine(byLevel('error'), NOW, 'en')).toBe('Error');
    expect(statusLine(byLevel('error'), NOW, 'zh-CN')).toContain('529');
    expect(statusLine(byLevel('delivered'), NOW, 'zh-CN')).toMatch(/^完成：/);
    expect(timeLabel(byLevel('waiting'), NOW, 'zh-CN')).toBe('等了3分');
    expect(timeLabel(byLevel('delivered'), NOW, 'zh-CN')).toBe('12分前');
  });

  it('a subagent waiting escalates its parent, and the line names it', () => {
    const parent = makeFakeAgent({ id: 'p', displayName: '小橙', status: 'working', activity: 'writing' }, NOW);
    const kid = makeFakeAgent(
      { id: 'p/k', displayName: '豆芽', kind: 'subagent', parentId: 'p', status: 'waiting', waiting: { reason: 'question', certain: true } },
      NOW
    );
    const [e] = buildRoster([parent, kid]);
    if (!e) throw new Error('no entry');
    expect(e.level).toBe('waiting');
    expect(statusLine(e, NOW, 'zh-CN')).toBe('豆芽：有问题想问你');
  });

  it('delivery facts', () => {
    expect(deliveryFacts({ at: NOW, durationSec: 252, edits: 5, commands: 5, files: ['parser.ts', 'a.ts', 'b.ts'] }, 'zh-CN')).toEqual([
      '用时 4 分 12 秒',
      '改了 3 个文件（parser.ts…）',
      '跑了 5 次命令'
    ]);
    expect(deliveryFacts({ at: NOW, durationSec: 30, edits: 2, commands: 0 }, 'en')).toEqual(['took 30s', '2 edits']);
    expect(deliveryFacts({ at: NOW, durationSec: 30, edits: 1, commands: 0, files: ['x.ts'] }, 'en')).toEqual(['took 30s', 'edited x.ts']);
  });
});

describe('poses (same as the office)', () => {
  it('maps attention levels to figure poses', () => {
    const entries = buildRoster(buildWidgetPreset('w5', NOW));
    expect(entries.map((e) => [e.level, poseFor(e)])).toEqual([
      ['waiting', { pose: 'raiseHand', uncertain: false }],
      ['error', { pose: 'error', uncertain: false }],
      ['maybeWaiting', { pose: 'raiseHand', uncertain: true }],
      ['delivered', expect.objectContaining({ pose: expect.stringMatching(/^(idle|sleep)$/), uncertain: false, deskItem: expect.any(String) })],
      ['delivered', expect.objectContaining({ pose: expect.stringMatching(/^(idle|sleep)$/), uncertain: false, deskItem: expect.any(String) })]
    ]);
    // (WP10) a delivered person is drawn by what they do now, the work on the desk in front
    const sheet = buildRoster([
      makeFakeAgent({ id: 'd', status: 'idle', delivery: { at: NOW, durationSec: 1, edits: 0, commands: 0, kind: 'sheet' } }, NOW)
    ])[0]!;
    expect(poseFor(sheet)).toEqual({ pose: 'idle', uncertain: false, deskItem: 'sheet' });
    // the pill's delivery count carries the main kind over every unseen delivery
    const dl = buildRoster(buildWidgetPreset('wdlv', NOW));
    expect(dl.filter((e) => e.level === 'delivered').map((e) => e.agent.delivery?.kind).sort()).toEqual(['note', 'sheet', 'slides']);
    expect(deliveredKindOf(dl)).toBe('sheet');
    expect(deliveredKindOf(buildRoster(buildWidgetPreset('w1', NOW)))).toBeUndefined();
    const resting = buildRoster([makeFakeAgent({ id: 'r', status: 'resting' }, NOW)])[0]!;
    expect(poseFor(resting).pose).toBe('sleep');
    const thinking = buildRoster([makeFakeAgent({ id: 't', status: 'working', activity: 'thinking' }, NOW)])[0]!;
    expect(poseFor(thinking).pose).toBe('think');
  });
});

describe('away digest', () => {
  it('counts deliveries since the user left, who needs them now and who still works', () => {
    const agents = buildWidgetPreset('w20', NOW);
    const d = awayDigest(agents, NOW - 32 * M, 32 * M, NOW);
    expect(d?.delivered.map((e) => e.agent.displayName)).toEqual(['Pixel', 'Mochi']);
    expect(d?.waiting.map((e) => e.level)).toEqual(['waiting']);
    expect(d?.maybe.map((e) => e.level)).toEqual(['maybeWaiting']);
    expect(d?.errors).toHaveLength(1);
    expect(d?.working).toHaveLength(15);
    expect(d?.longestWaitMs).toBe(3 * M);
    // a delivery from before the absence is not news
    expect(awayDigest(agents, NOW - 20 * M, 20 * M, NOW)?.delivered.map((e) => e.agent.displayName)).toEqual(['Pixel']);
    expect(awayDigest([], NOW - M, M, NOW)).toBeNull();
  });
});

describe('forms and geometry', () => {
  it('double-click cycles office → roster → pill → office', () => {
    expect(nextForm('office')).toBe('roster');
    expect(nextForm('roster')).toBe('pill');
    expect(nextForm('pill')).toBe('office');
  });

  it('overlay cards open over their target, clamped to the body, from the anchored side', () => {
    // body 600 wide, card 248, target centred at 100 → starts at 0 (left anchor)
    expect(overlayOffset(100, 248, 600, 'bottom-left')).toBe(0);
    expect(overlayOffset(400, 248, 600, 'bottom-left')).toBe(276);
    expect(overlayOffset(590, 248, 600, 'bottom-left')).toBe(352);
    // right anchor: offset measured from the right edge
    expect(overlayOffset(590, 248, 600, 'top-right')).toBe(0);
    expect(overlayOffset(100, 248, 600, 'top-right')).toBe(352);
    // card wider than the body: flush with the anchored edge
    expect(overlayOffset(50, 300, 180, 'bottom-right')).toBe(0);
  });

  it('size setting → DOM zoom', () => {
    expect([domZoom(1), domZoom(2), domZoom(3)]).toEqual([0.85, 1, 1.25]);
  });
});

describe('widget presets and the mock (synthetic data, §9 composition)', () => {
  it('w5 / w20 hold 1 waiting, 1 maybe, 1 error, 2 delivered, the rest working', () => {
    for (const [preset, total] of [
      ['w5', 5],
      ['w20', 20]
    ] as const) {
      const c = countAttention(buildRoster(buildWidgetPreset(preset, NOW)));
      expect(c).toMatchObject({ waiting: 1, maybeWaiting: 1, error: 1, delivered: 2, working: total - 5, total });
    }
    expect(countAttention(buildRoster(buildWidgetPreset('w20hot', NOW))).needsMe).toBe(10);
  });

  it('acknowledge clears one delivery or all', async () => {
    const api = createOfficeApiMock({ agents: buildWidgetPreset('w5', NOW), living: false, freeze: true });
    const withDelivery = () => api.simulation.list().filter((a) => a.delivery).map((a) => a.displayName);
    expect(withDelivery()).toEqual(['Pixel', 'Mochi']);
    const pixel = api.simulation.list().find((a) => a.displayName === 'Pixel')!;
    await api.acknowledge(pixel.id);
    expect(withDelivery()).toEqual(['Mochi']);
    await api.acknowledge('all');
    expect(withDelivery()).toEqual([]);
  });

  it('counts today\'s deliveries, and keeps counting them once they are seen (info screen 今日交付)', async () => {
    const api = createOfficeApiMock({ agents: buildWidgetPreset('w5', Date.now()), living: false, freeze: true });
    const midnight = new Date().setHours(0, 0, 0, 0);
    const n = api.simulation.stats().today.deliveries;
    expect(n).toBe(api.simulation.list().filter((a) => a.kind === 'main' && a.delivery && a.delivery.at >= midnight).length);
    await api.acknowledge('all');
    expect(api.simulation.stats().today.deliveries).toBe(n);
  });

  it('acknowledge with `at` clears only the delivery the user saw, not a newer one', async () => {
    const api = createOfficeApiMock({ agents: buildWidgetPreset('w5', NOW), living: false, freeze: true });
    const pixel = api.simulation.list().find((a) => a.displayName === 'Pixel')!;
    const at = pixel.delivery!.at;
    await api.acknowledge(pixel.id, at - 1);
    expect(api.simulation.list().find((a) => a.id === pixel.id)?.delivery?.at).toBe(at);
    await api.acknowledge(pixel.id, at);
    expect(api.simulation.list().find((a) => a.id === pixel.id)?.delivery).toBeUndefined();
  });
});

describe('pinnedLeaveDelay (cards that must close without a window blur)', () => {
  it('the quick card folds after the pointer leaves only when the window has no focus (no blur will come)', () => {
    expect(pinnedLeaveDelay('quick', false)).toBe(QUICK_LEAVE_MS);
    // focused window: a click elsewhere blurs it, which closes the card; leaving alone keeps it
    expect(pinnedLeaveDelay('quick', true)).toBeNull();
  });

  it('the pill list and the away card fold after the pointer leaves, focused or not', () => {
    for (const focused of [true, false]) {
      expect(pinnedLeaveDelay('pillList', focused)).toBe(PILL_COLLAPSE_MS);
      expect(pinnedLeaveDelay('away', focused)).toBe(800);
    }
  });

  it('the quick card waits longer than the pill list (it has buttons to reach)', () => {
    expect(QUICK_LEAVE_MS).toBeGreaterThan(PILL_COLLAPSE_MS);
  });
});
