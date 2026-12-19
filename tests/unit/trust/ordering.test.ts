/**
 * (v0.3.0) Out-of-order, duplicate and skewed signals end in the same state as in-order ones
 * (docs/STATE-TABLE.md §5).
 *
 * Each scenario is a list of steps at their true times; a step is what one moment of a real
 * session produces: a hook payload, a transcript line, or both. The in-order run delivers every
 * signal at its true time. Each shuffled run (seeded, so a failure is reproducible) delivers the
 * same signals the way the app receives them:
 *   - hook events arrive 0–1 s late, each carrying its arrival time, and overtake each other;
 *     some are delivered twice;
 *   - transcript lines are read 0.3–2.5 s late, in file order, and carry record times off by a
 *     fixed clock skew of up to ±0.9 s.
 * At every quiet checkpoint (no signal in flight) the two runs must agree on everything the
 * surfaces show: status, attention level, wait, counters, today's stats, the delivery, every
 * tool's outcome, the last prompt and the feed. All data is synthetic.
 */
import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import type { FeedItem } from '@shared/types';
import { attentionOf } from '@shared/attention';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { createParseContext, growthSignal, lineCounts, parseLine } from '../../../src/main/core/transcript/parser';
import { mapHookInput } from '../../../src/main/linkage/hooks/mapping';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const SID = 'sess-order';
/** shuffled runs per scenario (ORDER_RUNS=… for a longer local run) */
const RUNS = Number(process.env.ORDER_RUNS ?? 40);

// ---------------------------------------------------------------------------------------------
// scenario builder

interface Step {
  /** ms after T0 */
  at: number;
  hooks: Record<string, unknown>[];
  lines: Record<string, unknown>[];
}

interface Scenario {
  name: string;
  steps: Step[];
  /** ms after T0; no step may lie within 2.6 s before a checkpoint */
  checkpoints: number[];
}

function scenario(name: string, build: (b: Builder) => void): Scenario {
  const b = new Builder();
  build(b);
  return { name, steps: b.steps, checkpoints: b.checkpoints };
}

const DENIED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

class Builder {
  steps: Step[] = [];
  checkpoints: number[] = [];
  private msg = 0;

  step(at: number, hooks: Record<string, unknown>[], lines: Record<string, unknown>[]): this {
    this.steps.push({ at, hooks, lines });
    return this;
  }
  check(at: number): this {
    this.checkpoints.push(at);
    return this;
  }

  prompt(at: number, text: string): this {
    return this.step(at, [{ hook_event_name: 'UserPromptSubmit', prompt: text, source: 'user' }], [user(text)]);
  }
  text(at: number, text: string): this {
    return this.step(at, [], [assistant(`m${++this.msg}`, [{ type: 'text', text }])]);
  }
  tool(at: number, id: string, name: string, input: Record<string, unknown>): this {
    return this.step(at, [{ hook_event_name: 'PreToolUse', tool_name: name, tool_use_id: id, tool_input: input }], [assistant(`m${++this.msg}`, [{ type: 'tool_use', id, name, input }])]);
  }
  ok(at: number, id: string, name: string, output = 'ok'): this {
    return this.step(at, [{ hook_event_name: 'PostToolUse', tool_name: name, tool_use_id: id, tool_response: { stdout: output } }], [toolResult(id, output)]);
  }
  fail(at: number, id: string, name: string, output: string): this {
    return this.step(at, [{ hook_event_name: 'PostToolUseFailure', tool_name: name, tool_use_id: id, error: output }], [toolResult(id, output, true)]);
  }
  permission(at: number, tool: string): this {
    return this.step(at, [{ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: `Claude needs your permission to use ${tool}` }], []);
  }
  finish(at: number, text: string): this {
    return this.step(at, [{ hook_event_name: 'Stop' }], [assistant(`m${++this.msg}`, [{ type: 'text', text }], 'end_turn')]);
  }
}

function user(content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: 'user', ...extra, message: { role: 'user', content } };
}
function assistant(id: string, content: unknown[], stop: string | null = null): Record<string, unknown> {
  return { type: 'assistant', message: { id, role: 'assistant', model: 'claude-test', content, stop_reason: stop, usage: { input_tokens: 100, output_tokens: 20 } } };
}
function toolResult(id: string, content: string, isError = false): Record<string, unknown> {
  return user([{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }]);
}

const S = 1000;

const SCENARIOS: Scenario[] = [
  scenario('a plain turn: reply, a command, an edit, a summary', (b) =>
    b
      .prompt(0, 'Placeholder task one')
      .text(1500, 'Placeholder plan.')
      .tool(2500, 'b1', 'Bash', { command: 'make test' })
      .ok(4500, 'b1', 'Bash')
      .tool(5500, 'e1', 'Edit', { file_path: '/w/demo/src/a.ts', old_string: 'x', new_string: 'y' })
      .ok(6000, 'e1', 'Edit', 'updated')
      .check(9000)
      .finish(11_000, 'Placeholder summary: updated src/a.ts.')
      .check(16_000)
  ),
  scenario('a permission request the person approves', (b) =>
    b
      .prompt(0, 'Placeholder task two')
      .text(1000, 'Placeholder plan.')
      .tool(2000, 'b1', 'Bash', { command: 'rm -rf build' })
      .permission(2300, 'Bash')
      .check(6000)
      .ok(9000, 'b1', 'Bash')
      .text(10_000, 'Placeholder progress note.')
      .check(13_000)
      .finish(16_000, 'Placeholder summary.')
      .check(21_000)
  ),
  scenario('a permission request the person denies', (b) =>
    b
      .prompt(0, 'Placeholder task three')
      .tool(1500, 'b1', 'Bash', { command: 'rm -rf build' })
      .permission(1800, 'Bash')
      .check(6000)
      .fail(9000, 'b1', 'Bash', DENIED)
      .step(9050, [], [user([{ type: 'text', text: '[Request interrupted by user for tool use]' }])])
      .check(14_000)
  ),
  scenario('a tool that fails, then the turn goes on', (b) =>
    b
      .prompt(0, 'Placeholder task four')
      .tool(1000, 'b1', 'Bash', { command: 'make' })
      .fail(2500, 'b1', 'Bash', 'Exit code 2\nplaceholder failure')
      .text(3500, 'Placeholder: the build failed, fixing.')
      .tool(4500, 'e1', 'Edit', { file_path: '/w/demo/Makefile', old_string: 'a', new_string: 'b' })
      .ok(5000, 'e1', 'Edit', 'updated')
      .finish(10_000, 'Placeholder summary.')
      .check(15_000)
  ),
  scenario('the person interrupts a running command', (b) =>
    b
      .prompt(0, 'Placeholder task five')
      .text(1000, 'Placeholder plan.')
      .tool(2000, 'b1', 'Bash', { command: 'make slow' })
      .check(6000)
      .step(9000, [], [toolResult('b1', '[Request interrupted by user for tool use]', true), user([{ type: 'text', text: '[Request interrupted by user for tool use]' }])])
      .check(14_000)
  ),
  scenario('the person interrupts a running command (hooks report it first)', (b) =>
    b
      .prompt(0, 'Placeholder task five b')
      .tool(1000, 'b1', 'Bash', { command: 'make slow' })
      .check(5000)
      .step(
        9000,
        [{ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'b1', error: 'Placeholder: the command was stopped', is_interrupt: true }],
        [toolResult('b1', '[Request interrupted by user for tool use]', true), user([{ type: 'text', text: '[Request interrupted by user for tool use]' }])]
      )
      .check(14_000)
  ),
  scenario('a question to the person, answered', (b) =>
    b
      .prompt(0, 'Placeholder task six')
      .tool(1500, 'q1', 'AskUserQuestion', { questions: [{ question: 'Placeholder?', options: [{ label: 'A' }, { label: 'B' }] }] })
      .check(6000)
      .ok(12_000, 'q1', 'AskUserQuestion', 'A')
      .text(13_000, 'Placeholder: going with A.')
      .finish(18_000, 'Placeholder summary.')
      .check(23_000)
  ),
  scenario('the idle reminder a minute after the turn', (b) =>
    b
      .prompt(0, 'Placeholder task seven')
      .text(1000, 'Placeholder plan.')
      .finish(8000, 'Placeholder summary.')
      .check(13_000)
      .step(68_000, [{ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }], [])
      .check(73_000)
  ),
  scenario('the session ends while its last lines are still being read', (b) =>
    b
      .prompt(0, 'Placeholder task eight')
      .tool(1000, 'b1', 'Bash', { command: 'make' })
      .ok(3000, 'b1', 'Bash')
      .finish(9000, 'Placeholder summary.')
      .step(9200, [{ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' }], [{ type: 'last-prompt', lastPrompt: 'Placeholder' }])
      .check(14_000)
  ),
  scenario('a queued prompt starts the next turn right after the previous one ends', (b) =>
    b
      .prompt(0, 'Placeholder task nine')
      .tool(1000, 'b1', 'Bash', { command: 'make' })
      .ok(3000, 'b1', 'Bash')
      .finish(8000, 'Placeholder first summary.')
      .prompt(8300, 'Placeholder follow-up')
      .text(9500, 'Placeholder follow-up plan.')
      .tool(10_000, 'b2', 'Bash', { command: 'make check' })
      .check(14_000)
      .ok(16_000, 'b2', 'Bash')
      .finish(22_000, 'Placeholder second summary.')
      .check(27_000)
  ),
  scenario('wake-ups and system messages do not count as the person', (b) =>
    b
      .prompt(0, 'Placeholder task ten')
      .finish(7000, 'Placeholder summary.')
      .check(12_000)
      .step(
        30_000,
        [{ hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>placeholder</task-notification>', source: 'task-notification' }],
        [user('<task-notification>placeholder</task-notification>', { origin: { kind: 'task-notification' }, promptSource: 'system' })]
      )
      .text(31_500, 'Placeholder: the background job finished.')
      .finish(38_000, 'Placeholder follow-up summary.')
      .check(43_000)
      .step(60_000, [{ hook_event_name: 'UserPromptSubmit', prompt: '/placeholder-command', source: 'user' }], [user('<command-name>/placeholder-command</command-name>\n<command-message>placeholder-command</command-message>\n<command-args></command-args>')])
      .check(65_000)
  ),
  scenario('a permission request reported twice (request and notification)', (b) =>
    b
      .prompt(0, 'Placeholder task eleven')
      .tool(1000, 'w1', 'Write', { file_path: '/w/demo/out.txt', content: 'placeholder' })
      .step(1200, [{ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: { file_path: '/w/demo/out.txt' } }], [])
      .permission(1300, 'Write')
      .check(5000)
      .ok(8000, 'w1', 'Write', 'written')
      .finish(13_000, 'Placeholder summary: wrote out.txt.')
      .check(18_000)
  ),
  scenario('a permission request another hook allows (no dialog)', (b) =>
    b
      .prompt(0, 'Placeholder task eleven b')
      .tool(1000, 'w1', 'Write', { file_path: '/w/demo/out.txt', content: 'placeholder' })
      .step(1100, [{ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: { file_path: '/w/demo/out.txt' } }], [])
      .ok(1400, 'w1', 'Write', 'written')
      .check(5000)
      .tool(6000, 'w2', 'Write', { file_path: '/w/demo/out2.txt', content: 'placeholder' })
      .step(6100, [{ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: { file_path: '/w/demo/out2.txt' } }], [])
      .check(10_000)
      .ok(30_000, 'w2', 'Write', 'written')
      .finish(32_000, 'Placeholder summary: wrote two files.')
      .check(37_000)
  ),
  scenario('transcript only (no hooks): a short read-only turn', (b) => {
    // drop the hooks: the person did not enable precise mode
    b.prompt(0, 'Placeholder task twelve').text(1000, 'Placeholder plan.').tool(2000, 'r1', 'Read', { file_path: '/w/demo/a.txt' }).ok(2500, 'r1', 'Read', 'placeholder').finish(9000, 'Placeholder summary.').check(15_000);
    for (const s of b.steps) s.hooks = [];
  })
];

// ---------------------------------------------------------------------------------------------
// delivery

interface Delivery {
  at: number;
  /** order among deliveries at the same ms */
  seq: number;
  run: () => void;
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface View {
  status: string;
  level: string;
  waiting?: { reason: string; certain: boolean };
  counters: unknown;
  lastPrompt?: string;
  delivery?: { summary?: string; edits: number; commands: number; files?: string[] };
  tools: Record<string, string>;
  today: unknown;
  feed: Record<string, number>;
}

function play(sc: Scenario, seed: number | undefined): View[] {
  const random = seed === undefined ? () => 0 : rng(seed);
  let now = T0;
  const reg = new AgentRegistry({ now: () => now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  reg.finishInitialLoad(now);
  const feed: FeedItem[] = [];
  reg.onFeed((f) => feed.push(f));
  const ctx = createParseContext({ sessionId: SID });

  const skew = seed === undefined ? 0 : Math.round((random() * 2 - 1) * 900);
  const deliveries: Delivery[] = [];
  let seq = 0;
  let readAt = T0;
  let uuid = 0;
  for (const step of sc.steps) {
    const at = T0 + step.at;
    for (const payload of step.hooks) {
      const copies = seed !== undefined && random() < 0.15 ? 2 : 1;
      for (let c = 0; c < copies; c += 1) {
        const arrival = seed === undefined ? at : at + Math.round(random() * 1000);
        deliveries.push({ at: arrival, seq: seq++, run: () => reg.ingestMany(mapHookInput({ session_id: SID, cwd: '/w/demo', ...payload }, arrival) as NormalizedEvent[]) });
      }
    }
    for (const rec of step.lines) {
      // file order is kept: a line is never read before the one written ahead of it
      readAt = seed === undefined ? at : Math.max(readAt, at + 300 + Math.round(random() * 2200));
      const stamp = at + skew;
      const line = JSON.stringify({ parentUuid: null, isSidechain: false, cwd: '/w/demo', sessionId: SID, version: '2.1.0', uuid: `u-${++uuid}`, timestamp: new Date(stamp).toISOString(), ...rec });
      const deliverAt = readAt;
      deliveries.push({
        at: deliverAt,
        seq: seq++,
        run: () => {
          const before = lineCounts(ctx);
          const es = parseLine(line, ctx);
          if (es.length === 0) es.push({ type: 'heartbeat', signal: growthSignal(ctx, before), ref: { sessionId: SID }, at: deliverAt, source: 'transcript' });
          reg.ingestMany(es);
        }
      });
    }
  }
  deliveries.sort((a, b) => a.at - b.at || a.seq - b.seq);

  // the app's 1 s timer runs on the same grid in every run
  const advanceTo = (t: number): void => {
    while (now < t) {
      const next = Math.min(t, (Math.floor((now - T0) / 1000) + 1) * 1000 + T0);
      now = next;
      if ((now - T0) % 1000 === 0) reg.tick(now);
    }
  };

  const views: View[] = [];
  let i = 0;
  for (const cp of sc.checkpoints.map((c) => T0 + c)) {
    while (i < deliveries.length && deliveries[i]!.at <= cp) {
      advanceTo(deliveries[i]!.at);
      deliveries[i]!.run();
      i += 1;
    }
    advanceTo(cp);
    reg.tick(now);
    views.push(view(reg, feed));
  }
  return views;
}

function view(reg: AgentRegistry, feed: FeedItem[]): View {
  const a = reg.get(SID)!;
  const tools: Record<string, string> = {};
  for (const e of reg.timeline(SID)) {
    const t = e.tool;
    if (t) tools[t.id] = t.denied ? 'denied' : t.isError ? 'failed' : t.endedAt !== undefined ? 'ok' : 'open';
  }
  const counts: Record<string, number> = {};
  for (const f of feed) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
  const d = a.delivery;
  return {
    status: a.status,
    level: attentionOf(a),
    ...(a.waiting ? { waiting: { reason: a.waiting.reason, certain: a.waiting.certain !== false } } : {}),
    counters: a.counters,
    ...(a.lastPrompt !== undefined ? { lastPrompt: a.lastPrompt } : {}),
    ...(d ? { delivery: { summary: d.summary, edits: d.edits, commands: d.commands, files: d.files } } : {}),
    tools,
    today: reg.stats().today,
    feed: counts
  };
}

describe('signals in any order within the reorder window end in the in-order state', () => {
  it('scenarios keep every checkpoint quiet (no signal in flight)', () => {
    for (const sc of SCENARIOS) {
      for (const cp of sc.checkpoints) {
        for (const s of sc.steps) expect(s.at <= cp - 2600 || s.at > cp, `${sc.name}: step at ${s.at} too close to checkpoint ${cp}`).toBe(true);
      }
    }
  });

  describe.each(SCENARIOS.map((s) => [s.name, s] as const))('%s', (_name, sc) => {
    const inOrder = play(sc, undefined);

    it(`${RUNS} shuffled runs agree with it at every checkpoint`, () => {
      for (let seed = 1; seed <= RUNS; seed += 1) {
        const got = play(sc, seed * 7919);
        got.forEach((v, k) => expect(v, `seed ${seed * 7919}, checkpoint ${sc.checkpoints[k]} ms`).toEqual(inOrder[k]));
      }
    });
  });

  it('the in-order outcomes of the scenarios are the documented ones', () => {
    const by = (name: string): View[] => play(SCENARIOS.find((s) => s.name.startsWith(name))!, undefined);
    const plain = by('a plain turn');
    expect(plain[0]).toMatchObject({ status: 'working', level: 'working' });
    expect(plain[1]).toMatchObject({ status: 'done', level: 'delivered', tools: { b1: 'ok', e1: 'ok' }, delivery: { edits: 1, commands: 1 } });
    expect(plain[1]!.counters).toMatchObject({ turns: 1, errors: 0 });

    const approved = by('a permission request the person approves');
    expect(approved[0]).toMatchObject({ status: 'waiting', level: 'waiting', waiting: { reason: 'permission', certain: true } });
    expect(approved[1]).toMatchObject({ status: 'working', tools: { b1: 'ok' } });
    expect(approved[1]!.waiting).toBeUndefined();
    expect(approved[2]).toMatchObject({ status: 'done', level: 'delivered' });

    const denied = by('a permission request the person denies');
    expect(denied[0]).toMatchObject({ status: 'waiting', level: 'waiting' });
    expect(denied[1]).toMatchObject({ status: 'idle', level: 'calm', tools: { b1: 'denied' } });
    expect(denied[1]!.counters).toMatchObject({ errors: 0 });
    expect(denied[1]!.feed.error).toBeUndefined();

    const failed = by('a tool that fails');
    expect(failed[0]).toMatchObject({ status: 'done', tools: { b1: 'failed', e1: 'ok' } });
    expect(failed[0]!.counters).toMatchObject({ errors: 1 });

    const interrupted = by('the person interrupts');
    expect(interrupted[1]).toMatchObject({ status: 'idle', level: 'calm' });
    expect(interrupted[1]!.counters).toMatchObject({ errors: 0 });

    const interruptedHooks = by('the person interrupts a running command (hooks');
    expect(interruptedHooks[1]).toMatchObject({ status: 'idle', level: 'calm', tools: { b1: 'failed' } });
    expect(interruptedHooks[1]!.counters).toMatchObject({ errors: 0 });
    expect(interruptedHooks[1]!.feed.error).toBeUndefined();

    const asked = by('a question to the person');
    expect(asked[0]).toMatchObject({ status: 'waiting', level: 'waiting', waiting: { reason: 'question' } });
    expect(asked[1]).toMatchObject({ status: 'done', level: 'delivered' });

    const idle = by('the idle reminder');
    expect(idle[0]).toMatchObject({ status: 'done', level: 'delivered' });
    expect(idle[1]).toMatchObject({ status: 'idle', level: 'delivered' });
    expect(idle[1]!.waiting).toBeUndefined();

    const ended = by('the session ends');
    expect(ended[0]).toMatchObject({ status: 'offline', level: 'offline', tools: { b1: 'ok' } });
    expect(ended[0]!.today).toMatchObject({ deliveries: 1 });

    const queued = by('a queued prompt');
    expect(queued[0]).toMatchObject({ status: 'working', lastPrompt: 'Placeholder follow-up' });
    expect(queued[0]!.counters).toMatchObject({ turns: 2 });
    expect(queued[1]).toMatchObject({ status: 'done', level: 'delivered', tools: { b1: 'ok', b2: 'ok' } });
    expect(queued[1]!.today).toMatchObject({ deliveries: 2 });

    const wake = by('wake-ups');
    expect(wake.map((v) => v.lastPrompt)).toEqual(['Placeholder task ten', 'Placeholder task ten', 'Placeholder task ten']);
    expect(wake.map((v) => (v.counters as { turns: number }).turns)).toEqual([1, 1, 1]);
    expect(wake[2]!.feed.prompt ?? 0).toBe(wake[0]!.feed.prompt ?? 0);

    const twice = by('a permission request reported twice');
    expect(twice[0]).toMatchObject({ status: 'waiting', level: 'waiting' });
    expect(twice[0]!.feed.waiting).toBe(1);
    expect(twice[1]).toMatchObject({ status: 'done', tools: { w1: 'ok' } });

    // PermissionRequest alone is a guess: cleared by the allowed call's end, never announced;
    // one still standing is a "?" wait announced once, as a guess
    const allowed = by('a permission request another hook allows');
    expect(allowed[0]).toMatchObject({ status: 'working', level: 'working', tools: { w1: 'ok' } });
    expect(allowed[0]!.waiting).toBeUndefined();
    expect(allowed[0]!.feed.waiting).toBeUndefined();
    expect(allowed[1]).toMatchObject({ status: 'waiting', level: 'maybeWaiting', waiting: { reason: 'permission', certain: false } });
    expect(allowed[1]!.feed.waiting).toBe(1);
    expect(allowed[2]).toMatchObject({ status: 'done', level: 'delivered', tools: { w1: 'ok', w2: 'ok' } });
  });
});
