import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentRef, NormalizedEvent } from '@shared/events';
import { createParseContext, flushPending, parseLine, type ParseContext, type ParseOptions } from '../../../src/main/core/transcript/parser';

export const FIXTURES = fileURLToPath(new URL('../../../fixtures/transcripts', import.meta.url));

export function fixturePath(...parts: string[]): string {
  return join(FIXTURES, ...parts);
}

export function fixtureLines(...parts: string[]): string[] {
  return readFileSync(fixturePath(...parts), 'utf8').split('\n').filter((l) => l.trim());
}

export function parseAll(lines: string[], ref: AgentRef, opts: ParseOptions = {}): { events: NormalizedEvent[]; ctx: ParseContext } {
  const ctx = createParseContext(ref, opts);
  const events: NormalizedEvent[] = [];
  for (const l of lines) events.push(...parseLine(l, ctx));
  events.push(...flushPending(ctx));
  return { events, ctx };
}

export function parseFixture(file: string, ref: AgentRef, opts: ParseOptions = {}): { events: NormalizedEvent[]; ctx: ParseContext } {
  return parseAll(fixtureLines(file), ref, opts);
}

export function ofType<T extends NormalizedEvent['type']>(es: NormalizedEvent[], type: T): Extract<NormalizedEvent, { type: T }>[] {
  return es.filter((e): e is Extract<NormalizedEvent, { type: T }> => e.type === type);
}

export function tempDir(prefix = 'ao-core-'): string {
  // the real path: Windows runners hand out 8.3 short names (C:\Users\RUNNER~1\…) and macOS a
  // /var → /private/var link, while the code under test resolves paths with realpath
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

/** Manually advanced clock. */
export class FakeClock {
  constructor(public t: number) {}
  now = (): number => this.t;
  advance(ms: number): number {
    this.t += ms;
    return this.t;
  }
}

export async function waitFor(cond: () => boolean, timeoutMs = 5000, stepMs = 20): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
