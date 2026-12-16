import { describe, expect, it } from 'vitest';
import { mapSdkMessage, sanitizeTodos, toolResultPreview, type SdkMapContext } from '../../../src/main/linkage/sdkEvents';
import { DEFAULT_ROLE_ID, getRole, listRoles, ROLE_PRESETS } from '../../../src/main/linkage/roles';

const ctx = (over: Partial<SdkMapContext> = {}): SdkMapContext => ({
  sessionId: 'sess-1',
  now: () => 1000,
  seenUsage: new Set(),
  meta: {},
  ...over
});
const types = (evs: Array<{ type: string }>) => evs.map((e) => e.type);

describe('mapSdkMessage', () => {
  it('init → office session.meta with role and display name', () => {
    const evs = mapSdkMessage(
      { type: 'system', subtype: 'init', session_id: 'x', cwd: '/w', model: 'claude-sonnet-4-5', permissionMode: 'acceptEdits', claude_code_version: '2.1.0', timestamp: '2026-01-01T00:00:00.000Z' },
      ctx({ meta: { role: 'tester', displayName: '小测' } })
    );
    expect(evs).toEqual([
      {
        ref: { sessionId: 'sess-1' },
        at: Date.parse('2026-01-01T00:00:00.000Z'),
        source: 'sdk',
        type: 'session.meta',
        origin: 'office',
        entrypoint: 'sdk-ts',
        cwd: '/w',
        model: 'claude-sonnet-4-5',
        permissionMode: 'acceptEdits',
        version: '2.1.0',
        role: 'tester',
        displayName: '小测'
      }
    ]);
  });

  it('assistant blocks, TodoWrite todos and usage reported once per message id', () => {
    const c = ctx();
    const msg = {
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        id: 'msg_1',
        model: 'claude-opus',
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 },
        content: [
          { type: 'thinking', thinking: '...' },
          { type: 'text', text: '  hello  ' },
          { type: 'text', text: '   ' },
          { type: 'tool_use', id: 'tu1', name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'pending' }, { content: 'b', status: 'bogus' }] } },
          { type: 'tool_use', name: 'NoId' }
        ]
      }
    };
    const evs = mapSdkMessage(msg, c);
    expect(types(evs)).toEqual(['assistant.thinking', 'assistant.text', 'tool.start', 'todos', 'usage']);
    expect(evs[1]).toMatchObject({ text: 'hello' });
    expect(evs[3]).toMatchObject({ todos: [{ content: 'a', status: 'pending' }] });
    expect(evs[4]).toMatchObject({ messageId: 'msg_1', usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1 }, model: 'claude-opus' });
    expect(types(mapSdkMessage(msg, c))).not.toContain('usage');
  });

  it('(WP8) thinking blocks carry their text; empty / placeholder / redacted thinking carries none', () => {
    const evs = mapSdkMessage(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          id: 'msg_t',
          content: [
            { type: 'thinking', thinking: '  Check the   error branch\n first ' },
            { type: 'thinking', thinking: '' },
            { type: 'thinking', thinking: '…' },
            { type: 'redacted_thinking', data: 'opaque' }
          ]
        }
      },
      ctx()
    );
    expect(types(evs)).toEqual(['assistant.thinking', 'assistant.thinking', 'assistant.thinking', 'assistant.thinking']);
    expect(evs[0]).toMatchObject({ text: 'Check the error branch first' });
    for (const e of evs.slice(1)) expect('text' in e).toBe(false);
    // subagent thinking is attributed to the subagent
    const sub = mapSdkMessage(
      { type: 'assistant', parent_tool_use_id: 'tu', agent_id: 'k1', message: { id: 'm2', content: [{ type: 'thinking', thinking: 'scan src' }] } },
      ctx()
    );
    expect(sub[0]).toMatchObject({ type: 'assistant.thinking', text: 'scan src', ref: { sessionId: 'sess-1', subagentId: 'k1' } });
  });

  it('subagent attribution; unattributable subagent traffic is skipped; replays ignored', () => {
    const sub = mapSdkMessage(
      { type: 'assistant', parent_tool_use_id: 'task1', agent_id: 'a77', message: { content: [{ type: 'text', text: 'sub' }] } },
      ctx()
    );
    expect(sub[0]?.ref).toEqual({ sessionId: 'sess-1', subagentId: 'a77' });
    expect(mapSdkMessage({ type: 'assistant', parent_tool_use_id: 'task1', message: { content: [{ type: 'text', text: 'x' }] } }, ctx())).toEqual([]);
    expect(
      mapSdkMessage({ type: 'user', isReplay: true, message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } }, ctx())
    ).toEqual([]);
  });

  it('tool results → tool.end with preview', () => {
    const evs = mapSdkMessage(
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'line1\n  line2' }] },
            { type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'boom' },
            { type: 'text', text: 'ignored' }
          ]
        }
      },
      ctx()
    );
    expect(evs).toMatchObject([
      { type: 'tool.end', toolUseId: 't1', isError: false, preview: 'line1 line2' },
      { type: 'tool.end', toolUseId: 't2', isError: true, preview: 'boom' }
    ]);
  });

  it('results: success, interrupted, error detail', () => {
    expect(mapSdkMessage({ type: 'result', subtype: 'success', is_error: false }, ctx())).toMatchObject([{ type: 'turn.end', reason: 'result' }]);
    expect(mapSdkMessage({ type: 'result', subtype: 'error_during_execution', terminal_reason: 'aborted_streaming' }, ctx())).toMatchObject([
      { type: 'turn.end', reason: 'interrupted' }
    ]);
    expect(mapSdkMessage({ type: 'result', subtype: 'error_max_turns', errors: [] }, ctx())).toMatchObject([
      { type: 'turn.end', reason: 'error', error: 'error max turns' }
    ]);
    expect(mapSdkMessage({ type: 'result', subtype: 'error_during_execution', errors: ['API Error: 529', 'retry'] }, ctx())).toMatchObject([
      { type: 'turn.end', reason: 'error', error: 'API Error: 529; retry' }
    ]);
    expect(mapSdkMessage({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key' }, ctx())).toMatchObject([
      { type: 'turn.end', reason: 'error', error: 'Invalid API key' }
    ]);
  });

  it('session state / status / misc system messages; junk never throws', () => {
    const c = ctx();
    expect(types(mapSdkMessage({ type: 'system', subtype: 'session_state_changed', state: 'running' }, c))).toEqual(['assistant.thinking']);
    expect(types(mapSdkMessage({ type: 'system', subtype: 'session_state_changed', state: 'requires_action' }, c))).toEqual(['heartbeat']);
    expect(types(mapSdkMessage({ type: 'system', subtype: 'session_state_changed', state: 'running' }, c))).toEqual(['heartbeat']);
    expect(types(mapSdkMessage({ type: 'system', subtype: 'session_state_changed', state: 'idle' }, c))).toEqual(['heartbeat']);
    expect(types(mapSdkMessage({ type: 'system', subtype: 'session_state_changed', state: 'running' }, c))).toEqual(['assistant.thinking']);
    expect(mapSdkMessage({ type: 'system', subtype: 'status', permissionMode: 'plan' }, c)).toMatchObject([{ type: 'session.meta', permissionMode: 'plan' }]);
    expect(types(mapSdkMessage({ type: 'system', subtype: 'api_retry' }, c))).toEqual(['heartbeat']);
    expect(types(mapSdkMessage({ type: 'tool_progress', tool_use_id: 'x' }, c))).toEqual(['heartbeat']);
    for (const junk of [null, 1, 'x', [], { type: 'assistant' }, { type: 'assistant', message: { content: 'str' } }, { type: 'stream_event' }]) {
      expect(() => mapSdkMessage(junk, c)).not.toThrow();
    }
    expect(mapSdkMessage({ type: 'stream_event' }, c)).toEqual([]);
  });

  it('helpers', () => {
    expect(toolResultPreview('x'.repeat(300))?.length).toBe(200);
    expect(toolResultPreview([{ type: 'image' }])).toBeUndefined();
    expect(sanitizeTodos('nope')).toBeUndefined();
  });
});

describe('role presets', () => {
  it('have unique ids, both locales and a system prompt append', () => {
    const ids = ROLE_PRESETS.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(DEFAULT_ROLE_ID);
    for (const r of ROLE_PRESETS) {
      expect(r.name['zh-CN']).toBeTruthy();
      expect(r.name.en).toBeTruthy();
      expect(r.systemPromptAppend.length).toBeGreaterThan(20);
    }
    expect(getRole('reviewer')?.id).toBe('reviewer');
    expect(getRole('nope')).toBeUndefined();
    expect(getRole(undefined)).toBeUndefined();
    const copy = listRoles();
    copy[0]!.name.en = 'mutated';
    expect(ROLE_PRESETS[0]!.name.en).not.toBe('mutated');
  });
});
