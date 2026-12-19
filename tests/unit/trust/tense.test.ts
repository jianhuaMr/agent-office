/** (WP9) Tense honesty, docs/TRUST.md §2.1: refused tools are recognised in one place. */
import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import { isDeniedToolResult } from '@shared/tools';
import { createParseContext, parseLine } from '../../../src/main/core/transcript/parser';

describe('isDeniedToolResult', () => {
  it('recognises the refusal texts of Claude Code and of the office (0.2.1 and older approvals)', () => {
    for (const t of [
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).",
      "The user doesn't want to take this action right now.",
      'Permission to use Bash has been denied.',
      'Permission to use Bash with command rm -rf build has been denied.',
      'Permission for this tool use was denied. The tool use was rejected',
      "Permission for this action was denied by the Claude Code auto mode classifier. Reason: …",
      'User rejected tool use',
      'The user denied this action in Agent Office.',
      'The request was cancelled.',
      '  The user denied this action in Agent Office. Use the staging folder instead.'
    ]) {
      expect(isDeniedToolResult(t), t).toBe(true);
    }
  });

  it('does not mistake failures for refusals', () => {
    for (const t of ['Exit code 1', 'Error: ENOENT: no such file', 'File has not been read yet. Read it first before writing to it.', 'String to replace not found in file.', '']) {
      expect(isDeniedToolResult(t), t).toBe(false);
    }
  });
});

describe('the transcript marks refused tools', () => {
  const end = (content: unknown, isError: boolean): Extract<NormalizedEvent, { type: 'tool.end' }> => {
    const line = JSON.stringify({
      type: 'user',
      timestamp: '2025-01-01T00:00:00.000Z',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', is_error: isError, content }] }
    });
    return parseLine(line, createParseContext({ sessionId: 's' })).find((e) => e.type === 'tool.end') as Extract<NormalizedEvent, { type: 'tool.end' }>;
  };
  // sessions an earlier version ran keep their refusals in the transcript
  it('denied only for an error result with a refusal text', () => {
    expect(end('The user denied this action in Agent Office.', true)).toMatchObject({ isError: true, denied: true });
    expect(end('Exit code 2', true).denied).toBeUndefined();
    expect(end('The user denied this action in Agent Office.', false).denied).toBeUndefined();
  });
});
