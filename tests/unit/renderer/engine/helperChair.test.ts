/**
 * (v0.3.0) A helper (subagent) sits on the same office chair as everyone, never on a small stool;
 * what a person carries in a beat is drawn with them. Drawn against a recording context.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { smallSprites } from '../../../../src/renderer/src/engine/render/furniture';
import { SceneRenderer } from '../../../../src/renderer/src/engine/render/scene';
import { OfficeSim, type Actor } from '../../../../src/renderer/src/engine/sim/sim';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import { installFakeDom, type FakeLoop } from './fakeDom';

const NOW = 1_765_000_000_000;
const STEP = 1000 / 30;

function snap(id: string, patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id,
    sessionId: id,
    kind: 'main',
    origin: 'cli',
    displayName: id,
    avatarSeed: 1234,
    project: { key: '/work/demo-a', cwd: '/work/demo-a', name: 'demo-a' },
    status: 'working',
    activity: 'thinking',
    statusSince: NOW - 600_000,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: NOW - 700_000,
    lastActivityAt: NOW,
    ...patch
  };
}

let loop: FakeLoop | null = null;
afterEach(() => {
  loop?.restore();
  loop = null;
});

/** the images drawImage was given while drawing one actor */
function drawnFor(r: SceneRenderer, a: Actor): unknown[] {
  const seen: unknown[] = [];
  const g = new Proxy({} as Record<string, unknown>, {
    get(t, k) {
      if (k in t) return t[k as string];
      if (k === 'drawImage') return (img: unknown) => seen.push(img);
      return () => undefined;
    },
    set(t, k, v) {
      t[k as string] = v;
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;
  const draw = (r as unknown as { drawActor: (g: CanvasRenderingContext2D, a: Actor, f: unknown, t: number, sel: boolean, hov: boolean) => void }).drawActor.bind(r);
  draw(g, a, { t: 0, reduced: false, focus: false }, 0, false, false);
  return seen;
}

describe('helpers sit on an office chair', () => {
  it('a subagent seated beside its lead gets the office chair sprite, never the stool', () => {
    loop = installFakeDom();
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 2 });
    // seen long ago: placed directly
    sim.setAgents([snap('lead'), snap('h1', { kind: 'subagent', parentId: 'lead' })], NOW);
    for (let t = 0; t < 1000; t += STEP) sim.update(STEP);
    const h = sim.actors.get('h1')!;
    expect(h.presence).toBe('helper');
    expect(h.atSpot).toBe(true);
    expect(h.seat).toBe('stool');
    const r = new SceneRenderer(OFFICE_WORLD);
    const s = smallSprites();
    const seen = drawnFor(r, h);
    expect(seen).toContain(s.chairDown);
    expect(seen).not.toContain(s.stool);
  });

  it('what a person carries on the way is drawn with them', () => {
    loop = installFakeDom();
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 2 });
    sim.setAgents([snap('lead')], NOW);
    for (let t = 0; t < 500; t += STEP) sim.update(STEP);
    const a = sim.actors.get('lead')!;
    // on the way somewhere
    a.atSpot = false;
    a.phase = 'walking';
    a.pose = 'walk';
    const r = new SceneRenderer(OFFICE_WORLD);
    const before = drawnFor(r, a).length;
    for (const c of ['doc', 'notebook', 'docOk', 'docGrey', 'result'] as const) {
      a.carry = c;
      expect(drawnFor(r, a).length).toBe(before + 1);
    }
  });
});
