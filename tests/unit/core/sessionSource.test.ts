/**
 * (v0.3.0) The source seam (docs/DESIGN.md §5.4): the state core consumes normalized events and
 * learns what tool names and permission modes mean from the source's dialect; no tool name is
 * spelled in the state machine. All data is synthetic.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { NormalizedEvent, NormalizedEventBody } from '@shared/events';
import { AgentRegistry, REGISTRY_TIMING } from '../../../src/main/core/model/registry';
import { CLAUDE_CODE_DIALECT } from '../../../src/main/core/sources/claudeCodeDialect';
import type { SourceDialect } from '../../../src/main/core/sources/sessionSource';
import { FakeClock } from './helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const MODEL_DIR = fileURLToPath(new URL('../../../src/main/core/model', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** code without comments (a comment may explain a tool by name) */
function code(p: string): string {
  return readFileSync(p, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function setup(dialect?: SourceDialect) {
  const clock = new FakeClock(T0);
  const reg = new AgentRegistry({ now: clock.now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} }, ...(dialect ? { dialect } : {}) });
  reg.finishInitialLoad(T0);
  const send = (body: NormalizedEventBody): void => reg.ingest({ ...body, ref: { sessionId: 's1' }, at: clock.t, source: 'transcript' } as NormalizedEvent);
  return { clock, reg, send };
}

describe('source seam', () => {
  it('the state machine spells no tool name or permission mode (they come from the dialect)', () => {
    const words = ['AskUserQuestion', 'ExitPlanMode', 'bypassPermissions', 'acceptEdits', 'dontAsk', 'Agent', 'Task', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash'];
    // the demo is a source of its own; names.ts holds display-name pools (its fallback name is "Agent")
    const machine = files(MODEL_DIR).filter((p) => !p.endsWith('demo.ts') && !p.endsWith('names.ts'));
    expect(machine.length).toBeGreaterThan(8);
    for (const p of machine) {
      const src = code(p);
      for (const w of words) expect(src, `${p}: '${w}'`).not.toMatch(new RegExp(`['"\`]${w}['"\`]`));
      // the core consumes normalized events: no transcript parsing, hook mapping or file access
      expect(src, p).not.toMatch(/from '(?:node:|.*\/transcript\/|.*\/linkage\/)/);
    }
  });

  it('the Claude Code dialect says what the registry used to hard-code', () => {
    const d = CLAUDE_CODE_DIALECT;
    expect(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].every((n) => d.isEditTool(n))).toBe(true);
    expect(d.isEditTool('Bash')).toBe(false);
    expect(d.isDelegationTool('Agent') && d.isDelegationTool('Task') && !d.isDelegationTool('Read')).toBe(true);
    expect(d.isQuestionTool('AskUserQuestion') && !d.isQuestionTool('Bash')).toBe(true);
    expect(d.mayAskPermission('Bash') && d.mayAskPermission('ExitPlanMode') && d.mayAskPermission('mcp__x__y') && !d.mayAskPermission('Read')).toBe(true);
    expect(['bypassPermissions', 'dontAsk', 'acceptEdits', 'auto', 'default', undefined].map((m) => d.permissionPolicy(m))).toEqual([
      'never',
      'never',
      'notEdits',
      'slow',
      'normal',
      'normal'
    ]);
  });

  it('another dialect changes what the machine recognizes (question tool, guessed waits)', () => {
    const other: SourceDialect = {
      isEditTool: (n) => n === 'put_file',
      isDelegationTool: () => false,
      isQuestionTool: (n) => n === 'ask_person',
      mayAskPermission: (n) => n === 'run',
      permissionPolicy: (m) => (m === 'yolo' ? 'never' : 'normal')
    };
    // the dialect's question tool is a certain wait; Claude Code's is not one for this source
    {
      const { reg, send } = setup(other);
      send({ type: 'user.prompt', text: 'Placeholder task' });
      send({ type: 'tool.start', toolUseId: 't1', name: 'ask_person', input: {} });
      expect(reg.get('s1')?.waiting).toMatchObject({ reason: 'question', certain: true });
    }
    {
      const { reg, send } = setup(other);
      send({ type: 'user.prompt', text: 'Placeholder task' });
      send({ type: 'tool.start', toolUseId: 't1', name: 'AskUserQuestion', input: {} });
      expect(reg.get('s1')?.status).toBe('working');
    }
    // the guessed permission wait follows the dialect's tools and permission modes
    for (const [mode, tool, guessed] of [
      ['default', 'run', true],
      ['default', 'Bash', false],
      ['yolo', 'run', false]
    ] as const) {
      const { clock, reg, send } = setup(other);
      send({ type: 'session.meta', permissionMode: mode });
      send({ type: 'user.prompt', text: 'Placeholder task' });
      send({ type: 'tool.start', toolUseId: 't1', name: tool, input: {} });
      clock.advance(REGISTRY_TIMING.permissionWaitMs + 1000);
      reg.tick(clock.t);
      expect(reg.get('s1')?.waiting?.certain === false, `${mode} ${tool}`).toBe(guessed);
    }
  });
});
