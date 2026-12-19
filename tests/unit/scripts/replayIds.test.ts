import { describe, expect, it } from 'vitest';
import { freshIds } from '../../../scripts/lib/replay-ids.mjs';
import { createParseContext, flushPending, parseLine } from '../../../src/main/core/transcript/parser';
import type { NormalizedEvent } from '@shared/events';
import { fixtureLines } from '../core/helpers';

/* (v0.3.0) scripts/replay.mjs --fresh-ids, used by the soak: a fixture replayed again into the
   same session must read as new turns */

const S = '44444444-4444-4444-8444-444444444444';

describe('freshIds', () => {
  const rec = {
    type: 'assistant',
    uuid: 'u-1',
    parentUuid: 'u-0',
    sessionId: S,
    agentId: 'agent-a',
    requestId: 'req-1',
    message: {
      id: 'msg-1',
      type: 'message',
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'tool-1', name: 'Read', input: { id: 'not-an-identity' } },
        { type: 'tool_result', tool_use_id: 'tool-1', content: 'text' }
      ]
    }
  };

  it('suffixes record, message and tool ids; leaves session, agent and other values alone', () => {
    const out = freshIds(rec, 't1') as typeof rec;
    expect(out.uuid).toBe('u-1-t1');
    expect(out.parentUuid).toBe('u-0-t1');
    expect(out.requestId).toBe('req-1-t1');
    expect(out.message.id).toBe('msg-1-t1');
    expect(out.message.content[0]).toMatchObject({ id: 'tool-1-t1', input: { id: 'not-an-identity' } });
    expect(out.message.content[1]).toMatchObject({ tool_use_id: 'tool-1-t1', content: 'text' });
    expect(out.sessionId).toBe(S);
    expect(out.agentId).toBe('agent-a');
    expect(out.type).toBe('assistant');
  });

  it('is a copy, and the same tag gives the same ids (references inside one replay still match)', () => {
    const a = freshIds(rec, 't1');
    expect(a).toEqual(freshIds(rec, 't1'));
    expect(a).not.toEqual(freshIds(rec, 't2'));
    expect(rec.uuid).toBe('u-1');
    expect(rec.message.id).toBe('msg-1');
  });

  it('a failed turn replayed twice into one session ends twice only with fresh ids', () => {
    // api-error.jsonl: one turn that ends in an API error
    const lines = fixtureLines('api-error.jsonl');
    const replayTwice = (fresh: boolean): NormalizedEvent[] => {
      const ctx = createParseContext({ sessionId: S }, { configDir: '/cfg' });
      const events: NormalizedEvent[] = [];
      for (const tag of ['a', 'b']) {
        for (const l of lines) {
          const line = fresh ? JSON.stringify(freshIds(JSON.parse(l), tag)) : l;
          events.push(...parseLine(line, ctx));
        }
        events.push(...flushPending(ctx));
      }
      return events;
    };
    const ends = (es: NormalizedEvent[]): number => es.filter((e) => e.type === 'turn.end').length;
    const once = (() => {
      const ctx = createParseContext({ sessionId: S }, { configDir: '/cfg' });
      const es = lines.flatMap((l) => parseLine(l, ctx));
      return ends([...es, ...flushPending(ctx)]);
    })();
    expect(once).toBe(1);
    // the parser dedupes turn ends per message id: a plain second replay never ends its turn
    expect(ends(replayTwice(false))).toBe(once);
    expect(ends(replayTwice(true))).toBe(2 * once);
  });
});
