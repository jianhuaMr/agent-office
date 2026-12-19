/**
 * (WP10) Candidates verified on disk (docs/OFFICE.md §2.4): exists, regular file, modified during
 * the turn (minus 2 s); priority then recency; <= 20 items; 1 s timeout. Synthetic temp dirs.
 */
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeliveryCandidate } from '../../../src/main/core/delivery/candidates';
import {
  MAX_CONCURRENT_STATS,
  MAX_ITEMS,
  isRemotePath,
  resolveCandidate,
  blockedRoots,
  blockingRootOf,
  statQueueSize,
  verifyCandidates,
  verifyCandidatesDetailed
} from '../../../src/main/core/delivery/verify';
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

/** wait for stats of earlier tests (late answers after a timeout) to leave the process-wide limiter */
async function idleLimiter(): Promise<void> {
  for (let i = 0; i < 100 && statQueueSize().inFlight > 0; i++) await new Promise((r) => setTimeout(r, 10));
}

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

  it('(WP10) network, device and drive-less paths are never resolved (no SMB / autofs lookups)', () => {
    const remote = [
      '\\\\files.example.net\\share\\报表.xlsx',
      '//files.example.net/share/r.docx',
      '\\\\?\\C:\\x\\r.pdf',
      '\\\\.\\PhysicalDrive0',
      '/net/files.example.net/r.pdf',
      'file://files.example.net/r.pdf'
    ];
    for (const p of remote) {
      expect(isRemotePath(p), p).toBe(true);
      expect(resolveCandidate(p, 'C:\\work', '', 'win32'), p).toBeUndefined();
      expect(resolveCandidate(p, '/work', '/home/u', 'linux'), p).toBeUndefined();
      expect(resolveCandidate(p, '/work', '/home/u', 'darwin'), p).toBeUndefined();
    }
    // relative to a session that itself runs on a share
    expect(resolveCandidate('r.pdf', '\\\\files.example.net\\share', '', 'win32')).toBeUndefined();
    expect(resolveCandidate('r.pdf', '//files.example.net/share', '', 'linux')).toBeUndefined();
    // "\\x.pdf" on Windows is relative to the current drive: a guess
    expect(resolveCandidate('\\x.pdf', 'C:\\work', '', 'win32')).toBeUndefined();
    expect(resolveCandidate('/network/r.pdf', '/work', '', 'linux')).toBe('/network/r.pdf');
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
        ? new Promise<never>((_, reject) => setTimeout(() => reject(new Error('late')), 300)) // answers too late
        : Promise.resolve({ isFile: () => true, mtimeMs: 2_000 });
    const t0 = Date.now();
    const items = await verifyCandidates(
      { candidates: [c('/w/slow.xlsx'), c('/w/fast.md')], cwd: '/w', turnStartedAt: 1_000 },
      { stat, timeoutMs: 50, platform: 'linux' }
    );
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(items).toEqual([{ path: '/w/fast.md', name: 'fast.md', kind: 'doc' }]);
  });

  it('(WP10) a file modified after the turn ended (a later turn, a future mtime) is not this turn’s', async () => {
    const dir = workDir();
    const start = Date.now() - 3_600_000;
    const end = start + 60_000;
    file(dir, 'during.xlsx', start + 30_000);
    file(dir, 'edge.md', end + 1_500); // within the slack
    file(dir, 'later.csv', end + 600_000); // rewritten by a later turn
    file(dir, 'future.pdf', Date.now() + 86_400_000); // unzip / clock skew
    const items = await verifyCandidates({
      candidates: [c('during.xlsx'), c('edge.md'), c('later.csv'), c('future.pdf')],
      cwd: dir,
      turnStartedAt: start,
      turnEndedAt: end
    });
    expect(items.map((i) => i.name)).toEqual(['during.xlsx', 'edge.md']);
  });

  it('(WP10) a symbolic link is never a deliverable, whatever it points to', async () => {
    const dir = workDir();
    file(dir, 'payload.command');
    symlinkSync(join(dir, 'payload.command'), join(dir, 'report.pdf'));
    file(dir, 'real.pdf');
    const items = await verifyCandidates({ candidates: [c('report.pdf'), c('real.pdf')], cwd: dir, turnStartedAt: Date.now() - 60_000 });
    expect(items.map((i) => i.name)).toEqual(['real.pdf']);
  });

  it('(WP10) remote paths are never stat’ed; at most MAX_CONCURRENT_STATS checks run at once', async () => {
    await idleLimiter();
    const seen: string[] = [];
    let running = 0;
    let peak = 0;
    const stat = async (p: string) => {
      seen.push(p);
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return { isFile: () => true, mtimeMs: 2_000 };
    };
    const local = Array.from({ length: 12 }, (_, i) => c(`/w/${i}.md`));
    const items = await verifyCandidates(
      { candidates: [c('//files.example.net/s/r.docx'), c('/net/h/r.pdf'), ...local], cwd: '/w', turnStartedAt: 1_000 },
      { stat, platform: 'linux' }
    );
    expect(items).toHaveLength(12);
    expect(seen.some((p) => p.includes('example') || p.startsWith('/net'))).toBe(false);
    expect(peak).toBeLessThanOrEqual(MAX_CONCURRENT_STATS);
    expect(statQueueSize()).toEqual({ inFlight: 0, waiting: 0 });
  });

  it('(WP10) checks still queued when a request times out are never started', async () => {
    await idleLimiter();
    const seen: string[] = [];
    const stat = (p: string) => {
      seen.push(p);
      return new Promise<{ isFile(): boolean; mtimeMs: number }>((r) => setTimeout(() => r({ isFile: () => true, mtimeMs: 2_000 }), 100));
    };
    const cands = Array.from({ length: 10 }, (_, i) => c(`/w/${i}.md`));
    await verifyCandidates({ candidates: cands, cwd: '/w', turnStartedAt: 1_000 }, { stat, platform: 'linux', timeoutMs: 20 });
    await new Promise((r) => setTimeout(r, 250));
    expect(seen.length).toBe(MAX_CONCURRENT_STATS);
    expect(statQueueSize()).toEqual({ inFlight: 0, waiting: 0 });
  });

  it('never rejects: stat errors mean no item', async () => {
    const stat = () => Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    await expect(verifyCandidates({ candidates: [c('/w/a.md')], cwd: '/w', turnStartedAt: 0 }, { stat, platform: 'linux' })).resolves.toEqual([]);
    await expect(verifyCandidates({ candidates: [], cwd: '/w', turnStartedAt: 0 })).resolves.toEqual([]);
  });

  it('a refused check (EPERM / EACCES) is "could not be checked", a missing file is not', async () => {
    await idleLimiter();
    const err = (code: string) => Object.assign(new Error(code), { code });
    const stat = async (p: string) => {
      if (p.includes('/Documents/')) throw err('EPERM');
      if (p.includes('/Desktop/')) throw err('EACCES');
      if (p.endsWith('gone.md')) throw err('ENOENT');
      if (p.endsWith('notdir.md')) throw err('ENOTDIR');
      return { isFile: () => true, mtimeMs: 2_000 };
    };
    const res = await verifyCandidatesDetailed(
      {
        candidates: [c('/Users/u/Documents/报表.xlsx'), c('/Users/u/Desktop/a b.docx'), c('/w/gone.md'), c('/w/f/notdir.md'), c('/w/ok.md')],
        cwd: '/w',
        turnStartedAt: 1_000
      },
      { stat, platform: 'darwin', homeDir: '/Users/u' }
    );
    expect(res.items.map((i) => i.name)).toEqual(['ok.md']);
    expect(res.unchecked.sort()).toEqual(['/Users/u/Desktop/a b.docx', '/Users/u/Documents/报表.xlsx']);
  });

  it('a check still unanswered at the timeout is "could not be checked"; its folder is not stat’ed again until it answers', async () => {
    await idleLimiter();
    const seen: string[] = [];
    let answer: (() => void) | undefined;
    const stat = (p: string) => {
      seen.push(p);
      if (p.startsWith('/Users/u/Documents/')) {
        // e.g. the system permission prompt is open: the call blocks until it is answered
        return new Promise<never>((_, reject) => {
          answer = () => reject(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
        });
      }
      return Promise.resolve({ isFile: () => true, mtimeMs: 2_000 });
    };
    const opts = { stat, platform: 'darwin' as const, homeDir: '/Users/u', timeoutMs: 30 };
    const first = await verifyCandidatesDetailed({ candidates: [c('/Users/u/Documents/a.xlsx'), c('/w/ok.md')], cwd: '/w', turnStartedAt: 1_000 }, opts);
    expect(first).toEqual({ items: [{ path: '/w/ok.md', name: 'ok.md', kind: 'doc' }], unchecked: ['/Users/u/Documents/a.xlsx'] });
    await new Promise((r) => setTimeout(r, 40));
    expect(blockedRoots()).toEqual(['/Users/u/Documents']);
    // the next turn: nothing under the blocked folder is stat'ed, the rest is
    const second = await verifyCandidatesDetailed(
      { candidates: [c('/Users/u/Documents/b.docx'), c('/Users/u/Documents/sub/c.pdf'), c('/w/ok.md')], cwd: '/w', turnStartedAt: 1_000 },
      opts
    );
    expect(second.items.map((i) => i.name)).toEqual(['ok.md']);
    expect(second.unchecked.sort()).toEqual(['/Users/u/Documents/b.docx', '/Users/u/Documents/sub/c.pdf']);
    expect(seen.filter((p) => p.startsWith('/Users/u/Documents/'))).toEqual(['/Users/u/Documents/a.xlsx']);
    // answered at last: the folder is checked again
    answer?.();
    await idleLimiter();
    await new Promise((r) => setTimeout(r, 0));
    expect(blockedRoots()).toEqual([]);
  });

  it('blockingRootOf: the first folder below home (iCloud Drive as a whole), a mounted volume, else the first folder', () => {
    expect(blockingRootOf('/Users/u/Documents/x/y.pdf', '/Users/u', 'darwin')).toBe('/Users/u/Documents');
    expect(blockingRootOf('/Users/u/Library/Mobile Documents/com~apple~CloudDocs/r.xlsx', '/Users/u', 'darwin')).toBe('/Users/u/Library/Mobile Documents');
    expect(blockingRootOf('/Users/u/r.xlsx', '/Users/u', 'darwin')).toBe('/Users/u');
    expect(blockingRootOf('/Volumes/Backup/r.xlsx', '/Users/u', 'darwin')).toBe('/Volumes/Backup');
    expect(blockingRootOf('/work/demo/r.xlsx', '/Users/u', 'linux')).toBe('/work');
    expect(blockingRootOf('D:\\Work\\r.xlsx', 'C:\\Users\\u', 'win32')).toBe('D:\\Work');
  });
});
