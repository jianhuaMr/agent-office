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
  const existing = new Set(['/work/demo-finance/报表.xlsx', '/work/demo-finance/gen.py', '/work/demo-finance/old.pdf']);
  const d: DeliveryOpenDeps = {
    agentDelivery: (id) =>
      id === 'a1'
        ? { items: [item('/work/demo-finance/报表.xlsx', 'sheet'), item('/work/demo-finance/gen.py', 'code')], demo: false }
        : id === 'demo-1'
          ? { items: [item('/work/demo/x.md', 'doc')], demo: true }
          : undefined,
    staffHistory: (id) => (id === 's1' ? { items: [item('/work/demo-finance/old.pdf', 'doc'), item('/work/demo-finance/gone.docx', 'doc')], demo: false } : undefined),
    stat: async (p) => {
      if (!existing.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { isFile: () => true };
    },
    open: async (p) => {
      calls.push(`open ${p}`);
    },
    reveal: (p) => {
      calls.push(`reveal ${p}`);
    },
    ...over
  };
  return { d, calls };
}

describe('openDelivery', () => {
  it('opens a verified sheet of the current delivery and reveals a script', async () => {
    const { d, calls } = deps();
    await openDelivery({ agentId: 'a1' }, '/work/demo-finance/报表.xlsx', 'open', d);
    await openDelivery({ agentId: 'a1' }, '/work/demo-finance/gen.py', 'reveal', d);
    expect(calls).toEqual(['open /work/demo-finance/报表.xlsx', 'reveal /work/demo-finance/gen.py']);
  });

  it('opens a file from the person’s recent history', async () => {
    const { d, calls } = deps();
    await openDelivery({ staffId: 's1' }, '/work/demo-finance/old.pdf', 'open', d);
    expect(calls).toEqual(['open /work/demo-finance/old.pdf']);
  });

  it('refuses forged paths, other people’s files and unknown ids', async () => {
    const { d, calls } = deps();
    await expect(openDelivery({ agentId: 'a1' }, '/etc/passwd', 'reveal', d)).rejects.toThrow(/^delivery:not-allowed/);
    // a path of s1's history requested through agent a1
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/old.pdf', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    await expect(openDelivery({ staffId: 'someone-else' }, '/work/demo-finance/old.pdf', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/../demo-finance/报表.xlsx', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    expect(calls).toEqual([]);
  });

  it('does not open code with the default application', async () => {
    const { d, calls } = deps();
    await expect(openDelivery({ agentId: 'a1' }, '/work/demo-finance/gen.py', 'open', d)).rejects.toThrow(/^delivery:not-allowed/);
    expect(calls).toEqual([]);
  });

  it('a deleted file is delivery:not-found', async () => {
    const { d, calls } = deps();
    await expect(openDelivery({ staffId: 's1' }, '/work/demo-finance/gone.docx', 'open', d)).rejects.toThrow(/^delivery:not-found/);
    await expect(openDelivery({ staffId: 's1' }, '/work/demo-finance/gone.docx', 'reveal', d)).rejects.toThrow(/^delivery:not-found/);
    expect(calls).toEqual([]);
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
    const { d, calls } = deps({ caseInsensitive: true });
    await openDelivery({ agentId: 'a1' }, '/WORK/demo-finance/报表.XLSX', 'open', d);
    expect(calls).toEqual(['open /work/demo-finance/报表.xlsx']);
  });
});
