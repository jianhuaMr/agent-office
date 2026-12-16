import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import type { AgentStatus } from '@shared/types';
import { DEMO_DEPARTMENTS } from '@shared/demoStaff';
import { DemoScenario } from '../../../src/main/core/model/demo';
import { DemoSource } from '../../../src/main/core/demoSource';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { FakeClock } from './helpers';

const START = Date.parse('2026-12-14T09:00:00.000Z');
const SEC = 1000;
const MIN = 60 * SEC;

function run(seed: number, stepMs: number, durationMs: number): NormalizedEvent[] {
  const sc = new DemoScenario({ seed, startAt: START, locale: 'en' });
  const out: NormalizedEvent[] = [];
  for (let t = START; t <= START + durationMs; t += stepMs) out.push(...sc.advance(t));
  out.push(...sc.advance(START + durationMs));
  return out;
}

describe('DemoScenario', () => {
  it('is deterministic for a seed, independent of the advance granularity', () => {
    const fine = run(7, 100, 10 * MIN);
    const coarse = run(7, 7 * SEC, 10 * MIN);
    const once = run(7, 10 * MIN, 10 * MIN);
    expect(fine.length).toBeGreaterThan(100);
    expect(coarse).toEqual(fine);
    expect(once).toEqual(fine);
    const other = run(8, 1000, 10 * MIN);
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(fine));
  });

  it('emits well-formed, time-ordered demo events', () => {
    const es = run(1, 1000, 15 * MIN);
    let last = -Infinity;
    for (const e of es) {
      expect(e.source).toBe('demo');
      expect(e.ref.sessionId.startsWith('demo-')).toBe(true);
      if (!e.historical) {
        expect(e.at).toBeGreaterThanOrEqual(last);
        last = e.at;
      }
    }
    const types = new Set(es.map((e) => e.type));
    for (const t of ['session.meta', 'user.prompt', 'assistant.thinking', 'assistant.text', 'tool.start', 'tool.end', 'todos', 'usage', 'turn.end', 'waiting', 'waiting.cleared', 'subagent.meta', 'session.end']) {
      expect(types, t).toContain(t);
    }
    const metas = es.filter((e) => e.type === 'session.meta');
    expect(metas.every((m) => m.type !== 'session.meta' || m.origin === undefined || m.origin === 'demo')).toBe(true);
    const projects = new Set(metas.flatMap((m) => (m.type === 'session.meta' && m.cwd ? [m.cwd] : [])));
    expect([...projects].sort()).toEqual(DEMO_DEPARTMENTS.map((d) => d.cwd).sort());
    const tools = new Set(es.flatMap((e) => (e.type === 'tool.start' ? [e.name] : [])));
    for (const t of ['Read', 'Grep', 'Edit', 'Bash', 'WebSearch', 'TodoWrite', 'Agent']) expect(tools, t).toContain(t);
  });

  it('keeps going forever (events still flowing after an hour)', () => {
    const sc = new DemoScenario({ seed: 3, startAt: START });
    sc.advance(START + 60 * MIN);
    expect(sc.advance(START + 65 * MIN).length).toBeGreaterThan(10);
  });

  it('speaks Chinese in zh-CN', () => {
    const sc = new DemoScenario({ seed: 1, startAt: START, locale: 'zh-CN' });
    const es = sc.advance(START + 5 * MIN);
    const prompts = es.flatMap((e) => (e.type === 'user.prompt' ? [e.text] : []));
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.every((p) => /[一-鿿]/.test(p))).toBe(true);
  });

  it('endAll ends every present agent', () => {
    const sc = new DemoScenario({ seed: 1, startAt: START });
    sc.advance(START + 2 * MIN);
    const present = sc.activeSessionIds();
    expect(present.length).toBeGreaterThanOrEqual(6);
    const ends = sc.endAll(START + 2 * MIN);
    expect(ends.map((e) => e.ref.sessionId).sort()).toEqual([...present].sort());
    expect(ends.every((e) => e.type === 'session.end')).toBe(true);
    expect(sc.activeSessionIds()).toEqual([]);
    expect(sc.advance(START + 60 * MIN)).toEqual([]);
  });

  it('drives the registry through every status within 5 simulated minutes (default thresholds)', () => {
    const clock = new FakeClock(START);
    const reg = new AgentRegistry({ now: clock.now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
    reg.finishInitialLoad(START);
    const sc = new DemoScenario({ seed: 0x0ff1ce, startAt: START, locale: 'en' });
    const seen = new Set<AgentStatus>();
    const feedKinds = new Set<string>();
    reg.onFeed((f) => feedKinds.add(f.kind));
    for (let t = START; t <= START + 5 * MIN; t += SEC) {
      clock.t = t;
      reg.ingestMany(sc.advance(t));
      reg.tick(t);
      for (const a of reg.list()) seen.add(a.status);
    }
    for (const s of ['working', 'waiting', 'done', 'idle', 'resting', 'error', 'offline'] as const) expect(seen, s).toContain(s);
    const agents = reg.list();
    expect(agents.every((a) => a.origin === 'demo')).toBe(true);
    expect(agents.some((a) => a.kind === 'subagent' && a.parentId)).toBe(true);
    expect(agents.filter((a) => a.kind === 'main').length).toBeGreaterThanOrEqual(7);
    expect(agents.every((a) => !a.capabilities.canMessage)).toBe(true);
    for (const k of ['arrived', 'prompt', 'finished', 'waiting', 'error', 'left', 'subagent', 'tool']) expect(feedKinds, k).toContain(k);
    const st = reg.stats();
    expect(st.today.toolCalls).toBeGreaterThan(10);
    expect(st.today.usage.output).toBeGreaterThan(0);
  });
});

describe('DemoScenario (WP8): every widget state on stage when the office opens', () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    it(`waiting, error, two deliveries and live thoughts at first sight (${locale})`, () => {
      const clock = new FakeClock(START);
      const reg = new AgentRegistry({ now: clock.now, locale, timers: { setTimeout: () => 0, clearTimeout: () => {} } });
      reg.finishInitialLoad(START);
      const sc = new DemoScenario({ seed: 0x0ff1ce, startAt: START, locale });
      // the office has been open for 10 s
      for (let t = START; t <= START + 10 * SEC; t += SEC) {
        clock.t = t;
        reg.ingestMany(sc.advance(t));
        reg.tick(t);
      }
      const main = reg.list().filter((a) => a.kind === 'main');
      const waiting = main.filter((a) => a.status === 'waiting' && a.waiting?.certain);
      const errors = main.filter((a) => a.status === 'error');
      const delivered = main.filter((a) => a.delivery && a.status !== 'working');
      const working = main.filter((a) => a.status === 'working');
      expect(waiting.map((a) => a.id)).toEqual(['demo-ops']);
      expect(errors.map((a) => a.id)).toEqual(['demo-flaky']);
      expect(delivered.map((a) => a.id).sort()).toEqual(['demo-sleepy', 'demo-writer']);
      expect(working.length).toBeGreaterThanOrEqual(2);
      for (const d of delivered) {
        expect(d.delivery?.summary, d.id).toBeTruthy();
        expect(d.delivery?.files?.length, d.id).toBeGreaterThan(0);
        expect(d.delivery?.durationSec, d.id).toBeGreaterThan(0);
      }
      const cjk = /[一-鿿]/;
      // the waiting agent explains itself; workers think out loud
      expect(waiting[0]?.liveText?.text).toBeTruthy();
      const thoughts = reg.list().flatMap((a) => (a.liveText ? [a.liveText] : []));
      expect(thoughts.some((t) => t.kind === 'thinking')).toBe(true);
      for (const t of thoughts) {
        expect(t.text.length).toBeGreaterThan(4);
        expect(t.text).not.toMatch(/^[.…\s]+$/);
        if (locale === 'zh-CN') expect(t.text).toMatch(cjk);
        else expect(t.text).not.toMatch(cjk);
      }
      // the historical part made no noise
      expect(reg.stats().today.deliveries).toBeGreaterThanOrEqual(2);
    });
  }

  it('deliveries keep appearing as the team works (5 simulated minutes)', () => {
    const clock = new FakeClock(START);
    const reg = new AgentRegistry({ now: clock.now, locale: 'zh-CN', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
    reg.finishInitialLoad(START);
    const sc = new DemoScenario({ seed: 0x0ff1ce, startAt: START, locale: 'zh-CN' });
    let maxDelivered = 0;
    for (let t = START; t <= START + 5 * MIN; t += SEC) {
      clock.t = t;
      reg.ingestMany(sc.advance(t));
      reg.tick(t);
      maxDelivered = Math.max(maxDelivered, reg.list().filter((a) => a.delivery).length);
    }
    expect(maxDelivered).toBeGreaterThanOrEqual(3);
    expect(reg.stats().today.deliveries).toBeGreaterThanOrEqual(6);
  });
});

describe('DemoScenario (WP12): the four showcase departments deliver realistic kinds', () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    it(`finance sheet, analytics chart/deck, docs, code and a plain note (${locale})`, () => {
      const clock = new FakeClock(START);
      const reg = new AgentRegistry({ now: clock.now, locale, timers: { setTimeout: () => 0, clearTimeout: () => {} } });
      reg.finishInitialLoad(START);
      const sc = new DemoScenario({ seed: 0x0ff1ce, startAt: START, locale });
      const kinds = new Map<string, Set<string>>();
      const cwds = new Map<string, string>();
      for (let t = START; t <= START + 12 * MIN; t += SEC) {
        clock.t = t;
        reg.ingestMany(sc.advance(t));
        reg.tick(t);
        for (const a of reg.list()) {
          if (a.kind !== 'main') continue;
          cwds.set(a.id.replace(/-\d$/, ''), a.project.cwd);
          const d = a.delivery;
          if (!d?.kind) continue;
          const id = a.id.replace(/-\d$/, '');
          (kinds.get(id) ?? kinds.set(id, new Set()).get(id)!).add(d.kind);
          for (const item of d.items ?? []) expect(item.path.startsWith('demo://'), item.path).toBe(true);
          if (locale === 'en') expect(JSON.stringify(d), a.id).not.toMatch(/[一-鿿]/);
        }
      }
      const has = (id: string, ...ks: string[]) => expect([...(kinds.get(id) ?? [])].some((k) => ks.includes(k)), `${id}: ${[...(kinds.get(id) ?? [])]}`).toBe(true);
      has('demo-ops', 'sheet');
      has('demo-flaky', 'image', 'slides');
      has('demo-sleepy', 'sheet');
      has('demo-writer', 'doc');
      has('demo-coder', 'code');
      has('demo-lead', 'code');
      has('demo-visitor', 'note');
      expect(cwds.get('demo-ops')).toBe('/work/finance-reports');
      expect(cwds.get('demo-flaky')).toBe('/work/sales-analytics');
      expect(cwds.get('demo-writer')).toBe('/work/handbook');
      expect(cwds.get('demo-coder')).toBe('/work/pixel-shop');
    });
  }
});

describe('DemoSource', () => {
  function setup(mode: 'off' | 'on' | 'auto', real = { v: false }) {
    const clock = new FakeClock(START);
    const batches: NormalizedEvent[][] = [];
    const src = new DemoSource({
      emit: (es) => batches.push(es),
      hasRealAgents: () => real.v,
      locale: () => 'en',
      now: clock.now,
      tickMs: 1_000_000,
      evaluateMs: 3000,
      seed: 5
    });
    src.start(mode);
    return { clock, batches, src, real, all: () => batches.flat() };
  }

  it("'off' emits nothing; 'on' runs even with real agents", () => {
    const off = setup('off');
    off.clock.advance(MIN);
    off.src.tick();
    expect(off.all()).toEqual([]);
    expect(off.src.running).toBe(false);
    off.src.stop();

    const on = setup('on', { v: true });
    on.clock.advance(MIN);
    on.src.tick();
    expect(on.src.running).toBe(true);
    expect(on.all().length).toBeGreaterThan(10);
    on.src.stop();
    expect(on.src.running).toBe(false);
    const last = on.batches.at(-1) ?? [];
    expect(last.length).toBeGreaterThan(0);
    expect(last.every((e) => e.type === 'session.end')).toBe(true);
  });

  it("'auto' runs while the office is empty and leaves when real agents show up", () => {
    const s = setup('auto');
    expect(s.src.running).toBe(true);
    s.clock.advance(30 * SEC);
    s.src.tick();
    s.real.v = true;
    s.clock.advance(1 * SEC);
    s.src.tick(); // not re-evaluated yet (evaluateMs)
    s.clock.advance(3 * SEC);
    s.src.tick();
    expect(s.src.running).toBe(false);
    expect((s.batches.at(-1) ?? []).every((e) => e.type === 'session.end')).toBe(true);
    const n = s.all().length;
    s.clock.advance(MIN);
    s.src.tick();
    expect(s.all().length).toBe(n);
    // office empty again -> demo returns
    s.real.v = false;
    s.clock.advance(3 * SEC);
    s.src.tick();
    expect(s.src.running).toBe(true);
    s.src.setMode('off');
    expect(s.src.running).toBe(false);
    s.src.stop();
  });
});
