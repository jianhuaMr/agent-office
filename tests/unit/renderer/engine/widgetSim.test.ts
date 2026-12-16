import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { foldedChip } from '../../../../src/renderer/src/engine/sim/hud';
import { OfficeSim } from '../../../../src/renderer/src/engine/sim/sim';
import { engineStrings } from '../../../../src/renderer/src/engine/text';
import { WIDGET_WORLD } from '../../../../src/renderer/src/engine/world/widgetMap';

const NOW = 1_765_000_000_000;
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
    activity: 'thinking',
    statusSince: NOW - 60_000,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: NOW - 100_000,
    lastActivityAt: NOW,
    capabilities: { canMessage: false, canInterrupt: false, canApprove: false },
    ...patch
  };
}

const delivery = { at: NOW - 1000, durationSec: 300, summary: 'done', edits: 3, commands: 2 };
const calmCrew = (): AgentSnapshot[] => Array.from({ length: 6 }, (_, i) => snap(`c${i}`, { status: 'idle', activity: 'none', statusSince: NOW - 10_000 }));

/** run `ms` of simulation, reporting whether anybody left their seat or did a life action */
function watch(sim: OfficeSim, ms: number): { moved: boolean; life: boolean } {
  const home = new Map(sim.list.map((a) => [a.id, [a.x, a.y]]));
  let moved = false;
  let life = false;
  for (let t = 0; t < ms; t += STEP) {
    sim.update(STEP);
    for (const a of sim.list) {
      const h = home.get(a.id)!;
      if (Math.abs(a.x - h[0]!) > 0.5 || Math.abs(a.y - h[1]!) > 0.5) moved = true;
      if (a.micro !== 'none' || a.gesture !== 'none' || a.wanderUntil > sim.time) life = true;
    }
  }
  return { moved, life };
}

describe('widget motion budget and focus mode (WIDGET.md §3)', () => {
  it('without focus, resting agents eventually do a small life action, one at a time', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 4 });
    sim.setAgents(calmCrew(), NOW);
    let maxBusy = 0;
    let any = false;
    for (let t = 0; t < 240_000; t += STEP) {
      sim.update(STEP);
      const busy = sim.list.filter((a) => a.micro !== 'none' || a.gesture !== 'none' || a.wanderUntil > sim.time).length;
      maxBusy = Math.max(maxBusy, busy);
      if (busy) any = true;
    }
    expect(any).toBe(true);
    expect(maxBusy).toBeLessThanOrEqual(1);
  });

  it('focus mode: no wandering and no life actions', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 4, focus: true });
    sim.setAgents(calmCrew(), NOW);
    expect(watch(sim, 240_000)).toEqual({ moved: false, life: false });
  });

  it('switching focus on cancels a running life action', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 4 });
    sim.setAgents(calmCrew(), NOW);
    for (let t = 0; t < 240_000 && !sim.list.some((a) => a.micro !== 'none' || a.gesture !== 'none' || a.wanderUntil > sim.time); t += STEP) sim.update(STEP);
    sim.setFocus(true);
    expect(sim.list.every((a) => a.micro === 'none' && a.gesture === 'none' && a.wanderUntil === 0)).toBe(true);
  });

  it('(WP10) a delivery: one stretch, the put-down, then the deliverable is on the desk', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 2 });
    sim.setAgents([snap('d')], NOW);
    sim.setAgents([snap('d', { status: 'done', activity: 'none', statusSince: NOW + 100, delivery })], NOW + 100);
    const a = sim.actors.get('d')!;
    const desk = a.spot;
    expect(desk?.kind).toBe('desk');
    expect(a.placed).toBe(false);
    const poses: string[] = [];
    for (let t = 0; t < 2500; t += STEP) {
      sim.update(STEP);
      if (poses[poses.length - 1] !== a.pose) poses.push(a.pose);
    }
    expect(poses).toEqual(['stretch', 'putDown', 'idle']);
    expect(a.placed).toBe(true);
    expect(sim.events.some((e) => e.type === 'placed' && e.id === 'd')).toBe(true);
    // the desk stays theirs while they live their idle life (a break walk may happen)
    for (let t = 0; t < 180_000; t += STEP) {
      sim.update(STEP);
      expect(sim.seating.homeOf('d')).toBe(desk);
    }
    expect(a.placed).toBe(true);
  });

  it('focus mode: no stretch, the deliverable appears at once', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 2, focus: true });
    sim.setAgents([snap('d')], NOW);
    sim.setAgents([snap('d', { status: 'done', activity: 'none', statusSince: NOW + 100, delivery })], NOW + 100);
    const a = sim.actors.get('d')!;
    expect(a.placed).toBe(true);
    for (let t = 0; t < 2000; t += STEP) {
      sim.update(STEP);
      expect(a.pose).not.toBe('stretch');
      expect(a.pose).not.toBe('putDown');
    }
  });

  it('maybe waiting = small raise, waiting = full raise', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 2 });
    sim.setAgents(
      [
        snap('sure', { status: 'waiting', waiting: { reason: 'permission', certain: true } }),
        snap('maybe', { status: 'waiting', waiting: { reason: 'unknown', certain: false } })
      ],
      NOW
    );
    sim.update(STEP);
    expect(sim.actors.get('sure')!.pose).toBe('raiseHand');
    expect(sim.actors.get('maybe')!.pose).toBe('raiseHalf');
    expect(sim.actors.get('maybe')!.beh.headIcon).toBe('question');
  });

  it('20 agents: whoever needs me gets a desk, the rest fill the lounge and the "+N" count', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 5 });
    const crew = Array.from({ length: 20 }, (_, i) => snap(`w${String(i).padStart(2, '0')}`));
    sim.setAgents(crew, NOW);
    run(sim, 5000);
    // later, the last three start needing the user
    const later = crew.map((a, i) =>
      i === 17 ? { ...a, status: 'waiting' as const, waiting: { reason: 'permission' as const, certain: true } } : i === 18 ? { ...a, status: 'error' as const } : i === 19 ? { ...a, status: 'waiting' as const, waiting: { reason: 'unknown' as const, certain: false } } : a
    );
    sim.setAgents(later, NOW + 5000);
    run(sim, 20_000);
    for (const id of ['w17', 'w18', 'w19']) {
      const a = sim.actors.get(id)!;
      expect(a.hidden, id).toBe(false);
      expect(a.spot?.kind, id).toBe('desk');
    }
    expect(sim.list.filter((a) => !a.hidden)).toHaveLength(9);
    expect(sim.hiddenCount).toBe(11);
    expect(sim.hiddenNeedsMe).toBe(0);
  });

  it('more people need me than fit: the folded ones make the "+N" chip amber (hiddenNeedsMe)', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 6 });
    const crew = Array.from({ length: 11 }, (_, i) => snap(`n${String(i).padStart(2, '0')}`, { status: 'waiting', waiting: { reason: 'permission', certain: true } }));
    crew.push(snap('worker'));
    sim.setAgents(crew, NOW);
    run(sim, 3000);
    expect(sim.hiddenCount).toBe(3);
    expect(sim.hiddenNeedsMe).toBe(2);
    expect(sim.actors.get('worker')!.hidden).toBe(true);
  });
});

describe('(WP9) the island "+N" chip says what the folded people are, coloured by the most urgent', () => {
  const W = { status: 'waiting' as const, waiting: { reason: 'permission' as const, certain: true } };
  const chipOf = (sim: OfficeSim, locale: 'zh-CN' | 'en' = 'zh-CN') =>
    foldedChip({ hidden: sim.hiddenCount, waiting: sim.hiddenWaiting, error: sim.hiddenError, maybe: sim.hiddenMaybe }, engineStrings(locale));

  it('a folded error is "出错" in red, never "等你" in amber; a guess alone is pale amber', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 6 });
    const crew = Array.from({ length: 9 }, (_, i) => snap(`n${i}`, W));
    crew.push(snap('err', { status: 'error' }), snap('guess', { status: 'waiting', waiting: { reason: 'permission', certain: false } }));
    sim.setAgents(crew, NOW);
    run(sim, 3000);
    expect(sim.hiddenCount).toBe(2);
    expect([sim.hiddenWaiting, sim.hiddenError, sim.hiddenMaybe]).toEqual([0, 1, 1]);
    expect(chipOf(sim)).toEqual({ text: '+2 · 1 人出错 · 1 人可能在等你', heat: 'error' });
    expect(chipOf(sim, 'en')).toEqual({ text: '+2 · 1 failed · 1 may need you', heat: 'error' });
    // only the guess folded: pale amber
    sim.setAgents(crew.filter((a) => a.id !== 'err'), NOW + 3000);
    run(sim, 3000);
    expect(chipOf(sim)).toEqual({ text: '+1 · 1 人可能在等你', heat: 'maybeWaiting' });
  });

  it('a certain wait among them makes it amber; the parts follow the roster\'s order', () => {
    expect(foldedChip({ hidden: 4, waiting: 1, error: 1, maybe: 1 }, engineStrings('zh-CN'))).toEqual({ text: '+4 · 1 人等你 · 1 人出错 · 1 人可能在等你', heat: 'waiting' });
    expect(foldedChip({ hidden: 3, waiting: 0, error: 0, maybe: 0 }, engineStrings('zh-CN'))).toEqual({ text: '+3', heat: null });
  });
});

function run(sim: OfficeSim, ms: number): void {
  for (let t = 0; t < ms; t += STEP) sim.update(STEP);
}
