import { appendFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileTailer, HEAD_BYTES, TAIL_BYTES, splitLines } from '../../../src/main/core/transcript/tailer';
import { tempDir } from './helpers';

const dirs: string[] = [];
function file(name = 'a.jsonl'): string {
  const d = tempDir('ao-tail-');
  dirs.push(d);
  return join(d, name);
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const rec = (i: number, pad = 0): string => JSON.stringify({ i, pad: 'x'.repeat(pad) });

describe('splitLines', () => {
  it('splits complete lines and returns the rest; handles CRLF and blank lines', () => {
    const { lines, rest } = splitLines(Buffer.from('a\r\nb\n\nc'));
    expect(lines).toEqual(['a', 'b']);
    expect(rest.toString()).toBe('c');
  });
});

describe('FileTailer', () => {
  it('reads a small file whole and then only appended lines', async () => {
    const p = file();
    writeFileSync(p, `${rec(1)}\n${rec(2)}\n`);
    const t = new FileTailer(p);
    const r1 = await t.initialRead();
    expect(r1.lines.map((l) => JSON.parse(l).i)).toEqual([1, 2]);
    expect(r1.skipped).toBe(false);
    expect((await t.readNew()).grew).toBe(false);
    appendFileSync(p, `${rec(3)}\n`);
    const r2 = await t.readNew();
    expect(r2.lines.map((l) => JSON.parse(l).i)).toEqual([3]);
    expect(t.offset).toBe(statSync(p).size);
  });

  it('carries a partial line across appends (incl. split multi-byte characters)', async () => {
    const p = file();
    const full = JSON.stringify({ text: '你好，世界 — ünïcødé' });
    const bytes = Buffer.from(full + '\n');
    // split in the middle of a multi-byte character
    const cut = Buffer.from(full).indexOf(Buffer.from('世')) + 1;
    writeFileSync(p, `${rec(1)}\n`);
    appendFileSync(p, bytes.subarray(0, cut));
    const t = new FileTailer(p);
    const r1 = await t.initialRead();
    expect(r1.lines).toHaveLength(1);
    expect(t.pendingBytes).toBe(cut);
    appendFileSync(p, bytes.subarray(cut, cut + 3));
    const r2 = await t.readNew();
    expect(r2.lines).toEqual([]);
    expect(r2.grew).toBe(true);
    appendFileSync(p, bytes.subarray(cut + 3));
    const r3 = await t.readNew();
    expect(r3.lines).toEqual([full]);
    expect(t.pendingBytes).toBe(0);
  });

  it('accepts a final complete JSON line without a trailing newline', async () => {
    const p = file();
    writeFileSync(p, `${rec(1)}\n${rec(2)}`);
    const t = new FileTailer(p);
    expect((await t.initialRead()).lines).toHaveLength(2);
    appendFileSync(p, `\n${rec(3)}\n`);
    expect((await t.readNew()).lines.map((l) => JSON.parse(l).i)).toEqual([3]);
  });

  it('resets on truncation and on rotation (replaced file)', async () => {
    const p = file();
    writeFileSync(p, `${rec(1)}\n${rec(2)}\n${rec(3)}\n`);
    const t = new FileTailer(p);
    await t.initialRead();
    truncateSync(p, 0);
    appendFileSync(p, `${rec(9)}\n`);
    const r = await t.readNew();
    expect(r.reset).toBe(true);
    expect(r.lines.map((l) => JSON.parse(l).i)).toEqual([9]);

    // rotation: a new file (new inode) moved over the path, even if it is larger
    const other = `${p}.new`;
    writeFileSync(other, `${rec(10, 50)}\n${rec(11, 50)}\n`);
    renameSync(other, p);
    const r2 = await t.readNew();
    expect(r2.reset).toBe(true);
    expect(r2.lines.map((l) => JSON.parse(l).i)).toEqual([10, 11]);
  });

  it('reads head (64KB) + tail (512KB) of a big file and drops the partial first tail line', async () => {
    const p = file();
    const lines: string[] = [];
    // ~1.2MB of 1KB records
    for (let i = 0; i < 1200; i++) lines.push(rec(i, 1000));
    writeFileSync(p, lines.join('\n') + '\n');
    const size = statSync(p).size;
    expect(size).toBeGreaterThan(HEAD_BYTES + TAIL_BYTES);
    const t = new FileTailer(p);
    const r = await t.initialRead();
    expect(r.skipped).toBe(true);
    const ids = r.lines.map((l) => (JSON.parse(l) as { i: number }).i);
    // every returned line is complete JSON
    expect(ids.every((n) => Number.isInteger(n))).toBe(true);
    const headCount = ids.findIndex((n, k) => k > 0 && n !== (ids[k - 1] ?? -1) + 1);
    expect(headCount).toBeGreaterThan(50);
    expect(ids.slice(0, headCount)).toEqual([...Array(headCount).keys()]);
    const tail = ids.slice(headCount);
    expect(tail.at(-1)).toBe(1199);
    expect(tail.length).toBeGreaterThan(400);
    expect(tail.length).toBeLessThan(520);
    // contiguous tail
    expect(tail.every((n, k) => k === 0 || n === (tail[k - 1] ?? 0) + 1)).toBe(true);
    expect(t.offset).toBe(size);
    appendFileSync(p, `${rec(1200)}\n`);
    expect((await t.readNew()).lines.map((l) => JSON.parse(l).i)).toEqual([1200]);
  });

  it('reads a file of exactly head+tail bytes whole', async () => {
    const p = file();
    const target = HEAD_BYTES + TAIL_BYTES;
    const lineLen = 1024;
    const count = Math.floor(target / lineLen);
    const body = Array.from({ length: count }, (_, i) => rec(i, lineLen - rec(i, 0).length - 1)).join('\n') + '\n';
    writeFileSync(p, body);
    expect(statSync(p).size).toBeLessThanOrEqual(target);
    const r = await new FileTailer(p).initialRead();
    expect(r.skipped).toBe(false);
    expect(r.lines).toHaveLength(count);
  });

  it('consumes huge appends in bounded slices', async () => {
    const p = file();
    writeFileSync(p, '');
    const t = new FileTailer(p, { maxReadBytes: 1024 * 1024 });
    await t.initialRead();
    const big = Array.from({ length: 3000 }, (_, i) => rec(i, 1000)).join('\n') + '\n'; // ~3MB
    appendFileSync(p, big);
    const got: number[] = [];
    let rounds = 0;
    for (;;) {
      const r = await t.readNew();
      rounds++;
      for (const l of r.lines) got.push((JSON.parse(l) as { i: number }).i);
      if (!r.more) break;
    }
    expect(rounds).toBeGreaterThanOrEqual(3);
    expect(got).toEqual([...Array(3000).keys()]);
  });
});
