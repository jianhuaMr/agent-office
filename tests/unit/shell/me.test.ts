/**
 * (v0.3.0) The "me" controller (src/main/shell/me.ts) with a fake idle source, fake power events
 * and an in-memory settings store: presence polled every 15 s and turned off in Settings,
 * do-not-disturb from the tray (stored only with an end; "until I turn it off" ends with the
 * app), the schedule, the `meState()` / `onMeState()` API the notifier reads, and the tray's
 * "勿扰中（到 13:30）" line and submenu.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc';
import { DEFAULT_ME_STATE, type MeState } from '@shared/me';
import { createSettingsStore } from '../../../src/main/core/settingsStore';
import { meState, onMeState, startMe, type MeController, type PowerEvent } from '../../../src/main/shell/me';
import { buildTrayMenuModel, dndLine, type TrayMenuItem } from '../../../src/main/shell/trayMenu';

let savedTz: string | undefined;
beforeAll(() => {
  savedTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

const at = (y: number, mo: number, d: number, h: number, mi = 0): number => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

const controllers: MeController[] = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.dispose();
  vi.useRealTimers();
});

async function harness(settings: Record<string, unknown> = {}, start = at(2026, 1, 14, 10)) {
  vi.useFakeTimers({ now: start });
  const store = await createSettingsStore({ inMemory: true, systemLocale: () => 'zh-CN', generateToken: () => 'tok' });
  if (Object.keys(settings).length) store.update(settings);
  let idle = 0;
  let polls = 0;
  const power = new Map<PowerEvent, Set<() => void>>();
  const seen: MeState[] = [];
  const off = onMeState((s) => seen.push(s));
  const me = startMe({
    settings: store,
    idleSeconds: () => (polls++, idle),
    onPower: (e, cb) => {
      const set = power.get(e) ?? new Set();
      set.add(cb);
      power.set(e, set);
      return () => set.delete(cb);
    },
    log: () => {}
  });
  controllers.push({ ...me, dispose: () => (off(), me.dispose()) });
  return {
    store,
    me,
    seen,
    setIdle: (s: number) => (idle = s),
    polls: () => polls,
    fire: (e: PowerEvent) => [...(power.get(e) ?? [])].forEach((cb) => cb()),
    listeners: (e: PowerEvent) => power.get(e)?.size ?? 0
  };
}

describe('me controller', () => {
  it('starts present (first poll), goes away after 5 min idle within one poll, back on input', async () => {
    const h = await harness();
    expect(meState()).toEqual({ present: true, dnd: { active: false, until: null, source: null } });
    h.setIdle(299);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(meState().present).toBe(true);
    h.setIdle(300);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(meState().present).toBe(false);
    h.setIdle(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(meState().present).toBe(true);
    // every change was published once (the first: the start)
    expect(h.seen.map((s) => s.present)).toEqual([true, false, true]);
  });

  it('screen lock and sleep', async () => {
    const h = await harness();
    h.fire('lock-screen');
    expect(meState().present).toBe(false);
    h.fire('unlock-screen');
    expect(meState().present).toBe(true);
    h.fire('suspend');
    expect(meState().present).toBe(false);
    h.fire('resume');
    expect(meState().present).toBe(false);
  });

  it('presence off in Settings: nothing is polled, presence is unknown (shown seated)', async () => {
    const h = await harness({ me: { presence: false } });
    h.setIdle(400);
    expect(meState().present).toBe(null);
    h.fire('lock-screen');
    expect(meState().present).toBe(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(meState().present).toBe(null);
    expect(h.polls()).toBe(0);
    // turned on again: polled at once
    h.store.update({ me: { presence: true } });
    expect(meState().present).toBe(false);
  });

  it('do-not-disturb for an hour: stored, ends by itself', async () => {
    const t0 = at(2026, 1, 14, 10);
    const h = await harness();
    h.me.chooseDnd('hour');
    expect(meState().dnd).toEqual({ active: true, until: t0 + 3_600_000, source: 'manual' });
    expect(h.store.get().dnd?.until).toBe(t0 + 3_600_000);
    await vi.advanceTimersByTimeAsync(3_600_000 + 100);
    expect(meState().dnd.active).toBe(false);
  });

  it('"until I turn it off" is not stored (a restart ends it); "off" turns it off', async () => {
    const h = await harness();
    h.me.chooseDnd('forever');
    expect(meState().dnd).toEqual({ active: true, until: null, source: 'manual' });
    expect(h.store.get().dnd?.until).toBeUndefined();
    h.me.chooseDnd('off');
    expect(meState().dnd.active).toBe(false);
  });

  it('a stored end in the past is cleared at start; a stored end to come is on again', async () => {
    const past = await harness({ dnd: { until: at(2026, 1, 14, 9) } });
    expect(meState().dnd.active).toBe(false);
    expect(past.store.get().dnd?.until).toBeUndefined();
    controllers.splice(0).forEach((c) => c.dispose());
    await harness({ dnd: { until: at(2026, 1, 14, 13, 30) } });
    expect(meState().dnd).toEqual({ active: true, until: at(2026, 1, 14, 13, 30), source: 'manual' });
  });

  it('the daily schedule turns it on and off; a Settings change applies at once', async () => {
    const h = await harness({ dnd: { schedule: { enabled: true, start: '12:00', end: '13:30' } } }, at(2026, 1, 14, 11, 59));
    expect(meState().dnd.active).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000 + 100);
    expect(meState().dnd).toEqual({ active: true, until: at(2026, 1, 14, 13, 30), source: 'schedule' });
    // turned off from the tray: off to the end of this stretch
    h.me.chooseDnd('off');
    expect(meState().dnd.active).toBe(false);
    // the schedule moved in Settings: decided again
    h.store.update({ dnd: { schedule: { enabled: false } } });
    expect(meState().dnd.active).toBe(false);
    h.store.update({ dnd: { skipUntil: 0, schedule: { enabled: true, start: '11:00', end: '14:00' } } });
    expect(meState().dnd).toEqual({ active: true, until: at(2026, 1, 14, 14), source: 'schedule' });
  });

  it('dispose stops listening and resets the state others read', async () => {
    const h = await harness();
    h.me.chooseDnd('forever');
    controllers.splice(0).forEach((c) => c.dispose());
    expect(meState()).toEqual({ present: null, dnd: { active: false, until: null, source: null } });
    expect(h.listeners('lock-screen')).toBe(0);
  });
});

describe('tray: "勿扰"', () => {
  const now = at(2026, 1, 14, 10);
  const submenu = (items: TrayMenuItem[]) => items.find((i): i is Extract<TrayMenuItem, { kind: 'submenu' }> => i.kind === 'submenu');

  it('the line says until when, in the same words everywhere', () => {
    expect(dndLine({ active: false, until: null, source: null }, now, 'zh-CN')).toBe(null);
    expect(dndLine({ active: true, until: at(2026, 1, 14, 13, 30), source: 'schedule' }, now, 'zh-CN')).toBe('勿扰中（到 13:30）');
    expect(dndLine({ active: true, until: at(2026, 1, 15, 8), source: 'manual' }, now, 'zh-CN')).toBe('勿扰中（到明天 08:00）');
    expect(dndLine({ active: true, until: null, source: 'manual' }, now, 'zh-CN')).toBe('勿扰中（直到你关掉）');
    expect(dndLine({ active: true, until: at(2026, 1, 14, 13, 30), source: 'manual' }, now, 'en')).toBe('Do not disturb (until 13:30)');
  });

  it('off: no line, the submenu offers the three choices, "off" disabled', () => {
    const items = buildTrayMenuModel({ agents: [], locale: 'zh-CN', widgetEnabled: false, dnd: { active: false, until: null, source: null }, now });
    expect(items.filter((i) => i.kind === 'header').map((i) => (i as { label: string }).label)).not.toContain('勿扰中（到 13:30）');
    expect(submenu(items)).toEqual({
      kind: 'submenu',
      label: '勿扰',
      items: [
        { kind: 'action', action: 'dnd:hour', label: '1 小时' },
        { kind: 'action', action: 'dnd:morning', label: '到明天早上' },
        { kind: 'action', action: 'dnd:forever', label: '直到我关掉' },
        { kind: 'separator' },
        { kind: 'action', action: 'dnd:off', label: '关闭', enabled: false }
      ]
    });
  });

  it('on: the line under the header and at the top of the submenu; "off" enabled', () => {
    const dnd = { active: true, until: at(2026, 1, 14, 13, 30), source: 'schedule' as const };
    const items = buildTrayMenuModel({ agents: [], locale: 'zh-CN', widgetEnabled: false, dnd, now });
    expect(items[1]).toEqual({ kind: 'header', label: '勿扰中（到 13:30）' });
    const sub = submenu(items)!;
    expect(sub.items[0]).toEqual({ kind: 'header', label: '勿扰中（到 13:30）' });
    expect(sub.items.at(-1)).toEqual({ kind: 'action', action: 'dnd:off', label: '关闭', enabled: true });
  });

  it('without do-not-disturb input (older callers) there is no submenu', () => {
    expect(submenu(buildTrayMenuModel({ agents: [], locale: 'en', widgetEnabled: false }))).toBeUndefined();
  });
});

describe('IPC shape', () => {
  it("'me:get' answers and 'me:state' pushes the MeState; the preload maps them 1:1", () => {
    expect(INVOKE_CHANNELS).toContain('me:get');
    expect(EVENT_CHANNELS).toContain('me:state');
    const preload = readFileSync(join(__dirname, '../../../src/preload/index.ts'), 'utf8');
    expect(preload).toMatch(/getMeState: \(\) => invoke\('me:get'\)/);
    expect(preload).toMatch(/onMeState: \(cb\) => subscribe\('me:state', cb\)/);
  });

  it('the state has exactly the fields the notifier and the windows read', () => {
    expect(DEFAULT_ME_STATE).toEqual({ present: null, dnd: { active: false, until: null, source: null } });
    expect(Object.keys(meState()).sort()).toEqual(['dnd', 'present']);
    expect(Object.keys(meState().dnd).sort()).toEqual(['active', 'source', 'until']);
  });
});
