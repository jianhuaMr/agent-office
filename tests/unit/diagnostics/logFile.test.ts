/**
 * The local log file (src/main/diagnostics/logFile.ts, log.ts): line format, size-capped
 * rotation, the per-minute limit, and the console mirror's reduction of arguments.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanEventType, formatLogLine, logFileName, RotatingLogFile } from '../../../src/main/diagnostics/logFile';
import { consoleDetail, initLog, logDir, logEvent, resetLogForTests } from '../../../src/main/diagnostics/log';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'ao-log-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  resetLogForTests();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('log lines', () => {
  it('time, level, event type, detail; one line', () => {
    expect(formatLogLine(Date.UTC(2026, 0, 2, 3, 4, 5), 'warn', 'renderer.gone', 'main crashed')).toBe('2026-01-02T03:04:05.000Z warn renderer.gone main crashed\n');
    expect(formatLogLine(0, 'info', 'x', '')).toBe('1970-01-01T00:00:00.000Z info x\n');
  });

  it('event types are short machine tokens', () => {
    expect(cleanEventType('Renderer.Gone')).toBe('renderer.gone');
    expect(cleanEventType('a b\nc')).toBe('a-b-c');
    expect(cleanEventType('../../x')).toBe('x');
    expect(cleanEventType('')).toBe('event');
    expect(cleanEventType('x'.repeat(100)).length).toBe(48);
  });

  it('file names', () => {
    expect([0, 1, 2].map(logFileName)).toEqual(['agent-office.log', 'agent-office.1.log', 'agent-office.2.log']);
  });
});

describe('RotatingLogFile', () => {
  it('creates the folder and appends', () => {
    const dir = join(tmp(), 'logs');
    const f = new RotatingLogFile({ dir, now: () => 0 });
    f.write('info', 'app.start', 'v1');
    f.write('error', 'main.uncaught', 'TypeError');
    expect(readFileSync(join(dir, 'agent-office.log'), 'utf8').split('\n').filter(Boolean)).toEqual([
      '1970-01-01T00:00:00.000Z info app.start v1',
      '1970-01-01T00:00:00.000Z error main.uncaught TypeError'
    ]);
  });

  it('rotates at the size cap and keeps at most `files` files', () => {
    const dir = tmp();
    let t = 0;
    const f = new RotatingLogFile({ dir, maxBytes: 200, files: 3, linesPerMinute: 10_000, now: () => (t += 1) });
    for (let i = 0; i < 100; i++) f.write('info', 'e', `line ${i} ${'x'.repeat(20)}`);
    expect(readdirSync(dir).sort()).toEqual(['agent-office.1.log', 'agent-office.2.log', 'agent-office.log']);
    for (const n of readdirSync(dir)) expect(statSync(join(dir, n)).size).toBeLessThanOrEqual(200);
    // the newest line is in the current file, older ones in .1
    expect(readFileSync(join(dir, 'agent-office.log'), 'utf8')).toContain('line 99 ');
    expect(readFileSync(join(dir, 'agent-office.1.log'), 'utf8')).not.toContain('line 99 ');
  });

  it('continues an existing file (its size counts towards the cap)', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'agent-office.log'), 'x'.repeat(190) + '\n');
    const f = new RotatingLogFile({ dir, maxBytes: 200, now: () => 0 });
    f.write('info', 'e', 'more than ten bytes');
    expect(existsSync(join(dir, 'agent-office.1.log'))).toBe(true);
    expect(readFileSync(join(dir, 'agent-office.log'), 'utf8')).toContain('more than ten bytes');
  });

  it('limits the lines per minute and says how many were dropped', () => {
    const dir = tmp();
    let now = 1_000;
    const f = new RotatingLogFile({ dir, linesPerMinute: 5, now: () => now });
    for (let i = 0; i < 50; i++) f.write('warn', 'loop', `n${i}`);
    now += 60_000;
    f.write('info', 'after', '');
    const lines = readFileSync(join(dir, 'agent-office.log'), 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(7);
    expect(lines[5]).toContain('warn log.suppressed 45 lines');
    expect(lines[6]).toContain('info after');
  });

  it('a folder that cannot be written turns logging off without throwing', () => {
    const base = tmp();
    const blocker = join(base, 'file');
    writeFileSync(blocker, 'not a folder');
    const f = new RotatingLogFile({ dir: join(blocker, 'logs') });
    expect(() => f.write('error', 'e', 'x')).not.toThrow();
    expect(f.writable).toBe(false);
  });
});

describe('log.ts', () => {
  it('logEvent before initLog is a no-op; after, lines are redacted', () => {
    expect(() => logEvent('info', 'x', 'y')).not.toThrow();
    const dir = tmp();
    initLog({ dir, context: { home: '/home/zqxuserzq', user: 'zqxuserzq', host: 'zqxhostzq' }, now: () => 0 });
    expect(logDir()).toBe(dir);
    logEvent('warn', 'staff.write', Object.assign(new Error("EACCES: open '/home/zqxuserzq/p/staff.json'"), { code: 'EACCES' }));
    logEvent('info', 'note', 'on zqxhostzq');
    logEvent('info', 'obj', { prompt: 'zqxpromptzq' });
    const text = readFileSync(join(dir, 'agent-office.log'), 'utf8');
    expect(text).toContain("warn staff.write Error EACCES: EACCES: open '~/…/staff.json'");
    expect(text).toContain('info note on <host>');
    expect(text).toContain('info obj [object]');
    expect(text).not.toMatch(/zqxuserzq|zqxhostzq|zqxpromptzq/);
  });

  it('console arguments: the tag becomes the event, objects only their kind', () => {
    expect(consoleDetail(['[shell] widget opened at', 3, { a: 'zqxpromptzq' }])).toEqual({ tag: 'shell', detail: 'widget opened at 3 [object]' });
    expect(consoleDetail(['[registry] failed to ingest event', 'tool', new RangeError('bad')])).toEqual({
      tag: 'registry',
      detail: 'failed to ingest event tool RangeError: bad'
    });
    expect(consoleDetail(['no tag here']).tag).toBeNull();
    expect(consoleDetail([new Error('x')])).toEqual({ tag: null, detail: 'Error: x' });
  });
});
