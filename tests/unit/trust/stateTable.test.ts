/**
 * (v0.3.0) The decision table of docs/STATE-TABLE.md §3, replayed cell by cell.
 *
 * The rows and expected cells are read from the document itself (between the
 * `state-table:begin` / `state-table:end` markers), so the document and this test cannot drift
 * apart: every signal × every state, for every way the signal can arrive (transcript and hook).
 * All data is synthetic.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import type { AgentSnapshot } from '@shared/types';
import { attentionOf, type AttentionLevel } from '@shared/attention';
import { COLLAB_TIMING } from '@shared/collab';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { createParseContext, growthSignal, lineCounts, parseLine } from '../../../src/main/core/transcript/parser';
import { mapHookInput } from '../../../src/main/linkage/hooks/mapping';
import { FakeClock } from '../core/helpers';

const DOC = fileURLToPath(new URL('../../../docs/STATE-TABLE.md', import.meta.url));
const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const SEC = 1000;
const SID = 'sess-table';

// ---------------------------------------------------------------------------------------------
// the table, read from the document

interface Cell {
  status: string;
  level: AttentionLevel;
}

function readTable(): { columns: string[]; rows: Map<string, Cell[]> } {
  const md = readFileSync(DOC, 'utf8');
  const begin = md.indexOf('<!-- state-table:begin -->');
  const end = md.indexOf('<!-- state-table:end -->');
  if (begin < 0 || end < begin) throw new Error('docs/STATE-TABLE.md: decision table markers not found');
  const lines = md
    .slice(begin, end)
    .split('\n')
    .filter((l) => l.startsWith('|'));
  const split = (l: string): string[] =>
    l
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
  const columns = split(lines[0]!).slice(1);
  const rows = new Map<string, Cell[]>();
  for (const l of lines.slice(2)) {
    const [head, ...cells] = split(l);
    const name = head!.replace(/`/g, '');
    rows.set(
      name,
      cells.map((c) => {
        const [status, level] = c.split('·').map((x) => x.trim());
        return { status: status!, level: level as AttentionLevel };
      })
    );
  }
  return { columns, rows };
}

// ---------------------------------------------------------------------------------------------
// a session fed the way the app feeds it: transcript lines through the parser (with the growth
// heartbeat the transcript source emits for lines without content) and hook payloads through
// the hook mapping

function harness() {
  const clock = new FakeClock(T0);
  const reg = new AgentRegistry({ now: clock.now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  reg.finishInitialLoad();
  const ctx = createParseContext({ sessionId: SID });
  let n = 0;
  const raw = (line: string): void => {
    const before = lineCounts(ctx);
    const es = parseLine(line, ctx);
    // the transcript source: growth that produced no event is a heartbeat (source.ts)
    if (es.length === 0) es.push({ type: 'heartbeat', signal: growthSignal(ctx, before), ref: { sessionId: SID }, at: clock.t, source: 'transcript' });
    reg.ingestMany(es);
  };
  const tx = (rec: Record<string, unknown>): void => {
    n += 1;
    raw(JSON.stringify({ parentUuid: null, isSidechain: false, cwd: '/w/demo', sessionId: SID, version: '2.1.0', uuid: `u-${n}`, timestamp: new Date(clock.t).toISOString(), ...rec }));
  };
  const hook = (payload: Record<string, unknown>): void => {
    reg.ingestMany(mapHookInput({ session_id: SID, cwd: '/w/demo', ...payload }, clock.t) as NormalizedEvent[]);
  };
  const tick = (ms: number): void => {
    // in small steps, like the app's 1 s timer
    for (let left = ms; left > 0; left -= Math.min(left, SEC)) {
      clock.advance(Math.min(left, SEC));
      reg.tick(clock.t);
    }
  };
  const user = (content: unknown, extra: Record<string, unknown> = {}): void => tx({ type: 'user', ...extra, message: { role: 'user', content } });
  const assistant = (id: string, content: unknown[]): void =>
    tx({ type: 'assistant', message: { id, role: 'assistant', model: 'claude-test', content, stop_reason: null, usage: { input_tokens: 10, output_tokens: 5 } } });
  return {
    reg,
    raw,
    tx,
    hook,
    tick,
    user,
    assistant,
    text: (id: string, text: string): void => assistant(id, [{ type: 'text', text }]),
    toolUse: (msgId: string, id: string, name: string, input: Record<string, unknown>): void => assistant(msgId, [{ type: 'tool_use', id, name, input }]),
    toolResult: (id: string, content: string, isError = false): void => user([{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }]),
    get: (): AgentSnapshot => reg.get(SID)!
  };
}

type H = ReturnType<typeof harness>;

// ---------------------------------------------------------------------------------------------
// the columns: how to bring a session into each state (and check it got there)

const SETUP: Record<string, (h: H) => void> = {
  working: (h) => {
    h.user('Placeholder task');
    h.tick(SEC);
    h.text('m1', 'Placeholder plan.');
    h.toolUse('m2', 't1', 'Bash', { command: 'make test' });
  },
  waiting: (h) => {
    SETUP.working!(h);
    h.tick(SEC);
    h.hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  },
  maybeWaiting: (h) => {
    // no hooks: a tool that may need permission and a quiet transcript is a guessed wait
    SETUP.working!(h);
    h.tick(10 * SEC);
  },
  done: (h) => {
    SETUP.working!(h);
    h.tick(SEC);
    h.text('m3', 'Placeholder summary of the work.');
    h.hook({ hook_event_name: 'Stop' });
  },
  idle: (h) => {
    SETUP.done!(h);
    h.reg.acknowledge(SID);
    h.tick(21 * SEC);
  },
  unconfirmed: (h) => {
    h.user('Placeholder task');
    h.tick(SEC);
    h.text('m1', 'Placeholder plan.');
    h.toolUse('m2', 't1', 'Read', { file_path: '/w/demo/a.txt' });
    h.tick(3.5 * 60 * SEC);
  },
  error: (h) => {
    SETUP.working!(h);
    h.tick(SEC);
    h.hook({ hook_event_name: 'StopFailure', error: 'Placeholder API error' });
  },
  ended: (h) => {
    SETUP.working!(h);
    h.tick(SEC);
    h.hook({ hook_event_name: 'SessionEnd', reason: 'other' });
  }
};

/** what each column's setup must produce before the signal (status · level) */
const COLUMN_STATE: Record<string, Cell> = {
  working: { status: 'working', level: 'working' },
  waiting: { status: 'waiting', level: 'waiting' },
  maybeWaiting: { status: 'waiting', level: 'maybeWaiting' },
  done: { status: 'done', level: 'delivered' },
  idle: { status: 'idle', level: 'calm' },
  unconfirmed: { status: 'working', level: 'unconfirmed' },
  error: { status: 'error', level: 'error' },
  ended: { status: 'ended', level: 'offline' }
};

// ---------------------------------------------------------------------------------------------
// the rows: every way each signal can arrive (each variant must give the same cell)

const DENIED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

const SIGNALS: Record<string, Record<string, (h: H) => void>> = {
  'prompt.human': {
    transcript: (h) => h.user('Placeholder new task'),
    hook: (h) => h.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder new task', source: 'user' })
  },
  'prompt.other': {
    'transcript task notification': (h) =>
      h.user('<task-notification>placeholder</task-notification>', { origin: { kind: 'task-notification' }, promptSource: 'system' }),
    'transcript system message': (h) => h.user([{ type: 'text', text: 'Placeholder injected text' }], { isMeta: true }),
    'transcript slash command': (h) => h.user('<command-name>/placeholder</command-name>\n<command-message>placeholder</command-message>\n<command-args></command-args>'),
    'transcript compaction summary': (h) => h.user('Placeholder summary', { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
    'hook wake-up': (h) => h.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder wake-up', source: 'loop_wakeup' }),
    'hook system source': (h) => h.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder', source: 'system' }),
    'hook slash command': (h) => h.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/placeholder arg', source: 'user' })
  },
  assistant: {
    transcript: (h) => h.text('m9', 'Placeholder reply text.')
  },
  'tool.start': {
    transcript: (h) => h.toolUse('m9', 't2', 'Grep', { pattern: 'placeholder' }),
    hook: (h) => h.hook({ hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_use_id: 't2', tool_input: { pattern: 'placeholder' } })
  },
  'tool.ask': {
    transcript: (h) => h.toolUse('m9', 't2', 'AskUserQuestion', { questions: [{ question: 'Placeholder?', options: [{ label: 'A' }, { label: 'B' }] }] }),
    hook: (h) => h.hook({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 't2', tool_input: { questions: [{ question: 'Placeholder?' }] } })
  },
  'tool.end': {
    transcript: (h) => h.toolResult('t1', 'ok'),
    hook: (h) => h.hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_response: { stdout: 'ok' } })
  },
  'tool.fail': {
    transcript: (h) => h.toolResult('t1', 'Exit code 1\nplaceholder failure', true),
    hook: (h) => h.hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't1', error: 'Exit code 1\nplaceholder failure' })
  },
  'tool.deny': {
    transcript: (h) => h.toolResult('t1', DENIED, true),
    hook: (h) => h.hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't1', error: DENIED })
  },
  permission: {
    'hook notification': (h) =>
      h.hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })
  },
  'permission.guess': {
    hook: (h) => h.hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'make test' } })
  },
  interrupt: {
    transcript: (h) => h.user([{ type: 'text', text: '[Request interrupted by user for tool use]' }])
  },
  stop: {
    hook: (h) => h.hook({ hook_event_name: 'Stop' })
  },
  'stop.error': {
    hook: (h) => h.hook({ hook_event_name: 'StopFailure', error: 'Placeholder API error' })
  },
  'notify.idle': {
    hook: (h) => h.hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' })
  },
  'notify.other': {
    hook: (h) => h.hook({ hook_event_name: 'Notification', notification_type: 'brand_new_type', message: 'Placeholder notice' })
  },
  'session.end': {
    hook: (h) => h.hook({ hook_event_name: 'SessionEnd', reason: 'other' })
  },
  alive: {
    'transcript quiet record': (h) => h.tx({ type: 'last-prompt', lastPrompt: 'Placeholder' }),
    // a hook can run before the permission prompt: its progress says nothing about the wait
    'transcript hook progress record': (h) => h.tx({ type: 'progress', data: { type: 'hook_progress', hookEvent: 'PreToolUse' }, toolUseID: 't1' }),
    'hook auth notice': (h) => h.hook({ hook_event_name: 'Notification', notification_type: 'auth_success', message: 'Placeholder' })
  },
  progress: {
    'transcript retry notice': (h) => h.tx({ type: 'system', subtype: 'api_error', level: 'error', retryAttempt: 1 }),
    // output of the running tool: it got past any permission prompt
    'transcript tool progress record': (h) => h.tx({ type: 'progress', data: { type: 'bash_progress', elapsedTimeSeconds: 3 }, toolUseID: 't1' }),
    'hook compaction': (h) => h.hook({ hook_event_name: 'PreCompact', trigger: 'auto' })
  },
  // (v0.3.0) a minute passes without a signal: a certain wait for a call that may run long
  // becomes "maybe running" (the person is not known to be away: unknown counts as present)
  'wait.long': {
    'one minute passes': (h) => h.tick(COLLAB_TIMING.longRunMs + SEC)
  },
  unknown: {
    'transcript unreadable line': (h) => h.raw('{"type":"assistant","message":'),
    'transcript unknown record': (h) => h.tx({ type: 'brand-new-record-type', payload: 1 }),
    'hook unknown event': (h) => h.hook({ hook_event_name: 'BrandNewHookEvent' }),
    // a prompt from a source we do not recognise (docs/STATE-TABLE.md §4 row unknown)
    'transcript prompt of unknown origin': (h) => h.user('Placeholder from somewhere', { origin: { kind: 'brand-new-origin' } }),
    'transcript queued command of unknown mode': (h) =>
      h.tx({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'Placeholder wake-up', commandMode: 'brand-new-mode' } }),
    'hook prompt of unknown source': (h) => h.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder from somewhere', source: 'brand_new_source' })
  }
};

function observed(a: AgentSnapshot | undefined): Cell {
  if (!a) return { status: 'absent', level: 'offline' };
  return { status: a.status === 'offline' ? 'ended' : a.status, level: attentionOf(a) };
}

// ---------------------------------------------------------------------------------------------

const table = readTable();

describe('docs/STATE-TABLE.md decision table', () => {
  it('has every signal and every state the test knows how to produce, and nothing else', () => {
    expect(table.columns).toEqual(Object.keys(SETUP));
    expect([...table.rows.keys()].sort()).toEqual(Object.keys(SIGNALS).sort());
    for (const cells of table.rows.values()) expect(cells).toHaveLength(table.columns.length);
  });

  describe.each(table.columns)('setup %s', (column) => {
    it('reaches the state its column is named after', () => {
      const h = harness();
      SETUP[column]!(h);
      expect(observed(h.get())).toEqual(COLUMN_STATE[column]);
    });
  });

  const cases: [string, string, string, Cell][] = [];
  for (const [row, cells] of table.rows) {
    for (const variant of Object.keys(SIGNALS[row] ?? {})) {
      table.columns.forEach((column, i) => cases.push([row, variant, column, cells[i]!]));
    }
  }

  it.each(cases)('%s (%s) in state %s → %o', (row, variant, column, expected) => {
    const h = harness();
    SETUP[column]!(h);
    // the signal comes well after the setup (more than the reorder window): it is not a
    // reordering case (those are tests/unit/trust/ordering.test.ts)
    h.tick(5 * SEC);
    const before = h.get();
    SIGNALS[row]![variant]!(h);
    const after = h.get();
    expect(observed(after)).toEqual(expected);

    // the details §3 lists under the table
    if (row === 'prompt.other') {
      expect(after.counters.turns).toBe(before.counters.turns);
      expect(after.lastPrompt).toBe(before.lastPrompt);
    }
    if (row === 'tool.deny') expect(after.counters.errors).toBe(before.counters.errors);
    if (row === 'tool.fail' && column !== 'ended') expect(after.counters.errors).toBe(before.counters.errors + 1);
    if (row === 'interrupt') expect(after.counters.errors).toBe(before.counters.errors);
    if (row === 'unknown' || row === 'alive') expect(after.status).toBe(before.status);
    if (row === 'unknown') expect(after.lastActivityAt).toBe(before.lastActivityAt);
  });

  // the details §3 lists for permission.guess: the dialog confirms it; it never downgrades a
  // certain wait; the session moving on clears it
  describe('permission.guess (PermissionRequest) afterwards', () => {
    const guessed = (): H => {
      const h = harness();
      SETUP.working!(h);
      h.tick(5 * SEC);
      SIGNALS['permission.guess']!.hook!(h);
      expect(observed(h.get())).toEqual({ status: 'waiting', level: 'maybeWaiting' });
      expect(h.get().waiting).toMatchObject({ reason: 'permission', certain: false, message: 'Bash: make test' });
      h.tick(5 * SEC);
      return h;
    };

    it('the dialog notice (permission) makes it certain', () => {
      const h = guessed();
      SIGNALS.permission!['hook notification']!(h);
      expect(observed(h.get())).toEqual({ status: 'waiting', level: 'waiting' });
      expect(h.get().waiting?.certain).toBe(true);
    });

    it('a guess arriving after the dialog notice leaves the wait certain', () => {
      const h = harness();
      SETUP.waiting!(h);
      h.tick(5 * SEC);
      SIGNALS['permission.guess']!.hook!(h);
      expect(observed(h.get())).toEqual({ status: 'waiting', level: 'waiting' });
      expect(h.get().waiting?.certain).toBe(true);
    });

    it('within a reorder window, another tool or model output does not clear it (it may predate it)', () => {
      const h = harness();
      SETUP.working!(h);
      h.tick(5 * SEC);
      SIGNALS['permission.guess']!.hook!(h);
      h.tick(SEC / 2);
      SIGNALS['tool.start']!.hook!(h);
      h.text('m8', 'Placeholder reply text.');
      expect(observed(h.get())).toEqual({ status: 'waiting', level: 'maybeWaiting' });
      // its own call's end clears it at any time
      SIGNALS['tool.end']!.hook!(h);
      expect(h.get().waiting).toBeUndefined();
    });

    it('a request for a call that already ended (its end overtook it) is no wait at all', () => {
      const h = harness();
      SETUP.working!(h);
      h.tick(5 * SEC);
      SIGNALS['tool.end']!.hook!(h);
      h.tick(SEC / 2);
      SIGNALS['permission.guess']!.hook!(h);
      expect(observed(h.get())).toEqual({ status: 'working', level: 'working' });
    });

    it.each([
      ['tool.end', 'transcript'],
      ['tool.end', 'hook'],
      ['tool.fail', 'hook'],
      ['tool.deny', 'hook'],
      ['tool.start', 'hook'],
      ['assistant', 'transcript'],
      ['stop', 'hook']
    ])('%s (%s) clears it', (row, variant) => {
      const h = guessed();
      SIGNALS[row]![variant]!(h);
      expect(h.get().status).not.toBe('waiting');
      expect(h.get().waiting).toBeUndefined();
    });
  });

  it('an agent that only sends unreadable signals is not drawn as working, but stays in the office', () => {
    const h = harness();
    h.user('Placeholder task');
    h.toolUse('m1', 't1', 'Read', { file_path: '/w/demo/a.txt' });
    for (let i = 0; i < 40; i += 1) {
      h.tick(10 * SEC);
      h.raw('{"type":"assistant","message":');
      h.hook({ hook_event_name: 'BrandNewHookEvent' });
    }
    expect(observed(h.get())).toEqual({ status: 'working', level: 'unconfirmed' });
    expect(h.get().lastActivityAt).toBe(T0);
  });
});

// the details §3 lists for wait.long: who becomes "maybe running" and who still waits; what ends it
describe('wait.long (a certain wait unanswered for a minute) afterwards', () => {
  const LONG = COLLAB_TIMING.longRunMs;
  const ask = (h: H, name: string, input: Record<string, unknown>): void => {
    h.user('Placeholder task');
    h.tick(SEC);
    h.toolUse('m1', 't1', name, input);
    h.hook({ hook_event_name: 'PreToolUse', tool_name: name, tool_use_id: 't1', tool_input: input });
    h.tick(SEC);
    h.hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: `Claude needs your permission to use ${name}` });
  };

  it('is still waiting just before the minute, maybe running from it on (every surface reads the level)', () => {
    const h = harness();
    ask(h, 'Bash', { command: 'make deploy' });
    h.tick(LONG - SEC);
    expect(observed(h.get())).toEqual({ status: 'waiting', level: 'waiting' });
    h.tick(SEC);
    expect(observed(h.get())).toEqual({ status: 'working', level: 'unconfirmed' });
    expect(h.get().waiting).toBeUndefined();
  });

  it('browsing may run long too', () => {
    const h = harness();
    ask(h, 'WebFetch', { url: 'https://example.invalid/' });
    h.tick(LONG + SEC);
    expect(observed(h.get())).toEqual({ status: 'working', level: 'unconfirmed' });
  });

  it('a quick call (an edit) still waits: it would be done already', () => {
    const h = harness();
    ask(h, 'Edit', { file_path: '/w/demo/a.txt', old_string: 'x', new_string: 'y' });
    h.tick(3 * LONG);
    expect(observed(h.get())).toEqual({ status: 'waiting', level: 'waiting' });
  });

  it('a question still waits', () => {
    const h = harness();
    h.user('Placeholder task');
    SIGNALS['tool.ask']!.hook!(h);
    h.tick(3 * LONG);
    expect(observed(h.get())).toEqual({ status: 'waiting', level: 'waiting' });
  });

  it('away the whole time: still waiting (nobody can have allowed it); a minute after the return: maybe running', () => {
    const h = harness();
    h.reg.setMePresent(false, T0);
    ask(h, 'Bash', { command: 'make deploy' });
    h.tick(5 * LONG);
    expect(observed(h.get())).toEqual({ status: 'waiting', level: 'waiting' });
    h.reg.setMePresent(true, h.reg.get(SID)!.statusSince + 5 * LONG);
    h.tick(LONG - 2 * SEC);
    expect(observed(h.get())).toEqual({ status: 'waiting', level: 'waiting' });
    h.tick(3 * SEC);
    expect(observed(h.get())).toEqual({ status: 'working', level: 'unconfirmed' });
  });

  it('the notification is not repeated, and the same dialog reported again does not make it wait again', () => {
    const h = harness();
    const feed: string[] = [];
    h.reg.onFeed((item) => feed.push(item.kind));
    ask(h, 'Bash', { command: 'make deploy' });
    h.tick(LONG + SEC);
    h.hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    h.tick(SEC);
    expect(observed(h.get())).toEqual({ status: 'working', level: 'unconfirmed' });
    expect(feed.filter((k) => k === 'waiting')).toHaveLength(1);
  });

  it('stays maybe running while other signals arrive; the call\u2019s own result ends it', () => {
    const h = harness();
    ask(h, 'Bash', { command: 'make deploy' });
    h.tick(LONG + SEC);
    SIGNALS.progress!['transcript tool progress record']!(h);
    h.text('m5', 'Placeholder reply text.');
    expect(observed(h.get())).toEqual({ status: 'working', level: 'unconfirmed' });
    h.tick(30 * SEC);
    SIGNALS['tool.end']!.hook!(h);
    expect(observed(h.get())).toEqual({ status: 'working', level: 'working' });
  });

  it.each([
    ['stop', 'hook', { status: 'done', level: 'calm' }],
    ['interrupt', 'transcript', { status: 'idle', level: 'calm' }],
    ['prompt.human', 'hook', { status: 'working', level: 'working' }],
    ['session.end', 'hook', { status: 'ended', level: 'offline' }]
  ] as const)('%s (%s) ends it', (row, variant, cell) => {
    const h = harness();
    ask(h, 'Bash', { command: 'make deploy' });
    h.tick(LONG + SEC);
    SIGNALS[row]![variant]!(h);
    expect(observed(h.get())).toEqual(cell);
  });
});
