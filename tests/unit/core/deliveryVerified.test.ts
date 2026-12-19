/**
 * (WP10) Deliveries verified on disk through the registry (docs/OFFICE.md §2.4): kind, items and
 * the full reply; published once, after verification; demo agents unverified. Synthetic temp
 * dirs and events only.
 */
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRef, NormalizedEvent, NormalizedEventBody } from '@shared/events';
import type { DeliveryItem } from '@shared/delivery';
import { openDelivery, type DeliveryOpenDeps } from '../../../src/main/core/delivery/open';
import { blockedRoots, verifyCandidates } from '../../../src/main/core/delivery/verify';
import type { DeliveryVerifier } from '../../../src/main/core/model/identity';
import { AgentRegistry, DELIVERY_TEXT_MAX, SEEN_DELIVERY_OPEN_MS } from '../../../src/main/core/model/registry';
import { FakeClock, tempDir, waitFor } from './helpers';

const SEC = 1000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(): string {
  const d = tempDir('ao-deliv-');
  dirs.push(d);
  return d;
}

function file(dir: string, rel: string, mtimeMs?: number): string {
  const p = join(dir, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, 'placeholder');
  if (mtimeMs !== undefined) utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
  return p;
}

function setup(opts: { verifier?: DeliveryVerifier; loaded?: boolean; start?: number } = {}) {
  const clock = new FakeClock(opts.start ?? Date.now());
  const reg = new AgentRegistry({
    now: clock.now,
    locale: 'en',
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
    verifyDelivery: opts.verifier ?? ((req) => verifyCandidates(req, { homeDir: '/nonexistent-home' }))
  });
  if (opts.loaded !== false) reg.finishInitialLoad();
  const send = (body: NormalizedEventBody, o: { session?: string; at?: number; historical?: boolean; source?: NormalizedEvent['source'] } = {}): void => {
    const ref: AgentRef = { sessionId: o.session ?? 's1' };
    const e = { ...body, ref, at: o.at ?? clock.t, source: o.source ?? 'transcript' } as NormalizedEvent;
    if (o.historical) e.historical = true;
    reg.ingest(e);
  };
  let n = 0;
  const tool = (name: string, input: unknown, end: { isError?: boolean; denied?: boolean } = {}, o: { session?: string; at?: number; historical?: boolean; source?: NormalizedEvent['source'] } = {}): void => {
    const id = `t${++n}`;
    send({ type: 'tool.start', toolUseId: id, name, input }, o);
    send({ type: 'tool.end', toolUseId: id, isError: !!end.isError || !!end.denied, ...(end.denied ? { denied: true } : {}) }, o);
  };
  const get = (id = 's1') => reg.get(id)!;
  const settled = async (id = 's1') => {
    await reg.whenSettled();
    return get(id).delivery;
  };
  return { clock, reg, send, tool, get, settled };
}

const items = (...xs: [string, DeliveryItem['kind']][]) => xs.map(([path, kind]) => ({ path, name: path.split(/[\\/]/).pop()!, kind }));

describe('(WP10) the delivery just acknowledged stays openable', () => {
  const R1 = '/work/demo-finance/report-1.xlsx';
  const R2 = '/work/demo-finance/report-2.xlsx';

  function opener(s: ReturnType<typeof setup>) {
    const opened: string[] = [];
    const d: DeliveryOpenDeps = {
      agentDelivery: (id) => s.reg.deliveryFiles(id),
      staffHistory: () => undefined, // no person bound (or one without this file in its history)
      lstat: async () => ({ isFile: () => true, isSymbolicLink: () => false }),
      realpath: async (p) => p,
      open: async (p) => {
        opened.push(p);
      },
      reveal: () => {}
    };
    return { opened, open: (ref: { agentId: string; staffId?: string }, path: string) => openDelivery(ref, path, 'open', d) };
  }

  async function deliver(s: ReturnType<typeof setup>, text: string, path: string) {
    s.send({ type: 'user.prompt', text });
    s.tool('Write', { file_path: path });
    s.send({ type: 'assistant.text', text: 'Done.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    return (await s.settled())!;
  }

  it('after acknowledging, its files open by {agentId} and {agentId, staffId}, until a newer delivery', async () => {
    let next = [R1];
    const s = setup({ verifier: async () => next.map((path) => ({ path, name: path.split(/[\\/]/).pop()!, kind: 'sheet' as const })) });
    const o = opener(s);
    const d1 = await deliver(s, 'one', R1);
    expect(d1.items?.map((i) => i.path)).toEqual([R1]);
    expect(s.reg.acknowledge('s1', d1.at)).toEqual(['s1']);
    expect(s.get().delivery).toBeUndefined();
    await o.open({ agentId: 's1' }, R1);
    await o.open({ agentId: 's1', staffId: 'someone' }, R1);
    expect(o.opened).toEqual([R1, R1]);
    await expect(o.open({ agentId: 's1' }, '/work/demo-finance/other.xlsx')).rejects.toThrow(/^delivery:not-allowed/);
    await expect(o.open({ agentId: 's2' }, R1)).rejects.toThrow(/^delivery:not-allowed/);
    // a newer delivery: only its own files now
    next = [R2];
    s.clock.advance(SEC);
    await deliver(s, 'two', R2);
    await o.open({ agentId: 's1' }, R2);
    await expect(o.open({ agentId: 's1' }, R1)).rejects.toThrow(/^delivery:not-allowed/);
  });

  it('after acknowledging, its files open for 12 hours', async () => {
    const s = setup({ verifier: async () => [{ path: R1, name: 'report-1.xlsx', kind: 'sheet' }] });
    const o = opener(s);
    const d1 = await deliver(s, 'one', R1);
    s.reg.acknowledge('s1', d1.at);
    s.clock.advance(SEEN_DELIVERY_OPEN_MS - 1);
    await o.open({ agentId: 's1' }, R1);
    s.clock.advance(1);
    await expect(o.open({ agentId: 's1' }, R1)).rejects.toThrow(/^delivery:not-allowed/);
    await expect(o.open({ agentId: 's1', staffId: 'someone' }, R1)).rejects.toThrow(/^delivery:not-allowed/);
    expect(o.opened).toEqual([R1]);
  });
});

describe('verified deliveries', () => {
  it('a successful Write → doc, with the verified path; the reply is kept in full', async () => {
    const dir = project();
    const s = setup();
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'write the notes' });
    const notes = file(dir, 'notes/会议纪要.md');
    s.tool('Write', { file_path: notes });
    const reply = 'Wrote `notes/会议纪要.md`.\n' + 'x'.repeat(5000);
    s.send({ type: 'assistant.text', text: reply });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get().delivery).toBeUndefined(); // not published before it is verified
    const d = await s.settled();
    expect(d).toMatchObject({ kind: 'doc', items: items([notes, 'doc']), files: ['会议纪要.md'], edits: 1 });
    expect(d?.text).toHaveLength(DELIVERY_TEXT_MAX);
  });

  it('a refused or failed Write is not a deliverable', async () => {
    const dir = project();
    const s = setup();
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'q' });
    const a = file(dir, 'a.xlsx'); // even if the file happens to exist
    const b = file(dir, 'b.docx');
    s.tool('Write', { file_path: a }, { denied: true });
    s.tool('Write', { file_path: b }, { isError: true });
    s.send({ type: 'assistant.text', text: 'I could not write the files.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    const d = await s.settled();
    expect(d?.kind).toBe('note');
    expect(d?.items).toBeUndefined();
  });

  it('Bash `python gen.py --out 报表.xlsx`, file present and fresh → sheet', async () => {
    const dir = project();
    const s = setup();
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'make the report' });
    file(dir, 'gen.py', Date.now() - 3_600_000);
    const out = file(dir, '报表.xlsx');
    s.tool('Bash', { command: 'python gen.py --out 报表.xlsx' });
    s.send({ type: 'assistant.text', text: 'Done.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(await s.settled()).toMatchObject({ kind: 'sheet', items: items([out, 'sheet']), commands: 1 });
  });

  it('a failed command does not count its paths', async () => {
    const dir = project();
    const s = setup();
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'q' });
    file(dir, 'out.csv');
    s.tool('Bash', { command: 'python gen.py > out.csv' }, { isError: true });
    s.send({ type: 'assistant.text', text: 'It failed.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect((await s.settled())?.kind).toBe('note');
  });

  it('a reply naming an old file (modified before the turn) does not count; a fresh one does', async () => {
    const dir = project();
    const s = setup();
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'q' });
    file(dir, 'last-year.pdf', Date.now() - 86_400_000);
    const fresh = file(dir, 'summary.pdf');
    s.send({ type: 'assistant.text', text: 'Compared with last-year.pdf, see [the summary](summary.pdf) and missing.docx.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(await s.settled()).toMatchObject({ kind: 'doc', items: items([fresh, 'doc']) });
  });

  it('only a text answer → note', async () => {
    const s = setup();
    s.send({ type: 'session.meta', cwd: project() });
    s.send({ type: 'user.prompt', text: 'what is 2 + 2?' });
    s.send({ type: 'assistant.text', text: '4' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    const d = await s.settled();
    expect(d).toMatchObject({ kind: 'note', text: '4', summary: '4' });
    expect(d?.items).toBeUndefined();
  });

  it('mixed kinds: the desk shows the primary kind (sheet > doc > slides > image > code)', async () => {
    const dir = project();
    const s = setup();
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'q' });
    const code = file(dir, 'gen.py');
    const chart = file(dir, 'chart.png');
    const sheet = file(dir, 'data.csv');
    s.tool('Write', { file_path: code });
    s.tool('Bash', { command: 'python gen.py && ls' });
    s.send({ type: 'assistant.text', text: 'Created `chart.png` and `data.csv`.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(await s.settled()).toMatchObject({ kind: 'sheet', items: items([sheet, 'sheet'], [chart, 'image'], [code, 'code']) });
  });

  it('a verification that hangs is cut at the timeout and published with what was verified', async () => {
    const dir = project();
    const ok = file(dir, 'ok.md');
    // hangs until the end of the test (a stat still hanging blocks its folder process-wide, and
    // the other tests use the same temp folder)
    let answer: (() => void) | undefined;
    const hang = new Promise<never>((_, reject) => (answer = () => reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))));
    const stat = (p: string) => (p.endsWith('hang.xlsx') ? hang : import('node:fs/promises').then((m) => m.stat(p)));
    const s = setup({ verifier: (req) => verifyCandidates(req, { stat, timeoutMs: 40 }) });
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'q' });
    s.tool('Write', { file_path: join(dir, 'hang.xlsx') });
    s.tool('Write', { file_path: ok });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(await s.settled()).toMatchObject({ kind: 'doc', items: items([ok, 'doc']) });
    answer?.();
    await waitFor(() => blockedRoots().length === 0);
  });

  it('a new prompt before the verification finished: the old result is not shown', async () => {
    const dir = project();
    let release: ((v: DeliveryItem[]) => void) | undefined;
    let calls = 0;
    const s = setup({
      verifier: () => {
        calls++;
        return new Promise((r) => (release = r));
      }
    });
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'q' });
    s.tool('Write', { file_path: file(dir, 'a.md') });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    await waitFor(() => release !== undefined); // the first verification is running
    s.send({ type: 'user.prompt', text: 'r' });
    s.tool('Write', { file_path: file(dir, 'b.md') });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    s.clock.advance(SEC);
    s.send({ type: 'user.prompt', text: 'next' });
    release!(items([join(dir, 'a.md'), 'doc']));
    expect(await s.settled()).toBeUndefined();
    expect(s.get().status).toBe('working');
    // (WP10) the second turn was superseded while it waited in line: never verified
    expect(calls).toBe(1);
  });

  it('(WP10) history replay verifies only what is used: the latest turn per agent, nothing superseded', async () => {
    const dir = project();
    const start = Date.now();
    const seen: number[] = [];
    const s = setup({
      loaded: false,
      start,
      verifier: async (req) => {
        seen.push(req.turnEndedAt ?? -1);
        return [];
      }
    });
    for (let i = 0; i < 20; i++) {
      const h = { historical: true, at: start - (60 - i) * 60 * SEC };
      if (i === 0) s.send({ type: 'session.meta', cwd: dir }, h);
      s.send({ type: 'user.prompt', text: `q${i}` }, h);
      s.tool('Write', { file_path: join(dir, `${i}.md`) }, {}, h);
      s.send({ type: 'assistant.text', text: `done ${i}` }, h);
      s.send({ type: 'turn.end', reason: 'end_turn' }, h);
    }
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual([]); // nothing verified while the replay runs
    s.reg.finishInitialLoad();
    expect((await s.settled())?.text).toBe('done 19');
    expect(seen).toEqual([start - 41 * 60 * SEC]);
  });

  it('(WP10) replayed turns not yet recorded by the staff directory are verified for the record, in order', async () => {
    const dir = project();
    const start = Date.now();
    const seen: number[] = [];
    const done: { endedAt: number; kind: string }[] = [];
    const clock = new FakeClock(start);
    const reg = new AgentRegistry({
      now: clock.now,
      locale: 'en',
      timers: { setTimeout: () => 0, clearTimeout: () => {} },
      verifyDelivery: async (req) => {
        seen.push(req.turnEndedAt ?? -1);
        return [];
      },
      staff: {
        identify: () => undefined,
        activity: () => {},
        wantsTurn: (_id, endedAt) => endedAt >= start - 3 * 60 * 60 * SEC, // the last 3 turns are new
        turnDone: (o) => void done.push({ endedAt: o.endedAt, kind: o.deliveryKind })
      }
    });
    const send = (body: NormalizedEventBody, at: number): void =>
      reg.ingest({ ...body, ref: { sessionId: 's1' }, at, source: 'transcript', historical: true } as NormalizedEvent);
    const ends: number[] = [];
    for (let i = 0; i < 6; i++) {
      const at = start - (6 - i) * 60 * 60 * SEC;
      if (i === 0) send({ type: 'session.meta', cwd: dir }, at - SEC);
      send({ type: 'user.prompt', text: `q${i}` }, at - SEC);
      send({ type: 'assistant.text', text: `see \`r${i}.md\`` }, at);
      send({ type: 'turn.end', reason: 'end_turn' }, at);
      ends.push(at);
    }
    reg.finishInitialLoad();
    await reg.whenSettled();
    expect(seen).toEqual(ends.slice(3));
    expect(done.map((d) => d.endedAt)).toEqual(ends.slice(3));
  });

  it('history replay verifies too: a file that is gone now does not count', async () => {
    const dir = project();
    const start = Date.now();
    const s = setup({ loaded: false, start });
    const h = { historical: true, at: start - 60 * SEC };
    s.send({ type: 'session.meta', cwd: dir }, h);
    s.send({ type: 'user.prompt', text: 'q' }, h);
    s.tool('Write', { file_path: join(dir, 'deleted.xlsx') }, {}, h);
    const kept = file(dir, 'kept.docx', start - 45 * SEC);
    s.tool('Write', { file_path: kept }, {}, h);
    s.send({ type: 'assistant.text', text: 'Done.' }, h);
    s.send({ type: 'turn.end', reason: 'end_turn' }, { historical: true, at: start - 30 * SEC });
    s.reg.finishInitialLoad();
    expect(await s.settled()).toMatchObject({ kind: 'doc', items: items([kept, 'doc']) });
  });

  it('a pending verification keeps the agent in the office like a delivery', async () => {
    const dir = project();
    let release: ((v: DeliveryItem[]) => void) | undefined;
    const start = Date.now();
    const s = setup({ loaded: false, start, verifier: () => new Promise((r) => (release = r)) });
    const h = { historical: true, at: start - 2 * 3_600_000 };
    s.send({ type: 'session.meta', cwd: dir }, h);
    s.send({ type: 'user.prompt', text: 'q' }, h);
    s.tool('Write', { file_path: join(dir, 'a.md') }, {}, h);
    s.send({ type: 'assistant.text', text: 'Done.' }, h);
    s.send({ type: 'turn.end', reason: 'end_turn' }, h);
    s.reg.finishInitialLoad(); // 2 h without activity: would leave without the delivery
    expect(s.get().status).not.toBe('offline');
    await waitFor(() => release !== undefined);
    release!([]);
    expect((await s.settled())?.kind).toBe('note');
  });

  it('demo agents are not verified: their files are demo:// paths', async () => {
    const s = setup({
      verifier: () => {
        throw new Error('must not verify demo agents');
      }
    });
    const o = { session: 'demo-1', source: 'demo' as const };
    s.send({ type: 'session.meta', cwd: '/work/finance-reports' }, o);
    s.send({ type: 'user.prompt', text: 'q' }, o);
    s.tool('Write', { file_path: '/work/finance-reports/12月对账表.xlsx' }, {}, o);
    s.send({ type: 'assistant.text', text: 'Done.' }, o);
    s.send({ type: 'turn.end', reason: 'end_turn' }, o);
    expect(s.get('demo-1').delivery).toMatchObject({
      kind: 'sheet',
      items: [{ path: 'demo://finance-reports/12月对账表.xlsx', name: '12月对账表.xlsx', kind: 'sheet' }]
    });
  });

  it('a late reply re-verifies the delivery that is still on the desk', async () => {
    const dir = project();
    const s = setup();
    s.send({ type: 'session.meta', cwd: dir });
    s.send({ type: 'user.prompt', text: 'q' });
    const out = file(dir, 'out.xlsx');
    s.clock.advance(5 * SEC);
    s.tool('Bash', { command: 'python - <<EOF\nprint(1)\nEOF' });
    const endedAt = s.clock.t;
    s.send({ type: 'turn.end', reason: 'stop_hook' }, { source: 'hook' });
    // no reply yet, no file named: a command alone is not a delivery
    expect(await s.settled()).toBeUndefined();
    s.send({ type: 'assistant.text', text: 'Saved `out.xlsx`.' }, { at: endedAt - 50 });
    expect(await s.settled()).toMatchObject({ at: endedAt, kind: 'sheet', items: items([out, 'sheet']), summary: 'Saved `out.xlsx`.' });
    // a later block of the same reply names one more file: the delivery on the desk is rebuilt
    const chart = file(dir, 'chart.png');
    s.send({ type: 'assistant.text', text: 'Saved `out.xlsx` and `chart.png`.' }, { at: endedAt - 10 });
    expect(await s.settled()).toMatchObject({ at: endedAt, kind: 'sheet', items: items([out, 'sheet'], [chart, 'image']) });
    // once seen, a revision does not put it back
    s.reg.acknowledge('s1');
    s.send({ type: 'assistant.text', text: 'Saved everything.' }, { at: endedAt - 5 });
    expect(await s.settled()).toBeUndefined();
  });
});
