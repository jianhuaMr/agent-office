/**
 * (v0.3.0) The office engine draws the collaboration record as states (docs/COLLAB.md §3): the
 * wall screen's second line and the "和你在做" note on a colleague's desk. Run against a fake
 * canvas and a manual clock (./fakeDom.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { CollabMoment, CollabState } from '@shared/collab';
import type { AgentSnapshot, Delivery } from '@shared/types';
import { Engine } from '../../../../src/renderer/src/engine/engine';
import type { FrameInfo } from '../../../../src/renderer/src/engine/render/frame';
import { WALL_TIMING } from '../../../../src/renderer/src/engine/render/wallLine';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { fakeCanvas, installFakeDom, type FakeLoop } from './fakeDom';

let loop: FakeLoop;
let engine: Engine | null = null;

afterEach(() => {
  engine?.destroy();
  engine = null;
  loop?.restore();
});

const BASE = Date.UTC(2026, 0, 15, 2, 30);

function start(): { engine: Engine; wall: () => number; frame: () => FrameInfo } {
  loop = installFakeDom();
  const wall = (): number => BASE + loop.now;
  const e = new Engine({ canvas: fakeCanvas(loop.calls, 1200, 800), scene: 'office', locale: 'zh-CN', now: wall, seed: 7 });
  engine = e;
  return { engine: e, wall, frame: () => (e as unknown as { frame: FrameInfo }).frame };
}

const agent = (id: string, name: string, extra: Partial<AgentSnapshot> = {}): AgentSnapshot =>
  makeFakeAgent({ id, status: 'working', activity: 'thinking', ...extra }, BASE);

function record(moments: CollabMoment[], seq = 1): CollabState {
  return { seq, me: { presence: 'present' }, moments };
}

const withMe = (id: string, at: number, endAt?: number): CollabMoment => ({
  id: `collab-${id}-${at}`,
  kind: 'workingWith',
  agentId: id,
  startAt: at,
  ...(endAt !== undefined ? { endAt } : {}),
  certainty: 'certain',
  evidence: [{ signal: 'exchange', at }],
  live: true
});

/** the desk view of an agent's home desk */
function deskOf(e: Engine, f: FrameInfo, id: string): { withMe?: number } | undefined {
  const sim = (e as unknown as { sim: { seating: { homeOf(id: string): { id: string } | null } } }).sim;
  const home = sim.seating.homeOf(id);
  return home ? f.desks.get(home.id) : undefined;
}

describe('the wall screen and the desk note', () => {
  it('shows the latest verified delivery of the last hour, else nothing (no count, no "nothing yet")', () => {
    const { engine: e, frame } = start();
    e.setAgents([agent('a1', 'A1')]);
    expect(frame().info.line).toBeNull();
    expect(Object.keys(frame().info)).not.toContain('today');
    const d: Delivery = { at: BASE - 10 * 60_000, durationSec: 60, edits: 1, commands: 0, kind: 'slides', items: [{ name: '季度分析.pptx', path: '/work/demo/季度分析.pptx', kind: 'slides' }] };
    e.setAgents([agent('a1', 'A1', { status: 'done', activity: 'none', delivery: d, displayName: 'Kiki' })]);
    expect(frame().info.line?.text).toBe('刚完成：Kiki · 季度分析.pptx');
    // a reply without a file is no delivery for the wall
    const note: Delivery = { at: BASE - 60_000, durationSec: 5, edits: 0, commands: 0, kind: 'note' };
    e.setAgents([agent('a1', 'A1', { status: 'done', activity: 'none', delivery: note, displayName: 'Kiki' })]);
    expect(frame().info.line).toBeNull();
  });

  it('working with a colleague: "我 ↔ name" on the wall and a note on their desk, which fades after it ends', async () => {
    const { engine: e, frame, wall } = start();
    e.setAgents([agent('a1', 'A1', { displayName: '花花' }), agent('a2', 'A2', { displayName: '豆豆' })]);
    const t0 = wall();
    e.setCollab(record([withMe('a1', t0)]));
    expect(frame().info.line?.text).toBe('我 ↔ 花花');
    expect(deskOf(e, frame(), 'a1')?.withMe).toBe(1);
    expect(deskOf(e, frame(), 'a2')?.withMe ?? 0).toBe(0);
    // it ends: the line is empty again, the note fades out over a moment and is gone
    await loop.advance(1_000);
    const end = wall();
    e.setCollab(record([withMe('a1', t0, end)], 2));
    expect(frame().info.line).toBeNull();
    const fading = deskOf(e, frame(), 'a1')?.withMe ?? 0;
    expect(fading).toBeGreaterThan(0);
    expect(fading).toBeLessThanOrEqual(1);
    for (let i = 0; i < 30; i++) {
      await loop.advance(200);
      loop.frame();
    }
    expect(deskOf(e, frame(), 'a1')?.withMe ?? 0).toBe(0);
  });

  it('back from an absence: the away summary for about 20 s, then what is true now, without any input', async () => {
    const { engine: e, frame, wall } = start();
    e.setAgents([agent('a1', 'A1', { displayName: '花花' })]);
    const back = wall();
    const summary: CollabMoment = {
      id: 'collab-away',
      kind: 'awaySummary',
      agentId: null,
      startAt: back - 30 * 60_000,
      endAt: back,
      certainty: 'certain',
      evidence: [{ signal: 'me.returned', at: back }],
      live: true,
      away: { since: back - 30 * 60_000, finished: ['a1', 'a9'], waiting: ['a3'], maybe: [], errors: [], working: ['a1'] }
    };
    e.setCollab(record([summary, withMe('a1', back - 60_000)]));
    expect(frame().info.line?.text).toBe('你不在时：完成 2 · 等你 1');
    // the engine wakes itself when the summary runs out (no update needed)
    for (let t = 0; t < WALL_TIMING.awayMs + 3_000; t += 500) {
      await loop.advance(500);
      loop.frame();
    }
    expect(frame().info.line?.text).toBe('我 ↔ 花花');
  });
});
