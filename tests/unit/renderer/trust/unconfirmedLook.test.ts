/** (WP9) The "unconfirmed" look and words in the engine, docs/TRUST.md §2.3 / §2.4 / §2.6. */
import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { LEGEND_COLOR } from '@shared/legend';
import { behaviourFor } from '../../../../src/renderer/src/engine/sim/director';
import { animFor } from '../../../../src/renderer/src/engine/render/characters';
import { figureAnim, figureFrame, figureMarker } from '../../../../src/renderer/src/engine/render/figure';
import { HUD_STYLE, STATUS_COLOR } from '../../../../src/renderer/src/engine/render/overlay';
import { OfficeSim } from '../../../../src/renderer/src/engine/sim/sim';
import { engineStrings, levelLine, unconfirmedLine } from '../../../../src/renderer/src/engine/text';
import { WIDGET_WORLD } from '../../../../src/renderer/src/engine/world/widgetMap';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';

const NOW = 1_765_000_000_000;
const MIN = 60_000;
const STEP = 1000 / 30;

function snap(id: string, patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id,
    sessionId: id,
    kind: 'main',
    origin: 'cli',
    displayName: id,
    avatarSeed: id.length * 7919 + id.charCodeAt(0),
    project: { key: '/p/a', cwd: '/p/a', name: 'a' },
    status: 'working',
    activity: 'running',
    statusSince: NOW - 20 * MIN,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: NOW - 30 * MIN,
    lastActivityAt: NOW - 6 * MIN,
    capabilities: { canMessage: false, canInterrupt: false, canApprove: false },
    currentTool: { id: 't1', name: 'Bash', activity: 'running', summary: 'npm test', startedAt: NOW - 6 * MIN },
    unconfirmedSince: NOW - 3 * MIN,
    ...patch
  };
}

describe('unconfirmed in the engine', () => {
  it('director: sits still at the desk, grey "?", dim screen, no tool badge, no hurry', () => {
    const b = behaviourFor({ status: 'working', activity: 'running', level: 'unconfirmed' });
    expect(b).toMatchObject({ zone: 'desk', pose: 'still', headIcon: 'unknown', toolIcon: null, screen: 'dim', hurry: false, sweat: false });
  });

  it('"still" is one held frame, in every posture', () => {
    for (const posture of ['deskBehind', 'deskFront', 'stand'] as const) {
      const a = animFor(posture, 'down', 'still');
      expect(a.frames).toHaveLength(1);
    }
    const f = figureAnim('idle', true);
    expect(f.frames).toHaveLength(1);
    expect(figureFrame({ pose: 'idle', uncertain: true, t: 0 })).toEqual(figureFrame({ pose: 'idle', uncertain: true, t: 7777 }));
    expect(figureMarker('idle', true)).toBe('unknown');
    expect(figureMarker('idle', false)).toBeNull();
  });

  it('office and widget scenes: the actor holds the still pose, never typing', () => {
    for (const [world, scene] of [
      [OFFICE_WORLD, 'office'],
      [WIDGET_WORLD, 'widget']
    ] as const) {
      const sim = new OfficeSim(world, { scene, seed: 3 });
      sim.setAgents([snap('u')], NOW);
      const poses = new Set<string>();
      for (let t = 0; t < 20_000; t += STEP) {
        sim.update(STEP);
        const a = sim.actors.get('u')!;
        if (a.atSpot) poses.add(a.pose);
      }
      expect([...poses], scene).toEqual(['still']);
    }
  });

  it('words: how long it has been silent and what it was last seen doing; the process only when known', () => {
    const a = snap('u');
    expect(unconfirmedLine(a, NOW, 'zh-CN', true)).toBe('暂时无法确认 · 已 6 分钟没有新动静（最后在：运行 npm test）');
    expect(unconfirmedLine({ ...a, origin: 'office', processRunning: true }, NOW, 'zh-CN', true)).toBe(
      '暂时无法确认 · 已 6 分钟没有新动静（最后在：运行 npm test） · 进程仍在运行'
    );
    expect(unconfirmedLine(a, NOW, 'en', true)).toBe('Unconfirmed · no new activity for 6m (last: running npm test)');
    expect(levelLine('unconfirmed', a, NOW, 'zh-CN')).toBe('暂时无法确认 · 已 6 分钟没有新动静');
    expect(levelLine('unconfirmed', a, NOW, 'zh-CN')).not.toMatch(/正在/);
    // last seen thinking: the plain verb, as in the widget and the office list ("思考", not "思考中")
    const t = { ...a, activity: 'thinking' as const, currentTool: undefined };
    expect(unconfirmedLine(t, NOW, 'zh-CN', true)).toBe('暂时无法确认 · 已 6 分钟没有新动静（最后在：思考）');
    expect(unconfirmedLine(t, NOW, 'en', true)).toBe('Unconfirmed · no new activity for 6m (last: thinking)');
  });

  it('"+N" chip words keep certain and maybe waits apart', () => {
    expect(engineStrings('zh-CN').foldedNeed(1)).toBe('1 人等你');
    expect(engineStrings('zh-CN').foldedMaybe(1)).toBe('1 人可能在等你');
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 6 });
    const crew = Array.from({ length: 10 }, (_, i) => snap(`n${String(i).padStart(2, '0')}`, { status: 'waiting', unconfirmedSince: undefined, waiting: { reason: 'permission', certain: true } }));
    crew.push(snap('m1', { status: 'waiting', unconfirmedSince: undefined, waiting: { reason: 'permission', certain: false }, statusSince: NOW - MIN }));
    crew.push(snap('m2', { status: 'waiting', unconfirmedSince: undefined, waiting: { reason: 'permission', certain: false }, statusSince: NOW - MIN }));
    sim.setAgents(crew, NOW);
    for (let t = 0; t < 3000; t += STEP) sim.update(STEP);
    expect(sim.hiddenNeedsMe).toBe(3);
    expect(sim.hiddenMaybe).toBeGreaterThanOrEqual(1);
  });

  it('legend colours: unconfirmed grey, delivered blue, waiting amber', () => {
    expect(HUD_STYLE.unconfirmed.fill).toBe(LEGEND_COLOR.unconfirmed);
    expect(HUD_STYLE.delivered.fill).toBe(LEGEND_COLOR.delivered);
    expect(HUD_STYLE.waiting.fill).toBe(LEGEND_COLOR.waiting);
    expect(HUD_STYLE.maybeWaiting.fill).toBe(LEGEND_COLOR.maybeWaiting);
    expect(STATUS_COLOR.done).toBe(LEGEND_COLOR.delivered);
  });
});
