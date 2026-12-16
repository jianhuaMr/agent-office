import { describe, expect, it } from 'vitest';
import type { AgentActivity, AgentSnapshot, AgentStatus } from '@shared/types';
import { behaviourFor, IDLE_TO_LOUNGE_S } from '../../../../src/renderer/src/engine/sim/director';
import { OfficeSim, PLACE_DIRECTLY_AFTER_MS } from '../../../../src/renderer/src/engine/sim/sim';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import { WIDGET_WORLD } from '../../../../src/renderer/src/engine/world/widgetMap';

const ACTIVITIES: AgentActivity[] = ['thinking', 'writing', 'reading', 'searching', 'running', 'browsing', 'delegating', 'planning', 'asking', 'tooling', 'none'];
const STATUSES: AgentStatus[] = ['working', 'waiting', 'done', 'idle', 'resting', 'error', 'offline'];

describe('director: status × activity → behaviour (DESIGN §4.3)', () => {
  it('covers every combination with a valid behaviour', () => {
    for (const status of STATUSES) {
      for (const activity of ACTIVITIES) {
        const b = behaviourFor({ status, activity, statusAge: 5 });
        expect(['desk', 'lounge', 'sofa', 'exit']).toContain(b.zone);
        expect(typeof b.pose).toBe('string');
      }
    }
  });

  it('working: every activity stays at the desk (tool switches never walk)', () => {
    const expected: Record<string, [string, string | null, string]> = {
      thinking: ['think', 'bulb', 'dim'],
      writing: ['typeFast', 'pencil', 'code'],
      reading: ['read', 'book', 'doc'],
      searching: ['type', 'magnifier', 'search'],
      running: ['type', 'terminal', 'terminal'],
      browsing: ['read', 'globe', 'web'],
      delegating: ['phoneCall', 'phone', 'call'],
      planning: ['type', 'note', 'checklist'],
      tooling: ['type', 'gear', 'gear'],
      asking: ['raiseHand', null, 'question']
    };
    for (const [activity, [pose, tool, screen]] of Object.entries(expected)) {
      const b = behaviourFor({ status: 'working', activity: activity as AgentActivity });
      expect(b.zone, activity).toBe('desk');
      expect(b.pose, activity).toBe(pose);
      expect(b.toolIcon, activity).toBe(tool);
      expect(b.screen, activity).toBe(screen);
    }
    // (WP8) thinking never shows a "…" bubble: the live thought is shown as text instead
    expect(behaviourFor({ status: 'working', activity: 'thinking' }).headIcon).toBeNull();
  });

  it('maps the other statuses', () => {
    const w = behaviourFor({ status: 'waiting', activity: 'running', certain: true });
    expect([w.zone, w.pose, w.headIcon, w.lamp, w.hurry]).toEqual(['desk', 'raiseHand', 'exclaim', 'blink', true]);
    expect(behaviourFor({ status: 'waiting', activity: 'none', certain: false }).headIcon).toBe('question');
    // (WP10) a finished turn is idle time at the desk (the stretch belongs to the delivered ritual)
    const d = behaviourFor({ status: 'done', activity: 'none' });
    expect([d.zone, d.pose, d.headIcon]).toEqual(['desk', 'idle', null]);
    expect(behaviourFor({ status: 'idle', activity: 'none', statusAge: IDLE_TO_LOUNGE_S - 1 }).zone).toBe('desk');
    expect(behaviourFor({ status: 'idle', activity: 'none', statusAge: IDLE_TO_LOUNGE_S + 1 }).zone).toBe('lounge');
    expect(behaviourFor({ status: 'idle', activity: 'none', kind: 'subagent', statusAge: 999 }).zone).toBe('desk');
    const r = behaviourFor({ status: 'resting', activity: 'none' });
    expect([r.zone, r.pose, r.headIcon]).toEqual(['sofa', 'sleep', 'zz']);
    const e = behaviourFor({ status: 'error', activity: 'none' });
    expect([e.zone, e.headIcon, e.sweat]).toEqual(['desk', 'cross', true]);
    expect(behaviourFor({ status: 'offline', activity: 'none' }).zone).toBe('exit');
  });
});

const NOW = 1_765_000_000_000;

function snap(id: string, patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id,
    sessionId: id,
    kind: 'main',
    origin: 'cli',
    displayName: id,
    avatarSeed: id.length * 7919,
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

function run(sim: OfficeSim, ms: number): void {
  for (let t = 0; t < ms; t += 1000 / 30) sim.update(1000 / 30);
}

describe('simulation lifecycle', () => {
  it('places agents from the first setAgents directly at their desks', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([snap('a'), snap('b', { statusSince: NOW })], NOW);
    for (const a of sim.list) {
      expect(a.atSpot).toBe(true);
      expect(a.spot?.kind).toBe('desk');
    }
  });

  it('later arrivals walk in from the elevator; stale ones are placed directly', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([snap('a')], NOW);
    sim.setAgents([snap('a'), snap('fresh', { statusSince: NOW - 1000 }), snap('stale', { statusSince: NOW - PLACE_DIRECTLY_AFTER_MS - 5000 })], NOW);
    const fresh = sim.actors.get('fresh')!;
    const stale = sim.actors.get('stale')!;
    expect(fresh.atSpot).toBe(false);
    expect(Math.abs(fresh.x - OFFICE_WORLD.doorX)).toBeLessThan(1);
    expect(stale.atSpot).toBe(true);
    run(sim, 30_000);
    expect(fresh.atSpot).toBe(true);
    expect(fresh.spot?.kind).toBe('desk');
  });

  it('fast tool switches never make a seated agent walk', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([snap('a')], NOW);
    const a = sim.actors.get('a')!;
    const [x, y] = [a.x, a.y];
    const acts: AgentActivity[] = ['reading', 'writing', 'searching', 'running', 'browsing', 'planning', 'tooling', 'thinking'];
    let t = NOW;
    for (let i = 0; i < 40; i++) {
      t += 150;
      sim.setAgents([snap('a', { activity: acts[i % acts.length]!, statusSince: NOW - 60_000 })], t);
      run(sim, 150);
      expect(a.atSpot).toBe(true);
      expect([a.x, a.y]).toEqual([x, y]);
    }
  });

  it('offline agents walk to the elevator and despawn; interns report to the parent first', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 2 });
    sim.setAgents([snap('p'), snap('i', { kind: 'subagent', parentId: 'p' })], NOW);
    const intern = sim.actors.get('i')!;
    expect(intern.spot?.kind).toBe('stool');
    // a finished turn first: only an intern that got to the end has a report to hand over
    sim.setAgents([snap('p'), snap('i', { kind: 'subagent', parentId: 'p', status: 'done', activity: 'none', statusSince: NOW + 500 })], NOW + 500);
    sim.setAgents([snap('p')], NOW + 1000);
    let reported = false;
    for (let k = 0; k < 900 && sim.actors.has('i'); k++) {
      sim.update(1000 / 30);
      if (intern.phase === 'reporting') reported = true;
    }
    expect(reported).toBe(true);
    expect(sim.actors.has('i')).toBe(false);
    sim.setAgents([snap('p', { status: 'offline' })], NOW + 2000);
    run(sim, 60_000);
    expect(sim.actors.has('p')).toBe(false);
    expect(sim.events.some((e) => e.type === 'leave' && e.id === 'p')).toBe(true);
  });

  it('idle agents go to the lounge after a while and come back on a new prompt', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    sim.setAgents([snap('a', { status: 'idle', activity: 'none', statusSince: NOW - 5000 })], NOW);
    const a = sim.actors.get('a')!;
    const home = a.spot!;
    run(sim, 40_000);
    expect(a.atSpot).toBe(true);
    expect(a.spot?.kind).toBe('idle');
    sim.setAgents([snap('a', { status: 'working', activity: 'thinking', statusSince: NOW + 40_000 })], NOW + 40_000);
    run(sim, 30_000);
    expect(a.spot?.id).toBe(home.id);
    expect(a.atSpot).toBe(true);
  });

  it('widget: 6 desks + 3 lounge spots visible, the rest folded and counted; needs-me always at a desk', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 1 });
    const list = Array.from({ length: 12 }, (_, i) => snap(`w${i}`, { status: i === 11 ? 'waiting' : 'working', statusSince: NOW - 60_000 - i }));
    list.push(snap('off', { status: 'offline' }));
    sim.setAgents(list, NOW);
    const visible = sim.list.filter((a) => !a.hidden);
    expect(visible).toHaveLength(9);
    expect(visible.filter((a) => a.spot?.kind === 'desk')).toHaveLength(6);
    expect(sim.hiddenCount).toBe(3);
    expect(sim.hiddenNeedsMe).toBe(0);
    expect(sim.actors.get('w11')!.spot?.kind).toBe('desk');
    expect(sim.actors.has('off')).toBe(false);
  });
});
