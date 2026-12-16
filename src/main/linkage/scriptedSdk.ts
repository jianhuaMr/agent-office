/**
 * Scripted stand-in for the Agent SDK's `query()`, used ONLY in E2E mode
 * (AGENT_OFFICE_E2E=1, unless AGENT_OFFICE_E2E_REAL_SDK=1) so automated tests can exercise
 * dispatch → events → approval → follow-up without credentials and without ever starting a
 * real Claude Code process.
 *
 * Per user message it emits: thinking → text → (if the prompt contains "[tool]") a Bash
 * tool_use that goes through `canUseTool` and its tool_result → final text → result.
 * "[edit]" does the same with an Edit of `<cwd>/notes.md` (WP9: stop during a pending approval;
 * nothing is written — the scripted SDK never touches files).
 * A prompt containing "[slow]" waits 1.5s before answering (to test interrupt/stop).
 */
import type { Options, PermissionResult, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RunnerQuery, SdkModule } from './sdkRunner';

function textOf(msg: SDKUserMessage): string {
  const c = (msg.message as { content?: unknown }).content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c.map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : '')).join(' ');
  }
  return '';
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

export function createScriptedSdk(): SdkModule {
  return {
    query({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }): RunnerQuery {
      const opts = options ?? {};
      const sessionId = opts.sessionId ?? opts.resume ?? '00000000-0000-4000-8000-000000000000';
      const abort = opts.abortController ?? new AbortController();
      let interrupted = false;
      let closed = false;
      let n = 0;

      const msg = (m: Record<string, unknown>): SDKMessage => ({ session_id: sessionId, uuid: `e2e-${++n}`, ...m }) as unknown as SDKMessage;

      async function* run(): AsyncGenerator<SDKMessage, void> {
        let first = true;
        for await (const user of prompt) {
          if (closed || abort.signal.aborted) return;
          if (first) {
            first = false;
            yield msg({
              type: 'system',
              subtype: 'init',
              cwd: opts.cwd ?? process.cwd(),
              model: opts.model ?? 'e2e-scripted-model',
              permissionMode: opts.permissionMode ?? 'default',
              claude_code_version: '0.0.0-e2e',
              tools: ['Bash', 'Read'],
              mcp_servers: [],
              slash_commands: [],
              output_style: 'default',
              skills: [],
              plugins: [],
              apiKeySource: 'none'
            });
          }
          interrupted = false;
          const text = textOf(user);
          const id = `msg_e2e_${n}`;
          const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
          yield msg({ type: 'system', subtype: 'session_state_changed', state: 'running' });
          yield msg({
            type: 'assistant',
            parent_tool_use_id: null,
            message: { id, role: 'assistant', model: 'e2e-scripted-model', content: [{ type: 'thinking', thinking: '…' }], usage }
          });
          if (text.includes('[slow]')) await sleep(1500, abort.signal);
          if (closed || abort.signal.aborted) return;
          if (interrupted) {
            yield msg({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [], terminal_reason: 'aborted_streaming' });
            continue;
          }
          if (text.includes('[tool]') || text.includes('[edit]')) {
            const toolUseId = `toolu_e2e_${n}`;
            const isEdit = text.includes('[edit]');
            const tool = isEdit ? 'Edit' : 'Bash';
            const input: Record<string, unknown> = isEdit
              ? { file_path: `${opts.cwd ?? process.cwd()}/notes.md`, old_string: 'draft', new_string: 'final' }
              : { command: 'echo hello from agent office', description: 'Say hello' };
            yield msg({
              type: 'assistant',
              parent_tool_use_id: null,
              message: { id: `${id}_t`, role: 'assistant', model: 'e2e-scripted-model', content: [{ type: 'tool_use', id: toolUseId, name: tool, input }], usage }
            });
            let result: PermissionResult | null = { behavior: 'allow' };
            if (opts.canUseTool) {
              result = await opts.canUseTool(tool, input, { signal: abort.signal, toolUseID: toolUseId, requestId: `req_${n}`, title: `Claude wants to use ${tool}` });
            }
            if (closed || abort.signal.aborted) return;
            const allowed = result?.behavior === 'allow';
            yield msg({
              type: 'user',
              parent_tool_use_id: null,
              message: {
                role: 'user',
                content: [
                  {
                    type: 'tool_result',
                    tool_use_id: toolUseId,
                    is_error: !allowed,
                    content: allowed ? (isEdit ? 'The file notes.md has been updated.' : 'hello from agent office') : result?.behavior === 'deny' ? result.message : 'denied'
                  }
                ]
              }
            });
          }
          yield msg({
            type: 'assistant',
            parent_tool_use_id: null,
            message: {
              id: `${id}_f`,
              role: 'assistant',
              model: 'e2e-scripted-model',
              content: [{ type: 'text', text: `Scripted reply to: ${text.slice(0, 80)}` }],
              usage
            }
          });
          yield msg({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1 });
          yield msg({ type: 'system', subtype: 'session_state_changed', state: 'idle' });
        }
      }

      const gen = run();
      return {
        [Symbol.asyncIterator]: () => gen,
        async interrupt() {
          interrupted = true;
        },
        close() {
          closed = true;
          void gen.return(undefined);
        }
      };
    }
  };
}
