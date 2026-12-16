/**
 * (WP10/WP12) History replay meets the acknowledgement store and the staff directory: turns the
 * user already saw (or that ended before the first run) keep no session in the office, so nobody
 * long gone is hired and a live session keeps its person after a restart. Real AgentRegistry,
 * AckStore and StaffService; synthetic events and temp dirs only.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedEvent, NormalizedEventBody } from '@shared/events';
import { AckStore } from '../../../../src/main/core/acks';
import { AgentRegistry } from '../../../../src/main/core/model/registry';
import { STAFF_FILE } from '../../../../src/main/core/staff/file';
import { StaffService } from '../../../../src/main/core/staff/service';
import { StaffStore } from '../../../../src/main/core/staff/store';
import { FakeClock, tempDir } from '../helpers';

const T0 = Date.parse('2026-12-17T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const REPO = '/work/demo-finance';

const dirs: string[] = [];
const services: StaffService[] = [];
afterEach(async () => {
  for (const s of services.splice(0)) await s.dispose();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function userData(): string {
  const d = tempDir('ao-replay-');
  dirs.push(d);
  return d;
}

type Ev = [body: NormalizedEventBody, session: string, at: number];

async function boot(ud: string, clock: FakeClock, replay: Ev[] = []) {
  const acks = await AckStore.open({ filePath: join(ud, 'acks.json'), now: clock.now, debounceMs: 1, log: () => {} });
  const store = await StaffStore.open({ filePath: join(ud, STAFF_FILE), now: clock.now, debounceMs: 1, log: () => {} });
  const staff = new StaffService({
    store,
    locale: () => 'en',
    nicknames: () => ({}),
    env: { homeDir: '/home/u', tmpDirs: [], platform: 'linux' },
    now: clock.now,
    emitIntervalMs: 0,
    hasGitEntry: async (d) => d === REPO,
    log: () => {}
  });
  services.push(staff);
  const reg = new AgentRegistry({ now: clock.now, locale: 'en', acks, staff, timers: { setTimeout: () => 0, clearTimeout: () => {} }, verifyDelivery: async () => [] });
  staff.attach(reg);
  const send = (body: NormalizedEventBody, session: string, at: number, historical = false): void => {
    const e = { ...body, ref: { sessionId: session }, at, source: 'transcript' } as NormalizedEvent;
    if (historical) e.historical = true;
    reg.ingest(e);
  };
  for (const [body, s, at] of replay) send(body, s, at, true);
  reg.finishInitialLoad(clock.t);
  await staff.afterInitialLoad();
  await reg.whenSettled();
  staff.reconcile();
  return { reg, staff, acks, send };
}

const finished = (session: string, at: number): Ev[] => [
  [{ type: 'session.meta', cwd: REPO }, session, at - MIN],
  [{ type: 'user.prompt', text: 'placeholder task' }, session, at - MIN],
  [{ type: 'assistant.text', text: 'Done.' }, session, at],
  [{ type: 'turn.end', reason: 'end_turn' }, session, at]
];

describe('replay, acknowledgements and the staff directory', () => {
  it('first run: sessions that finished 6 to 10 hours ago are not in the office and nobody is hired', async () => {
    const clock = new FakeClock(T0);
    const b = await boot(userData(), clock, [...finished('a', T0 - 10 * HOUR), ...finished('b', T0 - 8 * HOUR), ...finished('c', T0 - 6 * HOUR)]);
    expect(['a', 'b', 'c'].map((s) => [b.reg.get(s)!.status, !!b.reg.get(s)!.delivery])).toEqual([
      ['offline', false],
      ['offline', false],
      ['offline', false]
    ]);
    expect(b.staff.directory().staff).toEqual([]);
  });

  it('(WP10) a session that ended with an unseen delivery stays ended after a restart', async () => {
    const ud = userData();
    const clock = new FakeClock(T0);
    const first = await boot(ud, clock);
    const log = finished('s1', T0 + MIN);
    for (const e of log) first.send(...e);
    clock.t = T0 + MIN;
    await first.reg.whenSettled();
    const d = first.reg.get('s1')!.delivery!;
    expect(d).toBeDefined();
    clock.t = T0 + 2 * MIN;
    first.reg.ingest({ type: 'session.end', ref: { sessionId: 's1' }, at: clock.t, source: 'hook' } as NormalizedEvent);
    expect(first.reg.get('s1')).toMatchObject({ status: 'offline' });
    expect(first.reg.get('s1')!.delivery).toBeUndefined();
    expect(first.acks.ackAt('s1')).toBe(d.at); // the dropped delivery is recorded as finished
    await first.acks.flush();
    await first.staff.flush();

    // transcripts carry no session end: the replay must not bring its delivery back, nor keep it
    // in the office for 12 hours on that delivery's account (only the usual inactivity rule)
    clock.t = T0 + 12 * MIN;
    const again = await boot(ud, clock, log);
    expect(again.reg.get('s1')!.delivery).toBeUndefined();
    again.reg.tick(clock.t + HOUR);
    expect(again.reg.get('s1')).toMatchObject({ status: 'offline' });
    expect(again.reg.get('s1')!.delivery).toBeUndefined();
  });

  it("(WP10) acknowledge('all') without a time records the turn end, and the replay keeps it seen", async () => {
    const ud = userData();
    const clock = new FakeClock(T0);
    const first = await boot(ud, clock);
    const log = finished('s1', T0 + MIN);
    for (const e of log) first.send(...e);
    clock.t = T0 + MIN;
    await first.reg.whenSettled();
    const d = first.reg.get('s1')!.delivery!;
    clock.t = T0 + 5 * MIN;
    expect(first.reg.acknowledge('all')).toEqual(['s1']);
    expect(first.acks.ackAt('s1')).toBe(d.at);
    await first.acks.flush();
    clock.t = T0 + 6 * MIN;
    const again = await boot(ud, clock, log);
    expect(again.reg.get('s1')!.delivery).toBeUndefined();
  });

  it('restart: an acknowledged old session does not take its person back from the session using it now', async () => {
    const ud = userData();
    const clock = new FakeClock(T0);
    const log: Ev[] = [];
    const first = await boot(ud, clock);
    const ev = (e: Ev): void => {
      log.push(e);
      first.send(...e);
    };
    for (const e of finished('old', T0 + 5 * MIN)) ev(e);
    clock.t = T0 + 5 * MIN;
    await first.reg.whenSettled();
    first.staff.reconcile();
    const p = first.reg.get('old')!.staffId!;
    expect(p).toBeTruthy();
    first.reg.acknowledge('old', first.reg.get('old')!.delivery!.at);
    clock.t = T0 + 40 * MIN;
    first.reg.tick(clock.t);
    first.staff.reconcile();
    expect(first.reg.get('old')!.status).toBe('offline');
    clock.t = T0 + HOUR;
    ev([{ type: 'session.meta', cwd: REPO }, 'new', clock.t]);
    ev([{ type: 'user.prompt', text: 'placeholder task' }, 'new', clock.t]);
    first.staff.reconcile();
    expect(first.reg.get('new')!.staffId).toBe(p);
    await first.acks.flush();
    await first.staff.flush();

    clock.t = T0 + HOUR + 10 * MIN;
    const again = await boot(ud, clock, log);
    expect(again.reg.get('old')!.status).toBe('offline');
    expect(again.reg.get('old')!.delivery).toBeUndefined(); // acks.json holds its turn end: seen
    expect(again.reg.get('new')!.staffId).toBe(p);
    again.reg.tick(clock.t + 1000);
    again.staff.reconcile();
    expect(again.reg.get('new')!.staffId).toBe(p);
    expect(again.staff.directory().staff.map((s) => s.id)).toEqual([p]);
  });
});
