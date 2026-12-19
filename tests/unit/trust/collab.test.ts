/**
 * (v0.3.0) The collaboration record (docs/COLLAB.md): every moment kind, the cases that must NOT
 * produce one (a guess, an unknown or automated source, an auto-approved call, an approval while
 * away, a replay), the reorder property (signals shuffled within the reorder window give the
 * same moments), and the guard that no surface derives collaboration by itself.
 *
 * Sessions are fed the way the app feeds them: transcript lines through the parser, hook
 * payloads through the hook mapping. All data is synthetic.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AgentRef, NormalizedEvent } from '@shared/events';
import type { AgentSnapshot, AgentsUpdate } from '@shared/types';
import { deliveryKindOf, type DeliveryItem } from '@shared/delivery';
import { COLLAB_KINDS, COLLAB_TIMING, collabView, isPlayable, type CollabKind, type CollabMoment } from '@shared/collab';
import { AgentRegistry, REGISTRY_TIMING } from '../../../src/main/core/model/registry';
import type { DeliveryVerifier } from '../../../src/main/core/model/identity';
import { createParseContext, growthSignal, lineCounts, parseLine, type ParseContext } from '../../../src/main/core/transcript/parser';
import { mapHookInput } from '../../../src/main/linkage/hooks/mapping';
import { FakeClock } from '../core/helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const S = 1000;
const MIN = 60 * S;
const SID = 'sess-collab';
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const WIDGET_MODEL: string = '../../../src/renderer/src/ui/widget/model';

const DENIED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
const STOPPED = '[Request interrupted by user for tool use]';

// ---------------------------------------------------------------------------------------------
// harness

interface HarnessOpts {
  /** replay: every event is history, and the replay ends with `finish()` */
  historical?: boolean;
  /** file names the delivery verifier finds on disk */
  onDisk?: string[];
}

function harness(opts: HarnessOpts = {}) {
  const clock = new FakeClock(T0);
  const verifyDelivery: DeliveryVerifier | undefined = opts.onDisk
    ? async (req) =>
        req.candidates
          .filter((c) => opts.onDisk!.some((n) => c.path.endsWith(`/${n}`)))
          .map((c): DeliveryItem => ({ path: c.path, name: c.path.split('/').pop()!, kind: deliveryKindOf(c.path) }))
    : undefined;
  const reg = new AgentRegistry({ now: clock.now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} }, ...(verifyDelivery ? { verifyDelivery } : {}) });
  if (!opts.historical) reg.finishInitialLoad(T0);
  const updates: AgentsUpdate[] = [];
  reg.onUpdate((u) => updates.push(u));
  const ctxs = new Map<string, ParseContext>();
  let uuid = 0;
  const ingest = (es: NormalizedEvent[]): void => reg.ingestMany(opts.historical ? es.map((e) => ({ ...e, historical: true })) : es);
  const tx = (rec: Record<string, unknown>, ref: AgentRef = { sessionId: SID }, stampOffset = 0): void => {
    const key = `${ref.sessionId}/${ref.subagentId ?? ''}`;
    let ctx = ctxs.get(key);
    if (!ctx) ctxs.set(key, (ctx = createParseContext(ref)));
    const line = JSON.stringify({
      parentUuid: null,
      isSidechain: !!ref.subagentId,
      ...(ref.subagentId ? { agentId: ref.subagentId } : {}),
      cwd: '/w/demo',
      sessionId: ref.sessionId,
      version: '2.1.0',
      uuid: `u-${++uuid}`,
      timestamp: new Date(clock.t + stampOffset).toISOString(),
      ...rec
    });
    const before = lineCounts(ctx);
    const es = parseLine(line, ctx);
    if (es.length === 0) es.push({ type: 'heartbeat', signal: growthSignal(ctx, before), ref, at: clock.t, source: 'transcript' });
    ingest(es);
  };
  const hook = (payload: Record<string, unknown>): void => ingest(mapHookInput({ session_id: SID, cwd: '/w/demo', ...payload }, clock.t) as NormalizedEvent[]);
  const tick = (ms: number): void => {
    for (let left = ms; left > 0; left -= Math.min(left, S)) {
      clock.advance(Math.min(left, S));
      reg.tick(clock.t);
    }
  };
  const user = (content: unknown, extra: Record<string, unknown> = {}, ref?: AgentRef): void => tx({ type: 'user', ...extra, message: { role: 'user', content } }, ref);
  const assistant = (id: string, content: unknown[], stop: string | null = null): void =>
    tx({ type: 'assistant', message: { id, role: 'assistant', model: 'claude-test', content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } });
  let msg = 0;
  const h = {
    clock,
    reg,
    updates,
    tx,
    hook,
    tick,
    user,
    prompt: (text = 'Placeholder task'): void => user(text),
    text: (text: string, stop: string | null = null): void => assistant(`m${++msg}`, [{ type: 'text', text }], stop),
    toolUse: (id: string, name: string, input: Record<string, unknown>): void => assistant(`m${++msg}`, [{ type: 'tool_use', id, name, input }]),
    toolResult: (id: string, content: string, isError = false): void => user([{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }]),
    permission: (tool = 'Bash'): void => hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: `Claude needs your permission to use ${tool}` }),
    finish: (): void => {
      if (opts.historical) reg.finishInitialLoad(clock.t);
    },
    moments: (id: string | null = SID): CollabMoment[] => reg.collabState().moments.filter((m) => m.agentId === id)
  };
  return h;
}

type H = ReturnType<typeof harness>;

/** what a case expects of one moment (in time order) */
interface Want {
  kind: CollabKind;
  certainty?: 'certain' | 'likely';
  reason?: 'permission' | 'question';
  open?: boolean;
  files?: number;
}

function shape(m: CollabMoment): Want {
  return {
    kind: m.kind,
    certainty: m.certainty,
    ...(m.reason ? { reason: m.reason } : {}),
    open: m.endAt === undefined,
    ...(m.files !== undefined ? { files: m.files } : {})
  };
}

function matches(got: CollabMoment[], want: Want[]): void {
  expect(got.map((m) => m.kind)).toEqual(want.map((w) => w.kind));
  got.forEach((m, i) => expect(shape(m)).toMatchObject(want[i]!));
}

// common openings
const asking = (h: H, tool = 'Bash', input: Record<string, unknown> = { command: 'make deploy' }): void => {
  h.prompt();
  h.tick(S);
  h.toolUse('t1', tool, input);
  h.hook({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: 't1', tool_input: input });
  h.tick(S);
  h.permission(tool);
};

// ---------------------------------------------------------------------------------------------
// every kind, and every case that must not produce one

interface Case {
  name: string;
  run: (h: H) => void | Promise<void>;
  want: Want[];
  opts?: HarnessOpts;
}

const CASES: Case[] = [
  // handover
  { name: 'handover: a typed prompt (transcript)', run: (h) => h.prompt(), want: [{ kind: 'handover', certainty: 'certain', open: false }] },
  {
    name: 'handover: a typed prompt (hook)',
    run: (h) => h.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder task', source: 'user' }),
    want: [{ kind: 'handover' }]
  },
  { name: 'handover: one prompt reported by both channels is one handover', run: (h) => {
      h.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder task', source: 'user' });
      h.tick(S);
      h.prompt('Placeholder task');
    }, want: [{ kind: 'handover' }] },
  { name: 'no handover: a scheduled wake-up (hook)', run: (h) => h.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder wake-up', source: 'loop_wakeup' }), want: [] },
  { name: 'no handover: a background task notice', run: (h) => h.user('<task-notification>placeholder</task-notification>', { origin: { kind: 'task-notification' }, promptSource: 'system' }), want: [] },
  { name: 'no handover: a system message', run: (h) => h.user([{ type: 'text', text: 'Placeholder injected text' }], { isMeta: true }), want: [] },
  { name: 'no handover: a slash command', run: (h) => h.user('<command-name>/placeholder</command-name>\n<command-message>placeholder</command-message>\n<command-args></command-args>'), want: [] },
  { name: 'no handover: a prompt of unknown origin', run: (h) => h.user('Placeholder from somewhere', { origin: { kind: 'brand-new-origin' } }), want: [] },
  { name: 'no handover: a prompt of an unknown hook source', run: (h) => h.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder', source: 'brand_new_source' }), want: [] },
  {
    name: 'no handover: a helper (subagent) receiving its task',
    run: (h) => {
      h.prompt();
      h.toolUse('task1', 'Task', { description: 'Placeholder', prompt: 'Placeholder subtask' });
      h.user('Placeholder subtask', {}, { sessionId: SID, subagentId: 'sub1' });
      expect(h.moments(`${SID}/sub1`)).toEqual([]);
    },
    want: [{ kind: 'handover' }]
  },

  // asksMe
  { name: 'asksMe: a permission dialog is up', run: (h) => asking(h), want: [{ kind: 'handover' }, { kind: 'asksMe', certainty: 'certain', reason: 'permission', open: true }] },
  {
    name: 'asksMe: a question',
    run: (h) => {
      h.prompt();
      h.toolUse('q1', 'AskUserQuestion', { questions: [{ question: 'Placeholder?', options: [{ label: 'A' }, { label: 'B' }] }] });
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', reason: 'question', open: true }]
  },
  {
    name: 'no asksMe: a guessed wait (PermissionRequest only)',
    run: (h) => {
      h.prompt();
      h.toolUse('t1', 'Bash', { command: 'make deploy' });
      h.hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'make deploy' } });
      h.tick(5 * S);
      expect(h.reg.get(SID)?.waiting?.certain).toBe(false);
    },
    want: [{ kind: 'handover' }]
  },
  {
    name: 'no asksMe: a guessed wait (silence after a tool, no hooks)',
    run: (h) => {
      h.prompt();
      h.toolUse('t1', 'Bash', { command: 'make deploy' });
      h.tick(REGISTRY_TIMING.permissionWaitMs + 2 * S);
      expect(h.reg.get(SID)?.waiting?.certain).toBe(false);
    },
    want: [{ kind: 'handover' }]
  },
  {
    name: 'no asksMe: waiting for input mid-turn is not a request',
    run: (h) => {
      h.prompt();
      h.hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    },
    want: [{ kind: 'handover' }]
  },

  // approved
  {
    name: 'approved: allowed and ran (presence unknown counts as present)',
    run: (h) => {
      asking(h);
      h.tick(3 * S);
      h.hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_response: { stdout: 'ok' } });
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }, { kind: 'approved', certainty: 'certain', reason: 'permission' }]
  },
  {
    name: 'approved: allowed while present, the call ran and failed',
    run: (h) => {
      h.reg.setMePresent(true, h.clock.t);
      asking(h);
      h.tick(3 * S);
      h.toolResult('t1', 'Exit code 1\nplaceholder failure', true);
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }, { kind: 'approved' }]
  },
  {
    name: 'approved: a question answered',
    run: (h) => {
      h.prompt();
      h.toolUse('q1', 'AskUserQuestion', { questions: [{ question: 'Placeholder?' }] });
      h.tick(4 * S);
      h.toolResult('q1', 'Placeholder answer');
    },
    // answering is talking back: with the handover, a back-and-forth (it starts at the handover)
    want: [{ kind: 'handover' }, { kind: 'asksMe', reason: 'question', open: false }, { kind: 'workingWith', open: true }, { kind: 'approved', reason: 'question' }]
  },
  {
    name: 'no approved: allowed while away the whole time',
    run: (h) => {
      h.prompt();
      h.tick(S);
      h.reg.setMePresent(false, h.clock.t);
      h.toolUse('t1', 'Bash', { command: 'make deploy' });
      h.permission();
      h.tick(3 * S);
      h.toolResult('t1', 'ok');
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }]
  },
  {
    name: 'no approved: auto-approved (no dialog)',
    run: (h) => {
      h.prompt();
      h.hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'make test' } });
      h.tick(2 * S);
      h.hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_response: { stdout: 'ok' } });
    },
    want: [{ kind: 'handover' }]
  },
  {
    name: 'no approved: a guessed wait that ended (a rule may have allowed it)',
    run: (h) => {
      h.prompt();
      h.hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'make deploy' } });
      h.hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'make deploy' } });
      h.tick(3 * S);
      h.hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_response: { stdout: 'ok' } });
    },
    want: [{ kind: 'handover' }]
  },

  // longRun
  {
    name: 'longRun: allowed but still running after a while → maybe running, then ✓',
    run: (h) => {
      asking(h);
      h.tick(COLLAB_TIMING.longRunMs + 2 * S);
      expect(h.moments().map((m) => m.kind)).toEqual(['handover', 'asksMe', 'longRun']);
      expect(collabView(h.reg.collabState(), h.clock.t).asking[SID]?.kind).toBe('longRun');
      // the state says the same (docs/STATE-TABLE.md row wait.long): maybe running, not waiting
      expect(h.reg.get(SID)).toMatchObject({ status: 'working', unconfirmedSince: h.moments().at(-1)!.startAt });
      h.tick(30 * S);
      h.toolResult('t1', 'ok');
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }, { kind: 'longRun', certainty: 'likely', open: false }, { kind: 'approved' }]
  },
  {
    name: 'no longRun: the person is away (they cannot have allowed it)',
    run: (h) => {
      h.reg.setMePresent(false, h.clock.t);
      asking(h);
      h.tick(COLLAB_TIMING.longRunMs * 2);
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: true }]
  },
  {
    name: 'no longRun: an edit does not run for minutes (still asking)',
    run: (h) => {
      asking(h, 'Edit', { file_path: '/w/demo/a.ts', old_string: 'x', new_string: 'y' });
      h.tick(COLLAB_TIMING.longRunMs * 2);
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: true }]
  },

  // notApproved
  {
    name: 'notApproved: refused (or blocked; which one is not claimed)',
    run: (h) => {
      asking(h);
      h.tick(3 * S);
      h.toolResult('t1', DENIED, true);
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }, { kind: 'notApproved', certainty: 'certain' }]
  },
  {
    name: 'notApproved: refused, reported by the hook',
    run: (h) => {
      asking(h);
      h.tick(3 * S);
      h.hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't1', error: DENIED });
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }, { kind: 'notApproved' }]
  },

  // requestGone
  {
    name: 'requestGone: stopped (Esc) while asking',
    run: (h) => {
      asking(h);
      h.tick(3 * S);
      h.toolResult('t1', STOPPED, true);
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }, { kind: 'requestGone' }]
  },
  {
    name: 'requestGone: the session ended while asking',
    run: (h) => {
      asking(h);
      h.tick(3 * S);
      h.hook({ hook_event_name: 'SessionEnd', reason: 'other' });
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }, { kind: 'requestGone' }]
  },
  {
    name: 'requestGone: the turn ended with an error while asking',
    run: (h) => {
      asking(h);
      h.tick(3 * S);
      h.hook({ hook_event_name: 'StopFailure', error: 'Placeholder API error' });
    },
    want: [{ kind: 'handover' }, { kind: 'asksMe', open: false }, { kind: 'requestGone' }]
  },
  {
    name: 'requestGone: a new prompt while asking (then a new handover)',
    run: (h) => {
      asking(h);
      h.tick(5 * S);
      h.prompt('Placeholder other task');
    },
    // (the back-and-forth starts at the first handover)
    want: [{ kind: 'handover' }, { kind: 'workingWith', open: true }, { kind: 'asksMe', open: false }, { kind: 'requestGone' }, { kind: 'handover' }]
  },

  // delivery
  {
    name: 'delivery: a turn ended with a file verified on disk',
    opts: { onDisk: ['report.md'] },
    run: async (h) => {
      h.prompt();
      h.toolUse('w1', 'Write', { file_path: '/w/demo/report.md', content: 'placeholder' });
      h.toolResult('w1', 'File created successfully at: /w/demo/report.md');
      h.tick(2 * S);
      h.text('Placeholder summary: wrote report.md.', 'end_turn');
      h.hook({ hook_event_name: 'Stop' });
      await h.reg.whenSettled();
    },
    want: [{ kind: 'handover' }, { kind: 'delivery', certainty: 'certain', files: 1 }]
  },
  {
    name: 'no delivery: nothing verifiable (the file is not on disk)',
    opts: { onDisk: [] },
    run: async (h) => {
      h.prompt();
      h.toolUse('w1', 'Write', { file_path: '/w/demo/report.md', content: 'placeholder' });
      h.toolResult('w1', 'File created successfully at: /w/demo/report.md');
      h.tick(2 * S);
      h.text('Placeholder summary.', 'end_turn');
      h.hook({ hook_event_name: 'Stop' });
      await h.reg.whenSettled();
    },
    want: [{ kind: 'handover' }]
  },
  {
    name: 'no delivery: a reply in words only',
    run: (h) => {
      h.prompt();
      h.tick(2 * S);
      h.text('Placeholder answer in words.', 'end_turn');
      h.hook({ hook_event_name: 'Stop' });
    },
    want: [{ kind: 'handover' }]
  },

  // workingWith
  {
    name: 'workingWith: back and forth, then it fades',
    run: (h) => {
      h.prompt('Placeholder task one');
      h.tick(10 * S);
      h.text('Placeholder reply.', 'end_turn');
      h.hook({ hook_event_name: 'Stop' });
      h.tick(2 * MIN);
      h.prompt('Placeholder task two');
      expect(collabView(h.reg.collabState(), h.clock.t).workingWith).toEqual([SID]);
      h.tick(COLLAB_TIMING.workingWithFadeMs + 2 * S);
      expect(collabView(h.reg.collabState(), h.clock.t).workingWith).toEqual([]);
    },
    want: [{ kind: 'handover' }, { kind: 'workingWith', open: false }, { kind: 'handover' }]
  },
  {
    name: 'no workingWith: one handover only',
    run: (h) => {
      h.prompt();
      h.tick(COLLAB_TIMING.workingWithFadeMs);
    },
    want: [{ kind: 'handover' }]
  },
  {
    name: 'no workingWith: two handovers too far apart',
    run: (h) => {
      h.prompt('Placeholder task one');
      h.tick(COLLAB_TIMING.workingWithFadeMs + MIN);
      h.prompt('Placeholder task two');
    },
    want: [{ kind: 'handover' }, { kind: 'handover' }]
  }
];

describe('collaboration record: every moment kind', () => {
  it('the cases cover every kind but the away summary (tested below)', () => {
    const covered = new Set(CASES.flatMap((c) => c.want.map((w) => w.kind)));
    expect([...covered].sort()).toEqual(COLLAB_KINDS.filter((k) => k !== 'awaySummary').sort());
  });

  it.each(CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const h = harness(c.opts);
    await c.run(h);
    matches(h.moments(), c.want);
    // made while it happened: every moment is live
    for (const m of h.moments()) expect(m.live, m.kind).toBe(true);
  });
});

describe('collaboration record: replay and gaps are never acted out', () => {
  it.each(CASES.filter((c) => !c.name.startsWith('no ')).map((c) => [c.name, c] as const))('replayed: %s → the same moments, none live', async (_name, c) => {
    const live = harness(c.opts);
    await c.run(live);
    const h = harness({ ...c.opts, historical: true });
    await c.run(h);
    h.finish();
    await h.reg.whenSettled();
    // a replay rebuilds the record (the "today" list), but nothing in it may be animated
    for (const m of h.moments()) {
      expect(m.live, m.kind).toBe(false);
      expect(isPlayable(m, h.clock.t), m.kind).toBe(false);
    }
    expect(collabView(h.reg.collabState(), h.clock.t).playable).toEqual([]);
    // the record itself is what the live run made (hooks never come from history, so compare kinds made by both)
    const kinds = h.moments().map((m) => m.kind);
    for (const k of kinds) expect(live.moments().map((m) => m.kind)).toContain(k);
  });

  it('a live signal that arrives long after the fact (a gap) is not live', () => {
    const h = harness();
    h.tick(5 * MIN);
    // a transcript line written minutes ago, read only now (e.g. a file found late)
    h.tx({ type: 'user', message: { role: 'user', content: 'Placeholder task' } }, { sessionId: SID }, -3 * MIN);
    const [m] = h.moments();
    expect(m?.kind).toBe('handover');
    expect(m?.live).toBe(false);
  });

  it('a live moment is playable only while recent', () => {
    const h = harness();
    h.prompt();
    const [m] = h.moments();
    expect(isPlayable(m!, h.clock.t)).toBe(true);
    expect(isPlayable(m!, h.clock.t + COLLAB_TIMING.playableMs + 1)).toBe(false);
  });
});

describe('collaboration record: the person ("me")', () => {
  it('presence is unknown until the shell says, and unknown is drawn as present', () => {
    const h = harness();
    expect(collabView(h.reg.collabState(), T0).me).toEqual({ presence: 'unknown', seated: true });
    h.reg.setMePresent(false, T0 + S);
    expect(collabView(h.reg.collabState(), T0).me).toEqual({ presence: 'away', seated: false });
    h.reg.setMePresent(undefined, T0 + 2 * S);
    expect(collabView(h.reg.collabState(), T0).me).toEqual({ presence: 'unknown', seated: true });
  });

  it('never infers that the colleagues are idle from the person being away', () => {
    const h = harness();
    h.prompt();
    h.toolUse('t1', 'Grep', { pattern: 'x' });
    const before = h.reg.get(SID);
    h.reg.setMePresent(false, h.clock.t);
    expect(h.reg.get(SID)).toEqual(before);
  });

  it('awaySummary: back after an absence, the same lists as the widget away digest', async () => {
    const h = harness();
    h.reg.setMePresent(true, T0);
    h.tick(S);
    h.reg.setMePresent(false, h.clock.t);
    const since = h.clock.t;
    h.prompt();
    h.tick(3 * S);
    h.text('Placeholder summary.', 'end_turn');
    h.hook({ hook_event_name: 'Stop' });
    // another session asks meanwhile
    h.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-other', prompt: 'Placeholder other task', source: 'user' });
    h.hook({ hook_event_name: 'PreToolUse', session_id: 'sess-other', tool_name: 'Bash', tool_use_id: 'o1', tool_input: { command: 'make deploy' } });
    h.hook({ hook_event_name: 'Notification', session_id: 'sess-other', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    h.tick(COLLAB_TIMING.awayMinMs);
    const agents = h.reg.list();
    h.reg.setMePresent(true, h.clock.t);
    const [m] = h.moments(null);
    expect(m?.kind).toBe('awaySummary');
    expect(m?.live).toBe(true);
    expect(m?.away?.finished).toEqual([SID]);
    expect(m?.away?.waiting).toEqual(['sess-other']);
    expect(collabView(h.reg.collabState(), h.clock.t).awaySummary?.id).toBe(m?.id);
    // output comparison with the widget's own digest
    // renderer modules are outside the node typecheck project: loaded at run time, typed here
    const widget = (await import(/* @vite-ignore */ WIDGET_MODEL)) as {
      awayDigest(agents: readonly AgentSnapshot[], since: number, awayMs: number, now: number): Record<'delivered' | 'waiting' | 'maybe' | 'errors' | 'working', { agent: AgentSnapshot }[]> | null;
    };
    const digest = widget.awayDigest(agents, since, h.clock.t - since, h.clock.t)!;
    const ids = (k: 'delivered' | 'waiting' | 'maybe' | 'errors' | 'working'): string[] => digest[k].map((e) => e.agent.id);
    expect(m?.away).toEqual({ since, finished: ids('delivered'), waiting: ids('waiting'), maybe: ids('maybe'), errors: ids('errors'), working: ids('working') });
  });

  it('no awaySummary after a short absence, or when nothing happened', () => {
    const h = harness();
    h.reg.setMePresent(true, T0);
    h.reg.setMePresent(false, T0 + S);
    h.prompt();
    h.reg.setMePresent(true, T0 + 2 * MIN);
    expect(h.moments(null)).toEqual([]);
    const quiet = harness();
    quiet.reg.setMePresent(true, T0);
    quiet.reg.setMePresent(false, T0 + S);
    quiet.reg.setMePresent(true, T0 + 10 * MIN);
    expect(quiet.moments(null)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// the reorder property: the same signals shuffled within the reorder window give the same moments
// (delay model of tests/unit/trust/ordering.test.ts: hooks 0–1 s late, sometimes twice;
// transcript lines 0.3–2.5 s late in file order, with a clock skew of up to ±0.9 s)

interface Step {
  at: number;
  hooks: Record<string, unknown>[];
  lines: Record<string, unknown>[];
}

function user(content: unknown): Record<string, unknown> {
  return { type: 'user', message: { role: 'user', content } };
}
function assistant(id: string, content: unknown[], stop: string | null = null): Record<string, unknown> {
  return { type: 'assistant', message: { id, role: 'assistant', model: 'claude-test', content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } };
}
const toolResult = (id: string, content: string, isError = false): Record<string, unknown> =>
  user([{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }]);
const prompt = (at: number, text: string): Step => ({ at, hooks: [{ hook_event_name: 'UserPromptSubmit', prompt: text, source: 'user' }], lines: [user(text)] });
const tool = (at: number, id: string, name: string, input: Record<string, unknown>, msg: string): Step => ({
  at,
  hooks: [{ hook_event_name: 'PreToolUse', tool_name: name, tool_use_id: id, tool_input: input }],
  lines: [assistant(msg, [{ type: 'tool_use', id, name, input }])]
});
const ok = (at: number, id: string, name: string): Step => ({ at, hooks: [{ hook_event_name: 'PostToolUse', tool_name: name, tool_use_id: id, tool_response: { stdout: 'ok' } }], lines: [toolResult(id, 'ok')] });
const fail = (at: number, id: string, name: string, out: string): Step => ({ at, hooks: [{ hook_event_name: 'PostToolUseFailure', tool_name: name, tool_use_id: id, error: out }], lines: [toolResult(id, out, true)] });
const dialog = (at: number): Step => ({ at, hooks: [{ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }], lines: [] });
const finish = (at: number, msg: string): Step => ({ at, hooks: [{ hook_event_name: 'Stop' }], lines: [assistant(msg, [{ type: 'text', text: 'Placeholder summary.' }], 'end_turn')] });

const REORDER: { name: string; steps: Step[]; end: number }[] = [
  {
    name: 'approve, then a second task',
    steps: [prompt(0, 'Placeholder task one'), tool(2000, 'b1', 'Bash', { command: 'make deploy' }, 'm1'), dialog(2300), ok(9000, 'b1', 'Bash'), finish(12_000, 'm2'), prompt(40_000, 'Placeholder task two'), finish(50_000, 'm3')],
    end: 60_000
  },
  {
    name: 'refuse',
    steps: [prompt(0, 'Placeholder task'), tool(1500, 'b1', 'Bash', { command: 'make deploy' }, 'm1'), dialog(1800), fail(9000, 'b1', 'Bash', DENIED)],
    end: 20_000
  },
  {
    name: 'stopped while asking',
    steps: [prompt(0, 'Placeholder task'), tool(1500, 'b1', 'Bash', { command: 'make deploy' }, 'm1'), dialog(1800), fail(9000, 'b1', 'Bash', STOPPED)],
    end: 20_000
  },
  {
    name: 'a question answered',
    steps: [prompt(0, 'Placeholder task'), tool(1500, 'q1', 'AskUserQuestion', { questions: [{ question: 'Placeholder?' }] }, 'm1'), ok(9000, 'q1', 'AskUserQuestion'), finish(13_000, 'm2')],
    end: 25_000
  },
  {
    name: 'an allowed long command',
    steps: [prompt(0, 'Placeholder task'), tool(1500, 'b1', 'Bash', { command: 'make build' }, 'm1'), dialog(1800), ok(100_000, 'b1', 'Bash'), finish(103_000, 'm2')],
    end: 115_000
  }
];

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

/** moments as the surfaces would act them out: kind, who, certainty, what was asked, ended or not */
function play(steps: Step[], end: number, seed: number | undefined): string[] {
  const random = seed === undefined ? () => 0 : rng(seed);
  let now = T0;
  const reg = new AgentRegistry({ now: () => now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  reg.finishInitialLoad(now);
  const ctx = createParseContext({ sessionId: SID });
  const skew = seed === undefined ? 0 : Math.round((random() * 2 - 1) * 900);
  const deliveries: { at: number; seq: number; run: () => void }[] = [];
  let seq = 0;
  let readAt = T0;
  let uuid = 0;
  for (const step of steps) {
    const at = T0 + step.at;
    for (const payload of step.hooks) {
      const copies = seed !== undefined && random() < 0.15 ? 2 : 1;
      for (let c = 0; c < copies; c += 1) {
        const arrival = seed === undefined ? at : at + Math.round(random() * 1000);
        deliveries.push({ at: arrival, seq: seq++, run: () => reg.ingestMany(mapHookInput({ session_id: SID, cwd: '/w/demo', ...payload }, arrival) as NormalizedEvent[]) });
      }
    }
    for (const rec of step.lines) {
      readAt = seed === undefined ? at : Math.max(readAt, at + 300 + Math.round(random() * 2200));
      const line = JSON.stringify({ parentUuid: null, isSidechain: false, cwd: '/w/demo', sessionId: SID, version: '2.1.0', uuid: `u-${++uuid}`, timestamp: new Date(at + skew).toISOString(), ...rec });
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
  for (const d of deliveries) {
    while (now + S <= d.at) {
      now += S;
      reg.tick(now);
    }
    now = Math.max(now, d.at);
    d.run();
  }
  while (now < T0 + end) {
    now += S;
    reg.tick(now);
  }
  return reg
    .collabState()
    .moments.map((m) => [m.kind, m.agentId, m.certainty, m.reason ?? '-', m.endAt === undefined ? 'open' : 'ended', m.live ? 'live' : 'past'].join(' '));
}

describe('collaboration record: signals shuffled within the reorder window give the same moments', () => {
  const RUNS = Number(process.env.ORDER_RUNS ?? 30);
  it.each(REORDER.map((r) => [r.name, r] as const))('%s', (_name, r) => {
    // the same moments (their times, and so the order of moments that start together, follow the arrival)
    const inOrder = play(r.steps, r.end, undefined).sort();
    expect(inOrder.length).toBeGreaterThan(1);
    for (let seed = 1; seed <= RUNS; seed += 1) expect(play(r.steps, r.end, seed * 7919).sort(), `seed ${seed * 7919}`).toEqual(inOrder);
  });

  it('the in-order outcomes are the documented ones', () => {
    const kinds = (r: (typeof REORDER)[number]): string[] => play(r.steps, r.end, undefined).map((l) => l.split(' ')[0]!);
    expect(kinds(REORDER[0]!)).toEqual(['handover', 'workingWith', 'asksMe', 'approved', 'handover']);
    expect(kinds(REORDER[1]!)).toEqual(['handover', 'asksMe', 'notApproved']);
    expect(kinds(REORDER[2]!)).toEqual(['handover', 'asksMe', 'requestGone']);
    expect(kinds(REORDER[3]!)).toEqual(['handover', 'workingWith', 'asksMe', 'approved']);
    expect(kinds(REORDER[4]!)).toEqual(['handover', 'asksMe', 'longRun', 'approved']);
  });
});

// ---------------------------------------------------------------------------------------------
// one record, read by every surface through one selector

const SURFACE_DIRS = ['src/renderer/src', 'src/main/shell', 'src/main/linkage'];
const RECORD_FILES = ['src/shared/collab.ts', 'src/main/core/model/collab.ts'];
const DISTINCT_KINDS = COLLAB_KINDS.filter((k) => k !== 'approved' && k !== 'delivery');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

describe('no surface derives collaboration by itself', () => {
  it('static: moments are made only by the record; surfaces read them only through collabView', () => {
    const all = sources(join(ROOT, 'src')).map((p) => relative(ROOT, p).split('\\').join('/'));
    for (const file of all) {
      if (RECORD_FILES.includes(file)) continue;
      const src = readFileSync(join(ROOT, file), 'utf8');
      // nobody else spells a moment kind (that is how a surface would make or match one itself)
      for (const k of DISTINCT_KINDS) expect(src, `${file}: '${k}'`).not.toMatch(new RegExp(`['"\`]${k}['"\`]`));
      // nobody else builds a moment
      expect(src, file).not.toMatch(/:\s*CollabMoment\s*=\s*\{|as CollabMoment\b/);
      const surface = SURFACE_DIRS.some((d) => file.startsWith(`${d}/`));
      if (!surface) continue;
      // the record's maker stays in the core
      expect(src, file).not.toMatch(/core\/model\/collab/);
      // whoever reads the record (an update's `collab`, the core's `collab()`) reads it through the selector
      if (/\bCollabState\b|\.collab\b|\.collab\(/.test(src)) expect(src, file).toMatch(/\bcollabView\b/);
    }
  });

  it('output: the record every window gets is the one the core holds, and the selector agrees', () => {
    const h = harness();
    asking(h);
    h.tick(3 * S);
    h.hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_response: { stdout: 'ok' } });
    h.tick(2 * MIN);
    h.prompt('Placeholder task two');
    h.reg.setMePresent(false, h.clock.t);
    h.reg.flushUpdates();
    const held = h.reg.collabState();
    const streamed = [...h.updates].reverse().find((u) => u.collab)?.collab;
    const full = h.reg.fullUpdate().collab;
    expect(streamed).toEqual(held);
    expect(full).toEqual(held);
    const now = h.clock.t;
    expect(collabView(streamed, now)).toEqual(collabView(held, now));
    expect(collabView(full, now)).toEqual(collabView(held, now));
    // and it says what happened
    expect(collabView(held, now).workingWith).toEqual([SID]);
    expect(collabView(held, now).me.seated).toBe(false);
  });
});
