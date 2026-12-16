/**
 * (WP10) Candidates verified on disk (docs/OFFICE.md §2.4): exists, regular file, modified during
 * the turn (minus 2 s); priority then recency; <= 20 items; 1 s timeout. Synthetic temp dirs.
 */
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeliveryCandidate } from '../../../src/main/core/delivery/candidates';
import { MAX_ITEMS, resolveCandidate, verifyCandidates } from '../../../src/main/core/delivery/verify';
import { tempDir } from './helpers';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function workDir(): string {
  const d = tempDir('ao-verify-');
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

const c = (path: string, source: 1 | 2 | 3 = 1, at = 0): DeliveryCandidate => ({ path, source, at });

describe('resolveCandidate', () => {
  it('relative to the cwd, ~/ to home, absolute as is; nothing without a usable base', () => {
    expect(resolveCandidate('out/a.xlsx', '/work/demo-finance', '/home/u', 'linux')).toBe('/work/demo-finance/out/a.xlsx');
    expect(resolveCandidate('../b.csv', '/work/demo-finance', '/home/u', 'linux')).toBe('/work/b.csv');
    expect(resolveCandidate('~/Desktop/c.pdf', '/work', '/home/u', 'linux')).toBe('/home/u/Desktop/c.pdf');
    expect(resolveCandidate('/abs/d.md', '', '', 'linux')).toBe('/abs/d.md');
    expect(resolveCandidate('rel.md', '', '/home/u', 'linux')).toBeUndefined();
    expect(resolveCandidate('~/x.md', '/work', '', 'linux')).toBeUndefined();
    expect(resolveCandidate('out\\a.xlsx', 'C:\\work\\fin', '', 'win32')).toBe('C:\\work\\fin\\out\\a.xlsx');
  });
});

describe('verifyCandidates', () => {
  it('keeps regular files modified during the turn; drops old, missing and directories', async () => {
    const dir = workDir();
    const start = Date.now() - 60_000;
    file(dir, '报表.xlsx'); // now
    file(dir, 'old.pdf', start - 3_600_000); // before the turn
    file(dir, 'edge.md', start - 1_500); // within the 2 s slack
    mkdirSync(join(dir, 'folder.pdf'));
    const items = await verifyCandidates({
      candidates: [c('报表.xlsx'), c('old.pdf', 3), c('edge.md', 2), c('missing.docx'), c('folder.pdf')],
      cwd: dir,
      turnStartedAt: start
    });
    expect(items).toEqual([
      { path: join(dir, '报表.xlsx'), name: '报表.xlsx', kind: 'sheet' },
      { path: join(dir, 'edge.md'), name: 'edge.md', kind: 'doc' }
    ]);
  });

  it('sorts by desk priority then recency, dedupes the same file, caps at 20', async () => {
    const dir = workDir();
    const now = Date.now();
    file(dir, 'a.ts', now - 1000);
    file(dir, 'b.png', now - 2000);
    file(dir, 'c.docx', now - 3000);
    file(dir, 'd.docx', now - 500);
    file(dir, 'e.csv', now - 4000);
    const items = await verifyCandidates({
      candidates: [c('a.ts'), c('b.png'), c('c.docx'), c(join(dir, 'c.docx')), c('d.docx'), c('e.csv')],
      cwd: dir,
      turnStartedAt: now - 10_000
    });
    expect(items.map((i) => i.name)).toEqual(['e.csv', 'd.docx', 'c.docx', 'b.png', 'a.ts']);

    const many = Array.from({ length: 30 }, (_, i) => file(dir, `m/${i}.md`));
    const capped = await verifyCandidates({ candidates: many.map((p) => c(p)), cwd: dir, turnStartedAt: now - 10_000 });
    expect(capped).toHaveLength(MAX_ITEMS);
  });

  it('gives up after the timeout with what was verified so far', async () => {
    const stat = (p: string) =>
      p.endsWith('slow.xlsx')
        ? new Promise<never>(() => {}) // never answers
        : Promise.resolve({ isFile: () => true, mtimeMs: 2_000 });
    const t0 = Date.now();
    const items = await verifyCandidates(
      { candidates: [c('/w/slow.xlsx'), c('/w/fast.md')], cwd: '/w', turnStartedAt: 1_000 },
      { stat, timeoutMs: 50, platform: 'linux' }
    );
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(items).toEqual([{ path: '/w/fast.md', name: 'fast.md', kind: 'doc' }]);
  });

  it('never rejects: stat errors mean no item', async () => {
    const stat = () => Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    await expect(verifyCandidates({ candidates: [c('/w/a.md')], cwd: '/w', turnStartedAt: 0 }, { stat, platform: 'linux' })).resolves.toEqual([]);
    await expect(verifyCandidates({ candidates: [], cwd: '/w', turnStartedAt: 0 })).resolves.toEqual([]);
  });
});
