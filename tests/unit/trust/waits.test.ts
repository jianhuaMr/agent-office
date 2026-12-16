/** (WP9) Which "waiting" signals are real requests, docs/TRUST.md §4 scenarios 9 and 11. */
import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import { attentionOf } from '@shared/attention';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { mapHookInput } from '../../../src/main/linkage/hooks/mapping';
import { FakeClock } from '../core/helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const SEC = 1000;

function setup() {
  const clock = new FakeClock(T0);
  const reg = new AgentRegistry({ now: clock.now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  reg.finishInitialLoad();
  const hook = (payload: Record<string, unknown>): void => {
    reg.ingestMany(mapHookInput({ session_id: 's1', cwd: '/w/p', ...payload }, clock.t) as NormalizedEvent[]);
  };
  const tick = (ms: number): void => {
    clock.advance(ms);
    reg.tick(clock.t);
  };
  return { clock, reg, hook, tick, get: () => reg.get('s1')! };
}

describe('waiting signals', () => {
  it('the idle reminder ~60 s after a finished turn is not a wait (scenario 11)', () => {
    const s = setup();
    s.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'go' });
    s.tick(5 * SEC);
    s.hook({ hook_event_name: 'Stop' });
    const before = attentionOf(s.get());
    s.tick(60 * SEC);
    s.hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    expect(s.get().status).not.toBe('waiting');
    expect(s.get().waiting).toBeUndefined();
    expect(attentionOf(s.get())).toBe(before);
  });

  it('a permission notification during a turn is a certain wait', () => {
    const s = setup();
    s.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'go' });
    s.hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'rm -rf build' } });
    s.hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    expect(s.get().waiting).toMatchObject({ reason: 'permission', certain: true });
    expect(attentionOf(s.get())).toBe('waiting');
  });
});
