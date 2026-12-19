/**
 * Self-check hook counters: what is counted (names, refusal reasons, prompt sources and waiting
 * signals by entrance), day buckets for the last 7 local days, bounds, persistence and tolerance
 * of a corrupt file. All payloads are synthetic.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyHook,
  dayKey,
  HookCounters,
  NO_SOURCE,
  OTHER,
  parseHookStats,
  recentDayKeys,
  token,
  UNATTRIBUTED
} from '../../../src/main/diagnostics/hookCounters';
import { tempDir } from '../core/helpers';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function file(): string {
  const d = tempDir('ao-hookstats-');
  dirs.push(d);
  return join(d, 'hook-stats.json');
}

/** noon local time, `day` days after 2026-03-10 */
const at = (day: number, hour = 12): number => new Date(2026, 2, 10 + day, hour).getTime();

const prompt = (source?: string) => ({ hook_event_name: 'UserPromptSubmit', session_id: 's-1', prompt: 'SENTINEL_PROMPT', ...(source !== undefined ? { source } : {}) });
const permission = { hook_event_name: 'Notification', session_id: 's-1', notification_type: 'permission_prompt', message: 'needs permission' };

describe('classifyHook', () => {
  it('keeps only the name, the session id, the prompt source and whether it waits for the user', () => {
    expect(classifyHook(prompt('sdk'))).toEqual({ name: 'UserPromptSubmit', sessionId: 's-1', promptSource: 'sdk', waiting: false });
    expect(classifyHook(prompt())).toMatchObject({ promptSource: null });
    expect(classifyHook(permission)).toEqual({ name: 'Notification', sessionId: 's-1', waiting: true });
    expect(classifyHook({ hook_event_name: 'Notification', session_id: 's', notification_type: 'idle_prompt' }).waiting).toBe(true);
    expect(classifyHook({ hook_event_name: 'Notification', session_id: 's', notification_type: 'auth_success' }).waiting).toBe(false);
    expect(classifyHook({ hook_event_name: 'PermissionRequest', session_id: 's', tool_name: 'Bash' }).waiting).toBe(true);
    expect(classifyHook({ hook_event_name: 'PreToolUse', session_id: 's' })).toEqual({ name: 'PreToolUse', sessionId: 's', waiting: false });
    // only short machine tokens survive
    expect(classifyHook({ hook_event_name: '/home/x/secret path', session_id: 's' }).name).toBe(OTHER);
    expect(classifyHook(prompt('a weird source with spaces')).promptSource).toBe(OTHER);
    expect(classifyHook(null)).toEqual({ name: OTHER, waiting: false });
  });

  it('token() accepts entrypoint-like values only', () => {
    for (const ok of ['cli', 'claude-desktop', 'sdk-ts', 'remote_mobile', 'UserPromptSubmit']) expect(token(ok)).toBe(ok);
    for (const bad of ['', ' cli', 'a/b', 'x'.repeat(41), 42, null]) expect(token(bad)).toBe(OTHER);
  });
});

describe('HookCounters', () => {
  it('counts accepted events by name, prompt sources and waits by entrance, refusals by reason', async () => {
    let now = at(0);
    const c = await HookCounters.open({ filePath: '', now: () => now });
    c.accepted(classifyHook(prompt('sdk')), 'claude-desktop', now);
    c.accepted(classifyHook(prompt('user')), 'cli', now);
    c.accepted(classifyHook(prompt()), 'cli', now);
    c.accepted(classifyHook(prompt('system')), undefined, now);
    c.accepted(classifyHook(permission), 'claude-desktop', now);
    c.accepted(classifyHook({ hook_event_name: 'Stop', session_id: 's-1' }), 'cli', now);
    c.rejected('bad-token', now);
    c.rejected('bad-json', now);
    c.rejected('bad-json', now);
    now += 60_000;
    const s = c.snapshot(now);
    for (const set of [s.sinceStart, s.last7d]) {
      expect(set.events).toEqual({ UserPromptSubmit: 4, Notification: 1, Stop: 1 });
      expect(set.rejected).toEqual({ 'bad-token': 1, 'bad-json': 2 });
      expect(set.promptSources).toEqual({ 'claude-desktop': { sdk: 1 }, cli: { user: 1, [NO_SOURCE]: 1 }, [UNATTRIBUTED]: { system: 1 } });
      expect(set.waiting).toEqual({ 'claude-desktop': 1 });
    }
    expect(s.lastEventAt).toBe(at(0));
    expect(s.lastWaitingAt).toBe(at(0));
    expect(s.waitingEntrances).toEqual(['claude-desktop']);
  });

  it('keeps 7 local days: older buckets roll out of "last 7 days" and out of the file', async () => {
    const f = file();
    let now = at(0);
    const c = await HookCounters.open({ filePath: f, now: () => now, debounceMs: 1 });
    c.accepted(classifyHook(permission), 'cli', at(0));
    now = at(3);
    c.accepted(classifyHook(prompt('user')), 'cli', at(3));
    expect(c.snapshot(at(3)).last7d.events).toEqual({ Notification: 1, UserPromptSubmit: 1 });
    // day 6 is still within the 7 days that end today; day 7 is not
    expect(recentDayKeys(at(6))).toContain(dayKey(at(0)));
    expect(recentDayKeys(at(7))).not.toContain(dayKey(at(0)));
    now = at(7);
    expect(c.snapshot(now).last7d.events).toEqual({ UserPromptSubmit: 1 });
    c.rejected('not-found', now); // a write prunes the old bucket
    await c.flush();
    const onDisk = parseHookStats(readFileSync(f, 'utf8'));
    expect(Object.keys(onDisk?.days ?? {}).sort()).toEqual([dayKey(at(3)), dayKey(at(7))].sort());
    // "ever" facts outlive the buckets
    expect(onDisk?.lastWaitingAt).toBe(at(0));
    expect(c.snapshot(now).waitingEntrances).toEqual(['cli']);
    // late at night and early next morning are different days
    expect(dayKey(at(1, 23))).not.toBe(dayKey(at(2, 1)));
  });

  it('is bounded: at most 24 names per map, the rest count as "other"', async () => {
    const c = await HookCounters.open({ filePath: '', now: () => at(0) });
    for (let i = 0; i < 60; i++) c.accepted(classifyHook({ hook_event_name: `Event${i}`, session_id: 's' }), `entry-${i}`, at(0));
    for (let i = 0; i < 60; i++) c.accepted(classifyHook(prompt(`src${i}`)), `entry-${i}`, at(0));
    const s = c.snapshot(at(0)).last7d;
    expect(Object.keys(s.events).length).toBeLessThanOrEqual(25);
    expect(s.events[OTHER]).toBeGreaterThan(0);
    expect(Object.keys(s.promptSources).length).toBeLessThanOrEqual(25);
    const total = Object.values(s.events).reduce((a, b) => a + b, 0);
    expect(total).toBe(120);
  });

  it('persists the day buckets (not the since-start counts) and reopens them', async () => {
    const f = file();
    const c1 = await HookCounters.open({ filePath: f, now: () => at(1), debounceMs: 1 });
    c1.accepted(classifyHook(permission), 'cli', at(1));
    c1.rejected('origin', at(1));
    await c1.dispose();
    const c2 = await HookCounters.open({ filePath: f, now: () => at(2) });
    const s = c2.snapshot(at(2));
    expect(s.last7d.events).toEqual({ Notification: 1 });
    expect(s.last7d.rejected).toEqual({ origin: 1 });
    expect(s.sinceStart.events).toEqual({});
    expect(s.lastWaitingAt).toBe(at(1));
    // nothing of the payload reaches the file
    const text = readFileSync(f, 'utf8');
    expect(text).not.toContain('s-1');
    expect(text).not.toContain('needs permission');
    expect(text).not.toContain('SENTINEL');
  });

  it('a corrupt or foreign file starts empty and is replaced by a valid one', async () => {
    for (const garbage of ['{not json', '[]', JSON.stringify({ version: 2, days: {} }), JSON.stringify({ version: 1, days: 'x' })]) {
      const f = file();
      writeFileSync(f, garbage);
      const logs: string[] = [];
      const c = await HookCounters.open({ filePath: f, now: () => at(0), debounceMs: 1, log: (m) => logs.push(m) });
      expect(c.snapshot(at(0)).last7d.events).toEqual({});
      expect(logs.some((l) => /corrupt/.test(l))).toBe(true);
      c.accepted(classifyHook(prompt('user')), 'cli', at(0));
      await c.flush();
      expect(parseHookStats(readFileSync(f, 'utf8'))?.days[dayKey(at(0))]?.events).toEqual({ UserPromptSubmit: 1 });
    }
  });

  it('drops invalid entries of an otherwise valid file', async () => {
    const f = file();
    writeFileSync(
      f,
      JSON.stringify({
        version: 1,
        days: { [dayKey(at(0))]: { events: { Stop: 2, 'bad name/': 5, Neg: -1 }, rejected: { 'bad-json': 'x' } }, 'not-a-day': {} },
        lastEventAt: 'yesterday',
        waitingEntrances: { cli: at(0), '/abs/path': at(0) }
      })
    );
    const c = await HookCounters.open({ filePath: f, now: () => at(0) });
    const s = c.snapshot(at(0));
    expect(s.last7d.events).toEqual({ Stop: 2 });
    expect(s.last7d.rejected).toEqual({});
    expect(s.lastEventAt).toBeUndefined();
    expect(s.waitingEntrances).toEqual(['cli']);
  });

  it('in memory (no file path) never writes', async () => {
    const c = await HookCounters.open({ filePath: '', now: () => at(0), debounceMs: 1 });
    c.accepted(classifyHook(prompt('user')), 'cli', at(0));
    await c.flush();
    expect(existsSync(join(process.cwd(), 'hook-stats.json'))).toBe(false);
  });
});
