import { describe, expect, it } from 'vitest';
import { canOpenWithDefaultApp, deliveryKindOf, primaryKind, type DeliveryItem } from '../../../src/shared/delivery';
import { autoTheme, autoTitle, deskIndexOf, deskItemsOf, traitsOf } from '../../../src/shared/staff';

const item = (path: string): DeliveryItem => ({ path, name: path.split('/').pop()!, kind: deliveryKindOf(path) });

describe('delivery kinds', () => {
  it('maps extensions case-insensitively, unknown → code', () => {
    expect(deliveryKindOf('/a/12月对账.XLSX')).toBe('sheet');
    expect(deliveryKindOf('C:\\docs\\说明.docx')).toBe('doc');
    expect(deliveryKindOf('/a/deck.pptx')).toBe('slides');
    expect(deliveryKindOf('/a/chart.png')).toBe('image');
    expect(deliveryKindOf('/a/main.ts')).toBe('code');
    expect(deliveryKindOf('/a/Makefile')).toBe('code');
    expect(deliveryKindOf('/a/.env')).toBe('code');
  });
  it('primary kind: sheet > doc > slides > image > code; none → note', () => {
    expect(primaryKind(undefined)).toBe('note');
    expect(primaryKind([])).toBe('note');
    expect(primaryKind([item('/a/x.ts'), item('/a/r.md'), item('/a/t.csv')])).toBe('sheet');
    expect(primaryKind([item('/a/x.ts'), item('/a/p.png')])).toBe('image');
  });
  it('only document-like files open with the default app', () => {
    expect(canOpenWithDefaultApp('/a/b.xlsx')).toBe(true);
    expect(canOpenWithDefaultApp('/a/b.pdf')).toBe(true);
    for (const p of ['/a/b.xlsm', '/a/b.docm', '/a/b.svg', '/a/b.html', '/a/b.sh', '/a/b.exe', '/a/b.ts', '/a/noext']) {
      expect(canOpenWithDefaultApp(p)).toBe(false);
    }
  });
});

describe('staff traits and desk items', () => {
  it('traits are deterministic and vary across seeds', () => {
    expect(traitsOf(42)).toEqual(traitsOf(42));
    const seen = new Set(Array.from({ length: 200 }, (_, i) => JSON.stringify(traitsOf(i * 7919))));
    expect(seen.size).toBeGreaterThan(50);
  });
  it('desk items grow with real work days and finished tasks', () => {
    const base = { kind: 'staff' as const, seed: 7, traits: traitsOf(7) };
    expect(deskItemsOf({ ...base, workDays: 1, tasksDone: 0 })).toEqual([{ kind: 'signature', id: traitsOf(7).signature }]);
    const d36 = deskItemsOf({ ...base, workDays: 36, tasksDone: 128 }).map((i) => i.kind);
    expect(d36).toEqual(['signature', 'tenure3', 'tenure10', 'tenure30', 'pile']);
    expect(deskItemsOf({ ...base, workDays: 2, tasksDone: 12 }).find((i) => i.kind === 'pile')).toEqual({ kind: 'pile', size: 2 });
    expect(deskItemsOf({ ...base, kind: 'intern', workDays: 40, tasksDone: 90 })).toEqual([]);
  });
  it('desk index only for the first four slots', () => {
    expect([0, 1, 2, 3, 4, -1].map(deskIndexOf)).toEqual([0, 1, 2, 3, undefined, undefined]);
  });
});

describe('themes and titles', () => {
  it('name keywords win, then the most frequent delivery kind', () => {
    expect(autoTheme('财务部', { code: 9 })).toBe('finance');
    expect(autoTheme('sales-analytics', {})).toBe('data');
    expect(autoTheme('agent-office', { code: 5, doc: 2 })).toBe('engineering');
    expect(autoTheme('misc', { sheet: 3, doc: 1 })).toBe('finance');
    expect(autoTheme('misc', {})).toBe('general');
  });

  it('autoTheme: short English keywords only match whole words', () => {
    for (const name of [
      'quickstart', 'smart-home', 'shopping-cart', 'party-planner', 'gui-tools', 'heredoc-lint', 'combine',
      'user-accounts-api', 'account-service', 'crash-reporter', 'metadata-service', 'redesigned-cli', 'notesync'
    ])
      expect(autoTheme(name, {}), name).toBe('general');
    expect(autoTheme('crash-reporter', { code: 4 })).toBe('engineering');
    expect(autoTheme('monthly-reports', {})).toBe('data');
    expect(autoTheme('Sales_Data', {})).toBe('data');
    expect(autoTheme('accounting-2026', {})).toBe('finance');
    expect(autoTheme('team-invoices', {})).toBe('finance');
    expect(autoTheme('product-design', {})).toBe('design');
    expect(autoTheme('quickstart', { code: 3 })).toBe('engineering');
    expect(autoTheme('pixel_art', {})).toBe('design');
    expect(autoTheme('ui-kit', {})).toBe('design');
    expect(autoTheme('Brand UX', {})).toBe('design');
    expect(autoTheme('team-docs', {})).toBe('docs');
    expect(autoTheme('bi-weekly', {})).toBe('data');
  });
  it('titles follow the theme; interns show their type', () => {
    expect(autoTitle('docs', 'staff', undefined, 'zh-CN')).toBe('文档助理');
    expect(autoTitle('docs', 'intern', 'Explore', 'zh-CN')).toBe('实习生（Explore）');
    expect(autoTitle('general', 'intern', 'general-purpose', 'en')).toBe('Intern');
  });
});
