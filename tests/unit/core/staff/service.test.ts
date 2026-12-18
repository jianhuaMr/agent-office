/**
 * (WP12) The staff directory wired to a real registry: synthetic transcripts replayed across
 * "restarts" keep the same people; migration; live binding before the arrival feed; honest
 * stats; interns; locale; demo directory in memory. Temp dirs and synthetic events only.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRef, NormalizedEvent, NormalizedEventBody } from '@shared/events';
import type { DeliveryItem } from '@shared/delivery';
import type { FeedItem, Locale } from '@shared/types';
import { AgentRegistry } from '../../../../src/main/core/model/registry';
import { STAFF_FILE, emptyStaffFile, parseStaffFile, type StoredDepartment } from '../../../../src/main/core/staff/file';
import { bindStaff, recordTurn } from '../../../../src/main/core/staff/logic';
import { StaffService, UNCERTAIN_KEY_RETRY_MS } from '../../../../src/main/core/staff/service';
import { StaffStore } from '../../../../src/main/core/staff/store';
import { FakeClock, tempDir, waitFor } from '../helpers';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const T0 = Date.parse('2026-12-17T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const REPOS = ['/work/demo-finance', '/work/demo-docs'];

const dirs: string[] = [];
const services: StaffService[] = [];
afterEach(async () => {
  for (const s of services.splice(0)) await s.dispose();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Boot {
  reg: AgentRegistry;
  staff: StaffService;
  clock: FakeClock;
  feed: FeedItem[];
  send: (body: NormalizedEventBody, o?: { session?: string; sub?: string; at?: number; historical?: boolean; source?: NormalizedEvent['source'] }) => void;
  locale: { value: Locale };
}

async function boot(
  userData: string,
  at: number,
  opts: {
    nicknames?: Record<string, string>;
    verify?: (files: string[]) => DeliveryItem[];
    replay?: (b: Boot) => void;
    readFile?: (p: string) => Promise<string>;
    recoverDelaysMs?: number[];
    hasGitEntry?: (dir: string) => Promise<boolean | 'unknown'>;
  } = {}
): Promise<Boot> {
  const clock = new FakeClock(at);
  const locale = { value: 'zh-CN' as Locale };
  const store = await StaffStore.open({
    filePath: join(userData, STAFF_FILE),
    now: clock.now,
    debounceMs: 5,
    log: () => {},
    ...(opts.readFile ? { readFile: opts.readFile, retryDelaysMs: [1] } : {})
  });
  const staff = new StaffService({
    store,
    locale: () => locale.value,
    nicknames: () => opts.nicknames ?? {},
    env: { homeDir: '/home/u', tmpDirs: [], platform: 'linux' },
    now: clock.now,
    emitIntervalMs: 0,
    hasGitEntry: opts.hasGitEntry ?? (async (d) => REPOS.includes(d)),
    log: () => {},
    ...(opts.recoverDelaysMs ? { recoverDelaysMs: opts.recoverDelaysMs } : {})
  });
  services.push(staff);
  const reg = new AgentRegistry({
    now: clock.now,
    locale: 'zh-CN',
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
    staff,
    verifyDelivery: async (req) => (opts.verify ? opts.verify(req.candidates.map((c) => c.path)) : [])
  });
  staff.attach(reg);
  const feed: FeedItem[] = [];
  reg.onFeed((f) => feed.push(f));
  const send: Boot['send'] = (body, o = {}) => {
    const ref: AgentRef = { sessionId: o.session ?? 's1', ...(o.sub ? { subagentId: o.sub } : {}) };
    const e = { ...body, ref, at: o.at ?? clock.t, source: o.source ?? 'transcript' } as NormalizedEvent;
    if (o.historical) e.historical = true;
    reg.ingest(e);
  };
  const b: Boot = { reg, staff, clock, feed, send, locale };
  opts.replay?.(b);
  reg.finishInitialLoad(clock.t);
  await staff.afterInitialLoad();
  await reg.whenSettled();
  return b;
}

/** synthetic history: two sessions in the finance repo (both still in the office), one long gone */
function history(b: Boot, base: number): void {
  const h = { historical: true };
  b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { ...h, session: 'sess-a', at: base - 3 * HOUR });
  b.send({ type: 'user.prompt', text: 'reconcile' }, { ...h, session: 'sess-a', at: base - 3 * HOUR });
  b.send({ type: 'assistant.text', text: 'Done.' }, { ...h, session: 'sess-a', at: base - 2 * MIN });
  b.send({ type: 'turn.end', reason: 'end_turn' }, { ...h, session: 'sess-a', at: base - 2 * MIN });
  b.send({ type: 'session.meta', cwd: '/work/demo-finance/reports' }, { ...h, session: 'sess-b', at: base - HOUR });
  b.send({ type: 'user.prompt', text: 'summarize' }, { ...h, session: 'sess-b', at: base - MIN });
  b.send({ type: 'session.meta', cwd: '/work/demo-docs' }, { ...h, session: 'sess-old', at: base - 10 * HOUR });
  b.send({ type: 'user.prompt', text: 'old' }, { ...h, session: 'sess-old', at: base - 10 * HOUR });
}

/** the first session in a folder this run has not seen yet is bound once its department is found */
async function bound(b: Boot, id: string): Promise<string> {
  await waitFor(() => !!b.reg.get(id)?.staffId);
  return b.reg.get(id)!.staffId!;
}

function userData(): string {
  const d = tempDir('ao-staffsvc-');
  dirs.push(d);
  return d;
}

describe('StaffService with the registry', () => {
  it('first run: hires the sessions in the office (names and looks kept, nicknames as custom names), records from now on', async () => {
    const ud = userData();
    const b = await boot(ud, T0, { nicknames: { 'sess-b': '花花' }, replay: (x) => history(x, T0) });
    const a = b.reg.get('sess-a')!;
    const bb = b.reg.get('sess-b')!;
    expect(b.reg.get('sess-old')?.status).toBe('offline');
    expect(b.reg.get('sess-old')?.staffId).toBeUndefined(); // gone before the recording: nobody hired
    const dir = b.staff.directory();
    expect(dir.recordingSince).toBe(T0);
    expect(dir.departments).toHaveLength(1);
    expect(dir.departments[0]).toMatchObject({ name: 'demo-finance', projectKey: '/work/demo-finance', area: 0, theme: 'finance', temporary: false });
    const pa = dir.staff.find((s) => s.id === a.staffId)!;
    const pb = dir.staff.find((s) => s.id === bb.staffId)!;
    expect(pa).toMatchObject({ slot: 0, customName: false, seed: a.avatarSeed, presentAgentId: 'sess-a', workDays: 0, tasksDone: 0 });
    expect(pb).toMatchObject({ slot: 1, name: '花花', customName: true, presentAgentId: 'sess-b' });
    expect(bb.displayName).toBe('花花');
    expect(a.departmentId).toBe(dir.departments[0]!.id);
    // the turn before the migration is not backfilled
    expect(pa.recent).toEqual([]);
    await b.staff.flush();
    const saved = parseStaffFile(readFileSync(join(ud, STAFF_FILE), 'utf8'))!;
    expect(saved.bindings['sess-a']?.staffId).toBe(pa.id);
  });

  it('after a restart the same sessions are the same people; tomorrow the first seat takes the new session', async () => {
    const ud = userData();
    const first = await boot(ud, T0, { replay: (x) => history(x, T0) });
    const ids = { a: first.reg.get('sess-a')!.staffId, b: first.reg.get('sess-b')!.staffId };
    const nameA = first.reg.get('sess-a')!.displayName;
    await first.staff.flush();

    const second = await boot(ud, T0 + 5 * MIN, { replay: (x) => history(x, T0) });
    expect(second.reg.get('sess-a')!.staffId).toBe(ids.a);
    expect(second.reg.get('sess-b')!.staffId).toBe(ids.b);
    await second.staff.flush();

    // next day: yesterday's sessions are gone; a new session in a folder seen before binds at once
    const third = await boot(ud, T0 + 20 * HOUR, { replay: (x) => history(x, T0) });
    expect(third.reg.get('sess-a')?.status).toBe('offline');
    third.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'sess-new' });
    third.send({ type: 'user.prompt', text: 'today' }, { session: 'sess-new' });
    const n = third.reg.get('sess-new')!;
    expect(n.staffId).toBe(ids.a);
    expect(n.displayName).toBe(nameA);
    // bound before arriving: the feed already says who it is
    expect(third.feed.find((f) => f.kind === 'arrived' && f.agentId === 'sess-new')?.agentName).toBe(nameA);
    // a concurrent second session (in a sub-folder never seen: bound once its repo is found) is the
    // second person
    third.send({ type: 'session.meta', cwd: '/work/demo-finance/reports/2026' }, { session: 'sess-new2' });
    third.send({ type: 'user.prompt', text: 'also' }, { session: 'sess-new2' });
    expect(await bound(third, 'sess-new2')).toBe(ids.b);
    // a third one: a new hire, seat 2
    third.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'sess-new3' });
    third.send({ type: 'user.prompt', text: 'more' }, { session: 'sess-new3' });
    const p3 = third.staff.directory().staff.find((s) => s.id === third.reg.get('sess-new3')!.staffId)!;
    expect(p3.slot).toBe(2);
  });

  it('(WP12) a persisted binding always wins: sessions that shared a person while the other was away keep it after a restart', async () => {
    const ud = userData();
    type Ev = { session: string; at: number; body: NormalizedEventBody };
    const turn = (session: string, at: number, meta = false): Ev[] => [
      ...(meta ? [{ session, at, body: { type: 'session.meta', cwd: '/work/demo-finance' } as NormalizedEventBody }] : []),
      { session, at, body: { type: 'user.prompt', text: 'placeholder task' } },
      { session, at: at + 30_000, body: { type: 'assistant.text', text: 'Done.' } },
      { session, at: at + MIN, body: { type: 'turn.end', reason: 'end_turn' } }
    ];
    // A works, leaves; B uses the free seat, leaves; A comes back later (its span now covers B's)
    const log: Ev[] = [...turn('sess-a', T0 + MIN, true), ...turn('sess-b', T0 + 45 * MIN, true), ...turn('sess-a', T0 + 100 * MIN)];

    const first = await boot(ud, T0);
    await first.staff.preview('/work/demo-finance'); // the folder is known: binding is synchronous
    for (const e of log) {
      first.clock.t = e.at;
      first.reg.tick(e.at);
      first.send(e.body, { session: e.session, at: e.at });
      if (e.body.type === 'turn.end') {
        await first.reg.whenSettled();
        first.reg.acknowledge(e.session); // seen: the agent may leave
      }
      first.staff.reconcile();
    }
    await first.reg.whenSettled();
    expect(first.reg.get('sess-b')!.status).toBe('offline');
    const x = first.reg.get('sess-a')!.staffId!;
    expect(first.reg.get('sess-b')!.staffId).toBe(x);
    expect(first.staff.directory().staff).toEqual([expect.objectContaining({ id: x, tasksDone: 3 })]);
    await first.staff.flush();

    for (const at of [T0 + 3 * HOUR, T0 + 4 * HOUR]) {
      const again = await boot(ud, at, {
        replay: (r) => {
          for (const e of log) r.send(e.body, { session: e.session, at: e.at, historical: true });
        }
      });
      expect(again.reg.get('sess-a')!.staffId).toBe(x);
      expect(again.reg.get('sess-b')!.staffId).toBe(x);
      const dir = again.staff.directory();
      expect(dir.staff.map((p) => [p.id, p.tasksDone])).toEqual([[x, 3]]); // nobody hired, nothing counted twice
      await again.staff.flush();
      const saved = parseStaffFile(readFileSync(join(ud, STAFF_FILE), 'utf8'))!;
      expect(saved.bindings['sess-b']?.staffId).toBe(x);
    }
  });

  it('(WP12) a returning session whose person another present session holds is announced as its new person', async () => {
    const ud = userData();
    const first = await boot(ud, T0);
    await first.staff.preview('/work/demo-finance');
    first.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'old' });
    first.send({ type: 'user.prompt', text: 'one' }, { session: 'old' });
    const p = first.reg.get('old')!.staffId!;
    expect(p).toBeTruthy();
    await first.staff.flush();

    // hours later: `old` has left, `new` takes the first seat; then `old` resumes
    const b = await boot(ud, T0 + 5 * HOUR, {
      replay: (r) => {
        r.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'old', at: T0, historical: true });
        r.send({ type: 'user.prompt', text: 'one' }, { session: 'old', at: T0, historical: true });
      }
    });
    b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'new' });
    b.send({ type: 'user.prompt', text: 'two' }, { session: 'new' });
    expect(b.reg.get('old')!).toMatchObject({ status: 'offline', staffId: p });
    expect(b.reg.get('new')!.staffId).toBe(p);
    const pName = b.reg.get('new')!.displayName;
    b.clock.t += MIN;
    b.send({ type: 'user.prompt', text: 'back again' }, { session: 'old' });
    const old = b.reg.get('old')!;
    expect(old.status).toBe('working');
    expect(old.staffId).toBeTruthy();
    expect(old.staffId).not.toBe(p);
    expect(old.displayName).not.toBe(pName);
    const arrived = b.feed.filter((f) => f.kind === 'arrived' && f.agentId === 'old');
    expect(arrived.map((f) => f.agentName)).toEqual([old.displayName]);
    b.staff.reconcile();
    expect([b.reg.get('new')!.staffId, b.reg.get('old')!.staffId]).toEqual([p, old.staffId]);
  });

  it('(WP12) a staff.json that cannot be read: no migration, nobody hired, read-only directory, edits refused', async () => {
    const ud = userData();
    const first = await boot(ud, T0, { replay: (x) => history(x, T0) });
    await first.staff.flush();
    const saved = readFileSync(join(ud, STAFF_FILE), 'utf8');
    expect(JSON.parse(saved).staff.length).toBeGreaterThan(0);

    const locked = async (): Promise<string> => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    };
    const b = await boot(ud, T0 + 5 * MIN, { replay: (x) => history(x, T0), readFile: locked });
    const dir = b.staff.directory();
    expect(dir).toMatchObject({ readOnly: true, staff: [], departments: [] });
    expect(b.reg.get('sess-a')!.staffId).toBeUndefined();
    b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'live' });
    b.send({ type: 'user.prompt', text: 'now' }, { session: 'live' });
    b.staff.reconcile();
    expect(b.reg.get('live')!.staffId).toBeUndefined();
    expect(b.staff.directory().staff).toEqual([]);
    expect(() => b.staff.edit('s-anything', { name: 'X' })).toThrow('staff:unavailable');
    expect(() => b.staff.editDepartment('d-anything', { pinned: true })).toThrow('staff:unavailable');
    expect(() => b.staff.renameAgent('live', 'X')).toThrow('staff:unavailable');
    await b.staff.flush();
    expect(readFileSync(join(ud, STAFF_FILE), 'utf8')).toBe(saved); // untouched
    // a readable file: not read-only
    expect(first.staff.directory().readOnly).toBeUndefined();
  });

  it('(WP12) a staff.json locked at start is read again in the background: loaded, writable, present sessions get their people', async () => {
    const ud = userData();
    const first = await boot(ud, T0, { replay: (x) => history(x, T0) });
    const pa = first.reg.get('sess-a')!.staffId!;
    await first.staff.flush();
    const before = JSON.parse(readFileSync(join(ud, STAFF_FILE), 'utf8')).staff.length as number;

    let locked = 3; // open() reads twice, the first background attempt fails too
    let reads = 0;
    const flaky = async (p: string): Promise<string> => {
      reads++;
      if (locked-- > 0) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return readFileSync(p, 'utf8');
    };
    const b = await boot(ud, T0 + 5 * MIN, { replay: (x) => history(x, T0), readFile: flaky, recoverDelaysMs: [5, 20] });
    const pushed: boolean[] = [];
    b.staff.onChange((d) => pushed.push(d.readOnly === true));
    expect(b.staff.directory().readOnly).toBe(true);
    expect(b.reg.get('sess-a')!.staffId).toBeUndefined();
    b.send({ type: 'session.meta', cwd: '/work/demo-docs' }, { session: 'live' });
    b.send({ type: 'user.prompt', text: 'now' }, { session: 'live' });
    expect(b.reg.get('live')!.staffId).toBeUndefined(); // nobody hired into a record we cannot keep

    await waitFor(() => b.staff.directory().readOnly === undefined);
    expect(reads).toBeGreaterThanOrEqual(4);
    await bound(b, 'live');
    expect(b.reg.get('sess-a')!.staffId).toBe(pa); // the persisted person, not a new hire
    const dir = b.staff.directory();
    expect(dir.staff.find((s) => s.id === pa)?.presentAgentId).toBe('sess-a');
    expect(dir.staff.find((s) => s.id === b.reg.get('live')!.staffId)?.presentAgentId).toBe('live');
    await waitFor(() => pushed.includes(false)); // the directory update was pushed
    // writable again: an edit is kept, and the hire of "live" is saved next to the old people
    b.staff.edit(pa, { name: '新名字' });
    await b.staff.flush();
    const saved = parseStaffFile(readFileSync(join(ud, STAFF_FILE), 'utf8'))!;
    expect(saved.staff.length).toBe(before + 1);
    expect(saved.staff.find((s) => s.id === pa)?.customName).toBe('新名字');
  });

  it('(WP12) an edit refused while staff.json is locked tries to read it again at once', async () => {
    const ud = userData();
    const first = await boot(ud, T0, { replay: (x) => history(x, T0) });
    const pa = first.reg.get('sess-a')!.staffId!;
    await first.staff.flush();
    let locked = true;
    const flaky = async (p: string): Promise<string> => {
      if (locked) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return readFileSync(p, 'utf8');
    };
    // the background schedule would not come round during this test
    const b = await boot(ud, T0 + 5 * MIN, { replay: (x) => history(x, T0), readFile: flaky, recoverDelaysMs: [HOUR] });
    locked = false;
    expect(() => b.staff.edit(pa, { name: '新名字' })).toThrow('staff:unavailable');
    await waitFor(() => b.reg.get('sess-a')!.staffId === pa);
    expect(b.staff.edit(pa, { name: '新名字' }).name).toBe('新名字');
  });

  for (const variant of ['ask', 'cwd'] as const) {
    it(`(WP12) a returning session never announced as the held person: ${variant === 'ask' ? 'first event is a question' : 'back in a folder not resolved yet'}`, async () => {
      const ud = userData();
      const first = await boot(ud, T0);
      await first.staff.preview('/work/demo-finance');
      first.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'old' });
      first.send({ type: 'user.prompt', text: 'one' }, { session: 'old' });
      const p = first.reg.get('old')!.staffId!;
      await first.staff.flush();
      const b = await boot(ud, T0 + 5 * HOUR, {
        replay: (r) => {
          r.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'old', at: T0, historical: true });
          r.send({ type: 'user.prompt', text: 'one' }, { session: 'old', at: T0, historical: true });
        }
      });
      b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'new' });
      b.send({ type: 'user.prompt', text: 'two' }, { session: 'new' });
      b.staff.reconcile();
      expect(b.reg.get('new')!.staffId).toBe(p);
      const pName = b.reg.get('new')!.displayName;
      const before = b.staff.directory().staff.find((x) => x.id === p)!.lastWorkedAt;
      b.clock.t += MIN;
      if (variant === 'ask') {
        b.send({ type: 'tool.start', toolUseId: 'tq', name: 'AskUserQuestion', input: { questions: [{ question: 'Which?' }] } }, { session: 'old' });
      } else {
        b.send({ type: 'session.meta', cwd: '/work/demo-finance/src' }, { session: 'old' });
        b.send({ type: 'user.prompt', text: 'back again' }, { session: 'old' });
      }
      const old = b.reg.get('old')!;
      expect(old.status).not.toBe('offline');
      expect(old.staffId).not.toBe(p);
      const named = b.feed.filter((f) => f.agentId === 'old').map((f) => f.agentName);
      expect(named.length).toBeGreaterThan(0);
      expect(named).not.toContain(pName);
      expect(b.staff.directory().staff.find((x) => x.id === p)!.lastWorkedAt).toBe(before); // nothing credited to P
      // once the folder is known, reconcile gives it its own seat; `new` keeps P
      await waitFor(() => !!b.reg.get('old')!.staffId);
      b.staff.reconcile();
      expect(b.reg.get('new')!.staffId).toBe(p);
      expect(b.reg.get('old')!.staffId).not.toBe(p);
    });
  }

  it('(WP12) a returning session in another folder not resolved yet goes without a person until it is, never the held one', async () => {
    const ud = userData();
    const first = await boot(ud, T0);
    await first.staff.preview('/work/demo-finance');
    first.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'old' });
    first.send({ type: 'user.prompt', text: 'one' }, { session: 'old' });
    const p = first.reg.get('old')!.staffId!;
    await first.staff.flush();
    const b = await boot(ud, T0 + 5 * HOUR, {
      replay: (r) => {
        r.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'old', at: T0, historical: true });
        r.send({ type: 'user.prompt', text: 'one' }, { session: 'old', at: T0, historical: true });
      }
    });
    b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'new' });
    b.send({ type: 'user.prompt', text: 'two' }, { session: 'new' });
    b.staff.reconcile();
    expect(b.reg.get('new')!.staffId).toBe(p);
    const before = b.staff.directory().staff.find((x) => x.id === p)!.lastWorkedAt;
    b.clock.t += MIN;
    b.send({ type: 'session.meta', cwd: '/work/demo-docs' }, { session: 'old' });
    b.send({ type: 'user.prompt', text: 'elsewhere' }, { session: 'old' });
    expect(b.reg.get('old')!.staffId).toBeUndefined();
    expect(b.staff.directory().staff.find((x) => x.id === p)!.lastWorkedAt).toBe(before);
    await waitFor(() => !!b.reg.get('old')!.staffId);
    expect(b.reg.get('old')!.staffId).not.toBe(p);
    expect(b.reg.get('new')!.staffId).toBe(p);
  });

  it('(WP12) two sessions present at once on one person: the later arrival gets another seat', async () => {
    const b = await boot(userData(), T0);
    await b.staff.preview('/work/demo-finance');
    b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'p1' });
    b.send({ type: 'user.prompt', text: 'one' }, { session: 'p1' });
    b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'p2' });
    b.send({ type: 'user.prompt', text: 'two' }, { session: 'p2' });
    b.staff.reconcile();
    expect(b.reg.get('p1')!.staffId).not.toBe(b.reg.get('p2')!.staffId);
  });

  it('a session in an unknown folder is bound once its department is found', async () => {
    const b = await boot(userData(), T0);
    b.send({ type: 'session.meta', cwd: '/work/demo-docs/chapters' }, { session: 'x' });
    b.send({ type: 'user.prompt', text: 'write' }, { session: 'x' });
    await waitFor(() => !!b.reg.get('x')?.staffId);
    const dir = b.staff.directory();
    expect(dir.departments.map((d) => [d.name, d.theme, d.area])).toEqual([['demo-docs', 'docs', 0]]);
  });

  it('stats: verified turns count once, kinds and recent files; replay after a restart does not count again', async () => {
    const ud = userData();
    const out = '/work/demo-finance/12月对账表.xlsx';
    const verify = (files: string[]): DeliveryItem[] => (files.includes(out) ? [{ path: out, name: '12月对账表.xlsx', kind: 'sheet' }] : []);
    const live = (b: Boot, at: number, historical = false): void => {
      const o = { session: 'live', historical };
      b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { ...o, at });
      b.send({ type: 'user.prompt', text: 'make the table' }, { ...o, at });
      b.send({ type: 'tool.start', toolUseId: 'w1', name: 'Write', input: { file_path: out } }, { ...o, at: at + 1000 });
      b.send({ type: 'tool.end', toolUseId: 'w1', isError: false }, { ...o, at: at + 2000 });
      b.send({ type: 'assistant.text', text: '已生成对账表。' }, { ...o, at: at + 3000 });
      b.send({ type: 'turn.end', reason: 'end_turn' }, { ...o, at: at + 3000 });
      b.send({ type: 'user.prompt', text: 'and a note' }, { ...o, at: at + 4000 });
      b.send({ type: 'assistant.text', text: '好的。' }, { ...o, at: at + 5000 });
      b.send({ type: 'turn.end', reason: 'end_turn' }, { ...o, at: at + 5000 });
    };
    const b = await boot(ud, T0, { verify });
    b.clock.advance(MIN);
    live(b, b.clock.t);
    await b.reg.whenSettled();
    const sid = await bound(b, 'live');
    const p = () => b.staff.directory().staff.find((s) => s.id === sid)!;
    expect(p()).toMatchObject({ tasksDone: 2, workDays: 1, kindCounts: { sheet: 1, note: 1 } });
    expect(p().recent.map((r) => r.kind)).toEqual(['note', 'sheet']);
    expect(p().recent[1]?.items).toEqual([{ path: out, name: '12月对账表.xlsx', kind: 'sheet' }]);
    expect(b.staff.history(sid)?.items.map((i) => i.path)).toEqual([out]);
    await b.staff.flush();

    // restart: the same history replayed
    const again = await boot(ud, T0 + 10 * MIN, { verify, replay: (x) => live(x, T0 + MIN, true) });
    const q = again.staff.directory().staff.find((s) => s.id === sid)!;
    expect(again.reg.get('live')!.staffId).toBe(sid);
    expect(q).toMatchObject({ tasksDone: 2, workDays: 1, kindCounts: { sheet: 1, note: 1 } });
  });

  it('interns: per type, fixed; their profile counts handed-in reports', async () => {
    const b = await boot(userData(), T0);
    b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'p' });
    b.send({ type: 'user.prompt', text: 'look around' }, { session: 'p' });
    b.send({ type: 'tool.start', toolUseId: 'ag', name: 'Agent', input: { description: 'scan', subagent_type: 'Explore' } }, { session: 'p' });
    b.send({ type: 'subagent.meta', subagentType: 'Explore', parentToolUseId: 'ag' }, { session: 'p', sub: 'k1' });
    b.send({ type: 'assistant.text', text: 'found it' }, { session: 'p', sub: 'k1' });
    b.send({ type: 'turn.end', reason: 'end_turn' }, { session: 'p', sub: 'k1' });
    await bound(b, 'p/k1');
    const intern = b.reg.get('p/k1')!;
    const info = b.staff.directory().staff.find((s) => s.id === intern.staffId)!;
    expect(info).toMatchObject({ kind: 'intern', internType: 'Explore', slot: 0, title: '实习生（Explore）', tasksDone: 1, recent: [] });
    expect(intern.delivery).toBeUndefined();
  });

  it('names follow the language; renaming an agent renames its person', async () => {
    const b = await boot(userData(), T0);
    const pushes: string[] = [];
    b.staff.onChange((d) => pushes.push(d.staff[0]?.name ?? ''));
    b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'z' });
    b.send({ type: 'user.prompt', text: 'hi' }, { session: 'z' });
    await bound(b, 'z');
    const zh = b.reg.get('z')!.displayName;
    b.locale.value = 'en';
    b.staff.setLocale();
    const en = b.reg.get('z')!.displayName;
    expect(en).not.toBe(zh);
    expect(/^[A-Za-z]/.test(en)).toBe(true);
    await waitFor(() => pushes.includes(en));
    b.staff.renameAgent('z', '小午');
    expect(b.reg.get('z')!.displayName).toBe('小午');
    b.locale.value = 'zh-CN';
    b.staff.setLocale();
    expect(b.reg.get('z')!.displayName).toBe('小午');
    b.staff.renameAgent('z', null);
    expect(b.reg.get('z')!.displayName).toBe(zh);
    expect(() => b.staff.renameAgent('nobody', 'x')).toThrow(/NOT_FOUND/);
  });

  it('preview: who takes a dispatched task, without writing anything', async () => {
    const ud = userData();
    const b = await boot(ud, T0);
    expect(await b.staff.preview('/work/demo-finance/sub')).toEqual({ departmentName: 'demo-finance' });
    b.send({ type: 'session.meta', cwd: '/work/demo-finance' }, { session: 'z' });
    b.send({ type: 'user.prompt', text: 'hi' }, { session: 'z' });
    await bound(b, 'z');
    const name = b.reg.get('z')!.displayName;
    // z is in the office: the next session would be a new hire
    expect(await b.staff.preview('/work/demo-finance')).toEqual({ departmentName: 'demo-finance' });
    b.staff.editDepartment(b.reg.get('z')!.departmentId, { name: '财务部' });
    b.send({ type: 'session.end' }, { session: 'z' });
    b.staff.reconcile();
    expect(await b.staff.preview('/work/demo-finance/x')).toEqual({ departmentName: '财务部', staffName: name });
    await expect(b.staff.preview(42)).rejects.toThrow(/INVALID_ARGS/);
  });

  it('demo agents get an in-memory directory; edits stay in memory', async () => {
    const ud = userData();
    const b = await boot(ud, T0);
    const o = { session: 'demo-1', source: 'demo' as const };
    b.send({ type: 'session.meta', cwd: '/work/finance-reports', displayName: '阿青' }, o);
    b.send({ type: 'user.prompt', text: 'demo work' }, o);
    b.staff.reconcile();
    const a = b.reg.get('demo-1')!;
    expect(a.staffId).toMatch(/^demo-s-/);
    expect(a.departmentId).toMatch(/^demo-d-/);
    const dir = b.staff.directory();
    expect(dir.departments.filter((d) => d.id.startsWith('demo-')).map((d) => d.area)).toEqual([0, 1, 2, 3]);
    const info = b.staff.edit(a.staffId, { name: '演示名' });
    expect(info).toMatchObject({ name: '演示名', customName: true });
    expect(b.reg.get('demo-1')!.displayName).toBe('演示名');
    b.staff.editDepartment(a.departmentId, { area: 3 });
    const areas = b.staff.directory().departments.filter((d) => d.id.startsWith('demo-')).map((d) => d.area);
    expect(areas).toEqual([3, 1, 2, 0]);
    expect(b.staff.history(a.staffId!)?.demo).toBe(true);
    await b.staff.flush();
    const saved = parseStaffFile(readFileSync(join(ud, STAFF_FILE), 'utf8'));
    expect(saved?.staff ?? []).toEqual([]); // nothing of the demo is persisted
  });

  it('(WP12) renaming a demo person to another demo person\'s name is refused', async () => {
    const b = await boot(userData(), T0);
    for (const sid of ['demo-1', 'demo-2']) {
      b.send({ type: 'session.meta', cwd: '/work/finance-reports' }, { session: sid, source: 'demo' });
      b.send({ type: 'user.prompt', text: 'demo work' }, { session: sid, source: 'demo' });
    }
    b.staff.reconcile();
    const [p1, p2] = ['demo-1', 'demo-2'].map((sid) => b.reg.get(sid)!.staffId!);
    const nameOf = (id: string) => b.staff.directory().staff.find((s) => s.id === id)!.name;
    const other = nameOf(p2!);
    const own = nameOf(p1!);
    expect(other).not.toBe(own);
    expect(() => b.staff.edit(p1!, { name: other })).toThrow('staff:name-taken');
    expect(nameOf(p1!)).toBe(own);
    b.staff.edit(p2!, { name: '演示名' });
    expect(() => b.staff.edit(p1!, { name: '演示名' })).toThrow('staff:name-taken');
    // the person's own name, and a free one, are fine
    expect(b.staff.edit(p1!, { name: own })).toMatchObject({ name: own });
    expect(b.staff.edit(p1!, { name: other })).toMatchObject({ name: other }); // p2 no longer uses it
  });

  it('(WP12) the demo directory follows the locale, and resetting a renamed demo person reverts it', async () => {
    const b = await boot(userData(), T0);
    const o = { session: 'demo-x', source: 'demo' as const };
    b.send({ type: 'session.meta', cwd: '/work/finance-reports' }, o);
    b.send({ type: 'user.prompt', text: 'demo work' }, o);
    b.staff.reconcile();
    const id = b.reg.get('demo-x')!.staffId!;
    const person = () => b.staff.directory().staff.find((s) => s.id === id)!;
    const zh = person().name;
    expect(zh).toMatch(/[一-鿿]/);

    b.locale.value = 'en';
    b.reg.setLocale('en');
    b.staff.setLocale();
    const en = person().name;
    expect(en).not.toMatch(/[一-鿿]/);
    expect(b.reg.get('demo-x')!.displayName).toBe(en);

    b.staff.edit(id, { name: 'Custom' });
    expect(b.reg.get('demo-x')!.displayName).toBe('Custom');
    // a demo turn ends (the directory is rebuilt), then the name is reset
    b.send({ type: 'assistant.text', text: 'Done.' }, o);
    b.send({ type: 'turn.end', reason: 'end_turn' }, o);
    await b.reg.whenSettled();
    b.staff.reconcile();
    b.staff.edit(id, { name: null });
    expect(person()).toMatchObject({ name: en, customName: false });
    expect(b.reg.get('demo-x')!.displayName).toBe(en);
  });

  it('(WP12) home, Desktop and Downloads share one temporary group: seats bounded by concurrency, not folders', async () => {
    const b = await boot(userData(), T0);
    expect(await b.staff.preview('/home/u/Downloads/a')).toEqual({ departmentName: '临时项目组' });
    b.locale.value = 'en';
    expect(await b.staff.preview('/home/u/Desktop/b')).toEqual({ departmentName: 'Temporary projects' });
    b.locale.value = 'zh-CN';
    b.send({ type: 'session.meta', cwd: '/home/u/Downloads/a' }, { session: 't1' });
    b.send({ type: 'user.prompt', text: 'one' }, { session: 't1' });
    b.send({ type: 'session.meta', cwd: '/home/u/Desktop/b' }, { session: 't2' });
    b.send({ type: 'user.prompt', text: 'two' }, { session: 't2' });
    const [p1, p2] = [await bound(b, 't1'), await bound(b, 't2')];
    expect(p1).not.toBe(p2);
    b.send({ type: 'session.end' }, { session: 't1' });
    b.send({ type: 'session.end' }, { session: 't2' });
    b.staff.reconcile();
    // one at a time, each in yet another temporary folder: always the first seat, nobody hired
    for (const [i, cwd] of ['/home/u', '/home/u/Downloads/c', '/home/u/Desktop/d/e'].entries()) {
      const sid = `n${i}`;
      b.send({ type: 'session.meta', cwd }, { session: sid });
      b.send({ type: 'user.prompt', text: 'more' }, { session: sid });
      expect(await bound(b, sid)).toBe(p1);
      b.send({ type: 'session.end' }, { session: sid });
      b.staff.reconcile();
    }
    const dir = b.staff.directory();
    expect(dir.departments).toEqual([expect.objectContaining({ id: 'd-temporary', name: '临时项目组', area: 4, temporary: true })]);
    expect(dir.staff.map((p) => p.id)).toEqual([p1, p2]);
  });

  it('(WP12) migration: per-folder temporary departments of an older file fold into the shared group', async () => {
    const ud = userData();
    mkdirSync(ud, { recursive: true });
    const old = emptyStaffFile(T0 - 3 * DAY);
    const legacy = (root: string, id: string): StoredDepartment => ({
      id,
      folderName: root.split('/').pop()!,
      projectKey: root,
      cwd: root,
      theme: 'general',
      themeSource: 'auto',
      area: 4,
      pinned: false,
      temporary: true,
      createdAt: T0 - 3 * DAY,
      lastActiveAt: T0 - DAY
    });
    old.departments.push(legacy('/home/u/Downloads', 'd-dl'), legacy('/home/u/Desktop', 'd-desk'));
    const a = bindStaff(old, { agentId: 'old-a', departmentId: 'd-dl', kind: 'staff', seed: 1 }, new Set(), T0 - 2 * DAY).staff;
    const c = bindStaff(old, { agentId: 'old-c', departmentId: 'd-desk', kind: 'staff', seed: 2 }, new Set(), T0 - 2 * DAY).staff;
    recordTurn(old, c.id, 'old-c', { endedAt: T0 - 2 * DAY + MIN, kind: 'note', summary: 'placeholder' });
    old.cwdKeys['/home/u/Downloads/x'] = '/home/u/Downloads';
    old.cwdKeys['/home/u/Desktop'] = '/home/u/Desktop';
    writeFileSync(join(ud, STAFF_FILE), JSON.stringify(old));

    const b = await boot(ud, T0, {
      replay: (r) => {
        r.send({ type: 'session.meta', cwd: '/home/u/Desktop' }, { session: 'old-c', at: T0 - MIN, historical: true });
        r.send({ type: 'user.prompt', text: 'placeholder task' }, { session: 'old-c', at: T0 - MIN, historical: true });
      }
    });
    // the earlier session is still the same person, now in the shared group (slots 0 and 1)
    expect(b.reg.get('old-c')!.staffId).toBe(c.id);
    const dir = b.staff.directory();
    expect(dir.departments.map((d) => [d.id, d.name, d.area])).toEqual([['d-temporary', '临时项目组', 4]]);
    expect(dir.staff.map((p) => [p.id, p.name, p.departmentId, p.slot, p.tasksDone])).toEqual([
      [a.id, a.names['zh-CN'], 'd-temporary', 0, 0],
      [c.id, c.names['zh-CN'], 'd-temporary', 1, 1]
    ]);
    await b.staff.flush();
    const saved = parseStaffFile(readFileSync(join(ud, STAFF_FILE), 'utf8'))!;
    expect(saved.departments.map((d) => d.id)).toEqual(['d-temporary']);
    expect(saved.cwdKeys).toMatchObject({ '/home/u/Downloads/x': 'temporary', '/home/u/Desktop': 'temporary' });
    expect(saved.bindings['old-a']?.staffId).toBe(a.id);
    expect(saved.bindings['old-c']?.staffId).toBe(c.id);
  });

  it('demo departments yield their area to real departments', async () => {
    const b = await boot(userData(), T0);
    b.send({ type: 'session.meta', cwd: '/work/demo-docs' }, { session: 'r' });
    b.send({ type: 'user.prompt', text: 'x' }, { session: 'r' });
    await bound(b, 'r');
    b.send({ type: 'session.meta', cwd: '/work/finance-reports' }, { session: 'demo-1', source: 'demo' });
    b.send({ type: 'user.prompt', text: 'demo work' }, { session: 'demo-1', source: 'demo' });
    b.staff.reconcile();
    const deps = b.staff.directory().departments;
    expect(deps.filter((d) => d.area === 0).map((d) => d.name)).toEqual(['demo-docs']);
    // (WP12) a demo department cannot take the area a real department holds: refused, not faked
    const demoDept = b.reg.get('demo-1')!.departmentId!;
    expect(demoDept).toMatch(/^demo-/);
    const before = b.staff.directory();
    expect(before.departments.find((d) => d.id === demoDept)?.area).toBe(4); // drawn aside, in the temporary group
    expect(() => b.staff.editDepartment(demoDept, { area: 0 })).toThrow('staff:demo-area');
    expect(b.staff.directory()).toEqual(before);
    // a free area is fine; area:null places it where the office would (the first free area)
    expect(b.staff.editDepartment(demoDept, { area: 2 }).departments.find((d) => d.id === demoDept)?.area).toBe(2);
    const others = new Set(b.staff.directory().departments.filter((d) => d.id !== demoDept).map((d) => d.area));
    const firstFree = [0, 1, 2, 3].find((a) => !others.has(a));
    expect(b.staff.editDepartment(demoDept, { area: null }).departments.find((d) => d.id === demoDept)?.area).toBe(firstFree);
    expect(b.staff.directory().departments.find((d) => d.area === 0)?.name).toBe('demo-docs'); // untouched
    // other demo edits still work (in memory)
    const after = b.staff.editDepartment(demoDept, { name: '演示部' });
    expect(after.departments.find((d) => d.id === demoDept)?.name).toBe('演示部');
  });

  it('(WP12) demo departments swap areas among themselves while a real department holds another', async () => {
    const b = await boot(userData(), T0);
    b.send({ type: 'session.meta', cwd: '/work/demo-docs' }, { session: 'r' });
    b.send({ type: 'user.prompt', text: 'x' }, { session: 'r' });
    await bound(b, 'r');
    for (const [id, cwd] of [['demo-1', '/work/handbook'], ['demo-2', '/work/pixel-shop']] as const) {
      b.send({ type: 'session.meta', cwd }, { session: id, source: 'demo' });
      b.send({ type: 'user.prompt', text: 'demo work' }, { session: id, source: 'demo' });
    }
    b.staff.reconcile();
    const areas = (): Map<string, number | undefined> => new Map(b.staff.directory().departments.map((d) => [d.id, d.area] as const));
    const real = b.staff.directory().departments.find((d) => !d.id.startsWith('demo-'))!;
    expect(real.area).toBe(0);
    const mover = b.reg.get('demo-1')!.departmentId!;
    const from = areas().get(mover)!;
    const target = [1, 2, 3].find((a) => a !== from && [...areas()].some(([id, x]) => id.startsWith('demo-') && x === a))!;
    expect(target).toBeDefined(); // another demo department holds it
    const holder = [...areas()].find(([id, x]) => id.startsWith('demo-') && x === target)![0];
    b.staff.editDepartment(mover, { area: target });
    expect(areas().get(mover)).toBe(target);
    expect(areas().get(holder)).toBe(from); // swapped, as for real departments
    expect(areas().get(real.id)).toBe(0);
  });

  it('(WP12) area:null for a demo department is refused when the office would take an idle real department\'s area', async () => {
    const ud = userData();
    const old = emptyStaffFile(T0 - 60 * DAY);
    const dept = (n: number, lastActiveAt: number): StoredDepartment => ({
      id: `d-real-${n}`,
      folderName: `repo-${n}`,
      projectKey: `/work/repo-${n}`,
      cwd: `/work/repo-${n}`,
      theme: 'general',
      themeSource: 'auto',
      area: n,
      pinned: false,
      temporary: false,
      createdAt: T0 - 60 * DAY,
      lastActiveAt
    });
    old.departments.push(dept(0, T0 - HOUR), dept(1, T0 - HOUR), dept(2, T0 - 30 * DAY), dept(3, T0 - HOUR));
    writeFileSync(join(ud, STAFF_FILE), JSON.stringify(old));
    const b = await boot(ud, T0);
    b.send({ type: 'session.meta', cwd: '/work/finance-reports' }, { session: 'demo-1', source: 'demo' });
    b.send({ type: 'user.prompt', text: 'demo work' }, { session: 'demo-1', source: 'demo' });
    b.staff.reconcile();
    const demoDept = b.reg.get('demo-1')!.departmentId!;
    const before = b.staff.directory();
    expect(() => b.staff.editDepartment(demoDept, { area: null })).toThrow('staff:demo-area');
    expect(b.staff.directory()).toEqual(before);
    expect(before.departments.find((d) => d.id === 'd-real-2')?.area).toBe(2);
  });
});

describe('department keys that could not be checked (no permission / timed out)', () => {
  it('are neither bound, kept nor persisted; retried once per interval; bound once the folder can be read', async () => {
    const ud = userData();
    let denied = true;
    const probed: string[] = [];
    const b = await boot(ud, T0, {
      hasGitEntry: async (d) => {
        probed.push(d);
        if (denied && d.startsWith('/work/locked')) return 'unknown';
        return d === '/work/locked';
      }
    });
    const live = (text: string): void => b.send({ type: 'user.prompt', text }, { session: 'sess-l' });
    b.send({ type: 'session.meta', cwd: '/work/locked/sub' }, { session: 'sess-l' });
    live('one');
    await waitFor(() => probed.length > 0);
    await new Promise((r) => setTimeout(r, 50));
    // a guess is never bound: no person, no department, nothing in staff.json
    expect(b.reg.get('sess-l')?.staffId).toBeUndefined();
    await b.staff.flush();
    expect(b.staff.directory().departments).toEqual([]);
    const saved = (): ReturnType<typeof parseStaffFile> => {
      try {
        return parseStaffFile(readFileSync(join(ud, STAFF_FILE), 'utf8'));
      } catch {
        return undefined;
      }
    };
    expect(saved()?.cwdKeys['/work/locked/sub']).toBeUndefined();
    // more activity inside the retry interval: no new probe (no retry storm)
    const before = probed.length;
    for (let i = 0; i < 4; i++) {
      b.clock.advance(MIN);
      live(`more ${i}`);
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(probed.length).toBe(before);
    // the user allowed access; after the interval the folder is looked at again and bound
    denied = false;
    b.clock.advance(UNCERTAIN_KEY_RETRY_MS);
    live('again');
    const sid = await bound(b, 'sess-l');
    const dept = b.staff.directory().departments.find((d) => d.id === b.reg.get('sess-l')!.departmentId);
    expect(dept?.projectKey).toBe('/work/locked');
    expect(sid).toBeTruthy();
    await b.staff.flush();
    expect(saved()?.cwdKeys['/work/locked/sub']).toBe('/work/locked');
  });
});
