/** (WP8) acks.json: first run, restore after restart, 48 h pruning, corrupt files. */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACK_RETENTION_MS, ACKS_FILE, AckStore, parseAcksFile } from '../../../src/main/core/acks';
import { FakeClock, tempDir } from './helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const HOUR = 3_600_000;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function file(): string {
  const d = tempDir('ao-acks-');
  dirs.push(d);
  return join(d, ACKS_FILE);
}
const read = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8'));

describe('AckStore', () => {
  it('first run: no file -> firstRunAt = now, earlier turns count as seen, file written', async () => {
    const p = file();
    const store = await AckStore.open({ filePath: p, now: () => T0, debounceMs: 5 });
    expect(store.firstRun).toBe(true);
    expect(store.firstRunAt).toBe(T0);
    expect(store.isAcked('s1', T0 - 1)).toBe(true);
    expect(store.isAcked('s1', T0)).toBe(false);
    await store.flush();
    expect(read(p)).toEqual({ version: 1, firstRunAt: T0, acks: {} });
  });

  it('records acks (monotonic per session) and restores them after a restart', async () => {
    const p = file();
    const clock = new FakeClock(T0);
    const a = await AckStore.open({ filePath: p, now: clock.now, debounceMs: 5 });
    a.record('s1', T0 + 1000);
    a.record('s1', T0 + 500); // older: ignored
    a.record('s2', T0 + 2000);
    a.record('', T0); // invalid: ignored
    a.record('s3', Number.NaN);
    expect(a.isAcked('s1', T0 + 1000)).toBe(true);
    expect(a.isAcked('s1', T0 + 1001)).toBe(false);
    await a.flush();
    expect(read(p)).toEqual({ version: 1, firstRunAt: T0, acks: { s1: T0 + 1000, s2: T0 + 2000 } });

    clock.t = T0 + HOUR;
    const b = await AckStore.open({ filePath: p, now: clock.now, debounceMs: 5 });
    expect(b.firstRun).toBe(false);
    expect(b.firstRunAt).toBe(T0);
    expect(b.ackAt('s1')).toBe(T0 + 1000);
    expect(b.isAcked('s2', T0 + 1500)).toBe(true);
    expect(b.isAcked('s2', T0 + 2500)).toBe(false);
    expect(b.isAcked('other', T0 + 10)).toBe(false); // after the first run, never acked
  });

  it('debounces writes (several records -> one file write after the delay)', async () => {
    const p = file();
    const a = await AckStore.open({ filePath: p, now: () => T0, debounceMs: 30 });
    await a.flush(); // first-run file
    a.record('s1', T0 + 1);
    a.record('s2', T0 + 2);
    expect((read(p) as { acks: object }).acks).toEqual({});
    // one write after the delay (polled: a slow runner may take longer than 30 ms to get there)
    await vi.waitFor(() => expect((read(p) as { acks: object }).acks).toEqual({ s1: T0 + 1, s2: T0 + 2 }), { timeout: 2000, interval: 20 });
  });

  it('drops acks older than 48 h on open and on prune()', async () => {
    const p = file();
    writeFileSync(
      p,
      JSON.stringify({ version: 1, firstRunAt: T0 - 100 * HOUR, acks: { old: T0 - ACK_RETENTION_MS, keep: T0 - ACK_RETENTION_MS + 1 } })
    );
    const clock = new FakeClock(T0);
    const store = await AckStore.open({ filePath: p, now: clock.now, debounceMs: 5 });
    expect(store.toJSON().acks).toEqual({ keep: T0 - ACK_RETENTION_MS + 1 });
    await store.flush();
    expect((read(p) as { acks: object }).acks).toEqual({ keep: T0 - ACK_RETENTION_MS + 1 });
    clock.t += 10;
    expect(store.prune()).toBe(true);
    expect(store.toJSON().acks).toEqual({});
    expect(store.prune()).toBe(false);
    expect(store.firstRunAt).toBe(T0 - 100 * HOUR); // never pruned
  });

  it('(v0.2.0) session ends are kept next to the acks, survive a reload, and are dropped after 48 h', async () => {
    const p = file();
    const clock = new FakeClock(T0);
    const a = await AckStore.open({ filePath: p, now: clock.now, debounceMs: 5 });
    a.recordEnded('s1', T0 + 10);
    a.recordEnded('s1', T0 + 5); // an older end never replaces a newer one
    a.recordEnded('', T0);
    await a.flush();
    expect(read(p)).toEqual({ version: 1, firstRunAt: T0, acks: {}, ended: { s1: T0 + 10 } });
    const b = await AckStore.open({ filePath: p, now: clock.now });
    expect(b.endedAt('s1')).toBe(T0 + 10);
    expect(b.endedAt('s2')).toBeUndefined();
    clock.t = T0 + 10 + ACK_RETENTION_MS;
    expect(b.prune()).toBe(true);
    expect(b.endedAt('s1')).toBeUndefined();
    expect(b.toJSON()).toEqual({ version: 1, firstRunAt: T0, acks: {} });
  });

  it('corrupt / foreign files do not crash: treated as a first run and rewritten', async () => {
    for (const bad of ['{not json', '[]', 'null', JSON.stringify({ version: 2, firstRunAt: T0 }), JSON.stringify({ version: 1 })]) {
      const p = file();
      writeFileSync(p, bad);
      const logs: string[] = [];
      const store = await AckStore.open({ filePath: p, now: () => T0, debounceMs: 5, log: (m) => logs.push(m) });
      expect(store.firstRun, bad).toBe(true);
      expect(store.firstRunAt).toBe(T0);
      expect(logs.some((l) => /corrupt/.test(l))).toBe(true);
      await store.flush();
      expect(read(p)).toEqual({ version: 1, firstRunAt: T0, acks: {} });
    }
  });

  it('(v0.3.0) a file that exists but cannot be read is never written over: in memory for this run', async () => {
    const p = file();
    const original = JSON.stringify({ version: 1, firstRunAt: T0 - 10 * HOUR, acks: { s1: T0 - HOUR }, ended: { s2: T0 - 2 * HOUR } });
    writeFileSync(p, original);
    let reads = 0;
    const locked = async (): Promise<string> => {
      reads++;
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    };
    const logs: string[] = [];
    const store = await AckStore.open({ filePath: p, now: () => T0, debounceMs: 1, readFile: locked, retryDelaysMs: [1, 1], log: (m) => logs.push(m) });
    expect(reads).toBe(3); // tried again before giving up
    expect(store.unavailable).toBe(true);
    expect(store.loadError).toBe('EBUSY');
    expect(logs.join('\n')).not.toContain(dirname(p)); // the code only, never the path
    // works for this run: earlier turns count as seen, acknowledgements are remembered
    expect(store.isAcked('s9', T0 - 1)).toBe(true);
    store.record('s9', T0 + 5);
    store.recordEnded('s8', T0 + 6);
    expect(store.isAcked('s9', T0 + 5)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    await store.flush();
    store.flushSync();
    expect(readFileSync(p, 'utf8')).toBe(original);
    expect(readdirSync(dirname(p))).toEqual([ACKS_FILE]);
  });

  it('(v0.3.0) a read that fails once and then works loads the file as usual', async () => {
    const p = file();
    writeFileSync(p, JSON.stringify({ version: 1, firstRunAt: T0 - HOUR, acks: { s1: T0 - 1000 } }));
    let reads = 0;
    const flaky = async (path: string): Promise<string> => {
      if (reads++ === 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      return readFileSync(path, 'utf8');
    };
    const store = await AckStore.open({ filePath: p, now: () => T0, readFile: flaky, retryDelaysMs: [1], log: () => {} });
    expect(store.unavailable).toBe(false);
    expect(store.loadError).toBeUndefined();
    expect(store.firstRun).toBe(false);
    expect(store.ackAt('s1')).toBe(T0 - 1000);
  });

  it('parseAcksFile keeps only valid entries', () => {
    expect(
      parseAcksFile(JSON.stringify({ version: 1, firstRunAt: T0, acks: { ok: T0, neg: -1, str: 'x', nan: null, ['x'.repeat(600)]: T0 } }))
    ).toEqual({ version: 1, firstRunAt: T0, acks: { ok: T0 } });
    expect(parseAcksFile(JSON.stringify({ version: 1, firstRunAt: T0, acks: [] }))).toEqual({ version: 1, firstRunAt: T0, acks: {} });
  });

  it("filePath '' keeps everything in memory", async () => {
    const store = await AckStore.open({ filePath: '', now: () => T0 });
    store.record('s1', T0 + 5);
    await store.flush();
    expect(store.isAcked('s1', T0 + 5)).toBe(true);
    expect(existsSync(ACKS_FILE)).toBe(false);
  });
});

describe('AckStore.flushSync (v0.3.0)', () => {
  it('writes pending acknowledgements at once, atomically, and an older asynchronous write does not overwrite them', async () => {
    const p = file();
    const store = await AckStore.open({ filePath: p, now: () => T0, debounceMs: 60_000 });
    await store.flush(); // the first-run file
    store.record('s1', T0 - 10);
    const older = store.flush(); // asynchronous, with s1 only
    store.record('s2', T0 - 5);
    store.flushSync();
    expect(read(p)).toMatchObject({ acks: { s1: T0 - 10, s2: T0 - 5 } });
    await older;
    expect(read(p)).toMatchObject({ acks: { s1: T0 - 10, s2: T0 - 5 } });
    const dir = dirname(p);
    expect(readdirSync(dir).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('nothing pending: no write; in memory: never', async () => {
    const p = file();
    const store = await AckStore.open({ filePath: p, now: () => T0, debounceMs: 60_000 });
    await store.flush();
    const before = readFileSync(p, 'utf8');
    store.flushSync();
    expect(readFileSync(p, 'utf8')).toBe(before);
    const mem = await AckStore.open({ filePath: '', now: () => T0 });
    mem.record('x', T0);
    expect(() => mem.flushSync()).not.toThrow();
  });
});
