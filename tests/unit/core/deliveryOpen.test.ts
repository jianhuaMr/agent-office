/**
 * (WP10) `delivery:open` checks (docs/OFFICE.md §2.5): only verified paths of that delivery /
 * that person's history; `open` only for safe types; gone files; demo data. Synthetic data.
 */
import { describe, expect, it } from 'vitest';
import type { DeliveryItem } from '@shared/delivery';
import { openDelivery, type DeliveryOpenDeps } from '../../../src/main/core/delivery/open';

const item = (path: string, kind: DeliveryItem['kind']): DeliveryItem => ({ path, name: path.split('/').pop()!, kind });

function deps(over: Partial<DeliveryOpenDeps> = {}) {
  const calls: string[] = [];
  const existing = new Set(['/work/demo-finance/报表.xlsx', '/work/demo-finance/gen.py', '/work/demo-finance/old.pdf', '/elsewhere/run.command']);
  const links = new Set<string>();
  const real = new Map<string, string>();
  const d: DeliveryOpenDeps = {
    agentDelivery: (id) =>
      id === 'a1'
        ? { items: [item('/work/demo-finance/报表.xlsx', 'sheet'), item('/work/demo-finance/gen.py', 'code')], demo: false }
        : id === 'demo-1'
          ? { items: [item('/work/demo/x.md', 'doc')], demo: true }
          : undefined,
    staffHistory: (id) => (id === 's1' ? { items: [item('/work/demo-finance/old.pdf', 'doc'), item('/work/demo-finance/gone.docx', 'doc')], demo: false } : undefined),
    lstat: async (p) => {
      calls.push(`lstat ${p}`);
      if (links.has(p)) return { isFile: () => false, isSymbolicLink: () => true };
      if (!existing.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { isFile: () => true, isSymbolicLink: () => false };
    },
    realpath: async (p) => real.get(p) ?? p,
    open: async (p) => {
      calls.push(`open ${p}`);
    },
    reveal: (p) => {
      calls.push(`reveal ${p}`);
    },
    ...over
  };
  const fsCalls = (): string[] => calls.filter((c) => !c.startsWith('lstat '));
  return { d, calls, links, real, existing, fsCalls };
}

describe('openDelivery', () => {
  it('opens a verified sheet of the current delivery and reveals a script', async () => {
    const { d, fsCalls } = deps();
    await openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'open', d);
    await openDelivery({ agentId: 'a1' }, '/work/demo-finance/gen.py', 'reveal', d);
    expect(fsCalls()).toEqual(['open /work/demo-finance/报表.xlsx', 'reveal /work/demo-finance/gen.py']);
  });

  it('opens a file from the person’s recent history', async () => {
    const { d, fsCalls } = deps();
    await openDelivery({ staffId: 's1' }, '/work/demo-finance/old.pdf', 'open', d);
    expect(fsCalls()).toEqual(['open /work/demo-finance/old.pdf']);
  });

  it('refuses forged paths, other people’s files and unknown ids', async () => {
    const { d, fsCalls } = deps();
    await expect(openDelivery({ agentId: 'a1' }, '/etc/passwd', 'reveal', d)).rejects.toThrow(/^delivery:not-allowed/);
    // a path of s1's history requested through agent a1
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/old.pdf', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    await expect(openDelivery({ staffId: 'someone-else' }, '/work/demo-finance/old.pdf', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/../demo-finance/报表.xlsx', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    expect(fsCalls()).toEqual([]);
  });

  it('does not open code with the default application', async () => {
    const { d, fsCalls } = deps();
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/gen.py', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    expect(fsCalls()).toEqual([]);
  });

  it('a deleted file is delivery:not-found', async () => {
    const { d, fsCalls } = deps();
    await expect(openDelivery({ staffId: 's1' }, '/work/demo-finance/gone.docx', 'open', d)).rejects.toThrow(/^delivery:not-found/);
    await expect(openDelivery({ staffId: 's1' }, '/work/demo-finance/gone.docx', 'reveal', d)).rejects.toThrow(/^delivery:not-found/);
    expect(fsCalls()).toEqual([]);
  });

  it('(WP10) a verified file replaced by a link, or a real path of another type, is refused', async () => {
    const { d, fsCalls, links, existing, real } = deps();
    // swapped for a symlink after verification (TOCTOU)
    existing.delete('/work/demo-finance/报表.xlsx');
    links.add('/work/demo-finance/报表.xlsx');
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'reveal', d)).rejects.toThrow(/^delivery:not-allowed/);
    // the real path (through a linked folder) is an executable: the type rule applies to it
    real.set('/work/demo-finance/old.pdf', '/elsewhere/run.command');
    await expect(openDelivery({ staffId: 's1' }, '/work/demo-finance/old.pdf', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    // a real path of the same type is what gets opened
    real.set('/work/demo-finance/old.pdf', '/elsewhere/run.pdf');
    existing.add('/elsewhere/run.pdf');
    await openDelivery({ staffId: 's1' }, '/work/demo-finance/old.pdf', 'open', d);
    expect(fsCalls()).toEqual(['open /elsewhere/run.pdf']);
  });

  it('(WP10) the system failing to open an existing file is delivery:open-failed, never not-found', async () => {
    const { d } = deps({
      open: async () => {
        throw new Error('No application knows how to open this file');
      }
    });
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'open', d)).rejects.toThrow(/^delivery:open-failed: No application/);
  });

  it('a check refused by the system (EPERM / EACCES) says "no permission", never "no longer there"', async () => {
    for (const code of ['EPERM', 'EACCES']) {
      const denied = async (): Promise<never> => {
        throw Object.assign(new Error(code), { code });
      };
      const { d, fsCalls } = deps({ lstat: denied });
      await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'open', d)).rejects.toThrow(/^NO_PERMISSION: /);
      await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'reveal', d)).rejects.toThrow(/^NO_PERMISSION: /);
      expect(fsCalls()).toEqual([]);
      const viaReal = deps({ realpath: denied });
      await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'open', viaReal.d)).rejects.toThrow(/^NO_PERMISSION: /);
    }
  });

  it('(WP10) network and device paths are never touched', async () => {
    for (const p of ['\\\\files.example.net\\share\\r.pdf', '//files.example.net/share/r.docx', '\\\\?\\C:\\r.pdf', '/net/host/r.pdf']) {
      const { d, calls } = deps({ staffHistory: () => ({ items: [item(p, 'doc')], demo: false }) });
      await expect(openDelivery({ staffId: 's1' }, p, 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
      await expect(openDelivery({ staffId: 's1' }, p, 'reveal', d)).rejects.toThrow(/^delivery:not-allowed/);
      expect(calls).toEqual([]);
    }
  });

  it('demo paths and demo agents are refused', async () => {
    const { d } = deps();
    await expect(openDelivery({ agentId: 'a1' }, 'demo://finance-reports/12月对账表.xlsx', 'open', d)).rejects.toThrow(/^delivery:demo/);
    await expect(openDelivery({ agentId: 'demo-1' }, '/work/demo/x.md', 'open', d)).rejects.toThrow(/^delivery:demo/);
  });

  it('validates the arguments', async () => {
    const { d } = deps();
    await expect(openDelivery(null, '/a.md', 'open', d)).rejects.toThrow(/INVALID_ARGS/);
    await expect(openDelivery({}, '/a.md', 'open', d)).rejects.toThrow(/INVALID_ARGS/);
    await expect(openDelivery({ agentId: 7 }, '/a.md', 'open', d)).rejects.toThrow(/INVALID_ARGS/);
    await expect(openDelivery({ agentId: 'a1' }, '', 'open', d)).rejects.toThrow(/INVALID_ARGS/);
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'run', d)).rejects.toThrow(/INVALID_ARGS/);
  });

  it('case-insensitive file systems match regardless of case', async () => {
    const { d, fsCalls } = deps({ caseInsensitive: true });
    await openDelivery({ agentId: 'a1' }, '/WORK/demo-finance/报表.XLSX', 'open', d);
    expect(fsCalls()).toEqual(['open /work/demo-finance/报表.xlsx']);
  });
});
