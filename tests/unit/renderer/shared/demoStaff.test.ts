import { describe, expect, it } from 'vitest';
import { buildDemoDirectory, DEMO_DEPARTMENTS, isDemoTemporaryPlace } from '../../../../src/shared/demoStaff';
import { APPEARANCE_LIMITS, sanitizeAppearance } from '../../../../src/shared/staff';
import { deliveryKind } from '../../../../src/shared/types';
import {
  ACCESSORIES,
  ACCESSORY_COLORS,
  appearanceFor,
  appearanceFromSeed,
  HAIR_COLORS,
  HAIR_STYLES,
  PANTS_COLORS,
  SHIRT_COLORS,
  SHOE_COLORS
} from '../../../../src/renderer/src/engine/core/appearance';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';

const NOW = 1_765_000_000_000;

describe('appearance limits', () => {
  it('mirror the engine tables', () => {
    expect([...APPEARANCE_LIMITS.hairStyle]).toEqual([...HAIR_STYLES]);
    expect([...APPEARANCE_LIMITS.accessory]).toEqual([...ACCESSORIES]);
    expect(APPEARANCE_LIMITS.hair).toBe(HAIR_COLORS.length);
    expect(APPEARANCE_LIMITS.shirt).toBe(SHIRT_COLORS.length);
    expect(APPEARANCE_LIMITS.pants).toBe(PANTS_COLORS.length);
    expect(APPEARANCE_LIMITS.shoes).toBe(SHOE_COLORS.length);
    expect(APPEARANCE_LIMITS.accColor).toBe(ACCESSORY_COLORS.length);
  });
  it('sanitize keeps only valid fields', () => {
    expect(sanitizeAppearance(null)).toBeUndefined();
    expect(sanitizeAppearance({ hair: 99, hairStyle: 'mohawk', x: 1 })).toBeUndefined();
    expect(sanitizeAppearance({ hair: 3, shirt: 1.5, hairStyle: 'bob', beard: true, accessory: 'cap', accColor: -1 })).toEqual({
      hair: 3,
      hairStyle: 'bob',
      beard: true,
      accessory: 'cap'
    });
  });
});

describe('wardrobe override', () => {
  it('applies valid fields, ignores invalid ones, keeps the skin tone', () => {
    const base = appearanceFromSeed(42);
    expect(appearanceFor(42)).toEqual(base);
    const o = appearanceFor(42, 'main', { hairStyle: 'bob', shirt: 3, hair: 99, accessory: 'nope', beard: false });
    expect(o.hairStyle).toBe('bob');
    expect(o.shirt).toBe(3);
    expect(o.hair).toBe(base.hair);
    expect(o.accessory).toBe(base.accessory);
    expect(o.beard).toBe(false);
    expect(o.skin).toBe(base.skin);
  });
});

describe('delivery kind fallback', () => {
  it('uses kind, else the primary kind of the items, else note', () => {
    expect(deliveryKind({ kind: 'slides' })).toBe('slides');
    expect(deliveryKind({})).toBe('note');
    expect(deliveryKind({ items: [{ path: '/a/b.md', name: 'b.md', kind: 'doc' }] })).toBe('doc');
  });
});

describe('demo directory', () => {
  const agents = [
    makeFakeAgent({ id: 'a1', displayName: '小午', project: { key: '/work/finance-reports', cwd: '/work/finance-reports', name: 'finance-reports' }, createdAt: NOW - 5000 }, NOW),
    makeFakeAgent({ id: 'a2', displayName: '花花', project: { key: '/work/finance-reports', cwd: '/work/finance-reports', name: 'finance-reports' }, createdAt: NOW - 4000 }, NOW),
    makeFakeAgent({
      id: 'a3',
      displayName: '阿木',
      project: { key: '/work/handbook', cwd: '/work/handbook', name: 'handbook' },
      delivery: { at: NOW - 1000, durationSec: 60, edits: 1, commands: 0, kind: 'doc', items: [{ path: 'demo://handbook/员工手册.docx', name: '员工手册.docx', kind: 'doc' }] }
    }, NOW),
    makeFakeAgent({ id: 'a1/s1', kind: 'subagent', parentId: 'a1', role: 'Explore', displayName: '豆豆', project: { key: '/work/finance-reports', cwd: '/work/finance-reports', name: 'finance-reports' } }, NOW),
    makeFakeAgent({ id: 'x', displayName: 'Zed', project: { key: '/tmp/scratch', cwd: '/tmp/scratch', name: 'scratch' } }, NOW)
  ];
  const { directory, byAgent } = buildDemoDirectory(agents, NOW, 'zh-CN');

  it('has the four showcase departments in their areas plus a temporary one', () => {
    const showcase = DEMO_DEPARTMENTS.map((d) => directory.departments.find((x) => x.cwd === d.cwd));
    expect(showcase.map((d) => d?.area)).toEqual([0, 1, 2, 3]);
    expect(showcase.map((d) => d?.theme)).toEqual(['finance', 'data', 'docs', 'engineering']);
    const scratch = directory.departments.find((d) => d.cwd === '/tmp/scratch');
    expect(scratch?.area).toBe(4);
  });

  it('puts every temporary place in one shared group, as main does; another folder stays its own department', () => {
    const more = [
      ...agents,
      makeFakeAgent({ id: 'y', displayName: 'Yan', project: { key: '/Users/demo/Downloads', cwd: '/Users/demo/Downloads', name: 'Downloads' } }, NOW),
      makeFakeAgent({ id: 'z', displayName: 'Zoe', project: { key: '/Users/demo', cwd: '/Users/demo', name: 'demo' } }, NOW),
      makeFakeAgent({ id: 'w', displayName: 'Wu', project: { key: '/work/side-project', cwd: '/work/side-project', name: 'side-project' } }, NOW)
    ];
    const dir = buildDemoDirectory(more, NOW, 'zh-CN').directory;
    const temp = dir.departments.filter((d) => d.temporary);
    expect(temp.length).toBe(1);
    expect(temp[0]).toMatchObject({ id: 'demo-d-temporary', projectKey: 'temporary', name: '临时项目组', area: 4 });
    const by = buildDemoDirectory(more, NOW, 'en').byAgent;
    expect(new Set([by.x!.departmentId, by.y!.departmentId, by.z!.departmentId])).toEqual(new Set(['demo-d-temporary']));
    const side = dir.departments.find((d) => d.cwd === '/work/side-project')!;
    expect(side.temporary).toBe(false);
    expect(side.name).toBe('side-project');
    expect(buildDemoDirectory(more, NOW, 'en').directory.departments.find((d) => d.temporary)?.name).toBe('Temporary projects');
  });

  it('knows a temporary place by its shape', () => {
    for (const p of ['/Users/demo', '/home/demo/', '/home/demo/Desktop', 'C:\\Users\\demo\\Downloads', '/tmp', '/tmp/x', '/private/tmp/y', '/var/folders/ab/T', '/Users/demo/下载/报价'])
      expect(isDemoTemporaryPlace(p), p).toBe(true);
    for (const p of ['/work/finance-reports', '/Users/demo/code/app', '/home/demo/src/tmpl', 'D:\\repos\\shop'])
      expect(isDemoTemporaryPlace(p), p).toBe(false);
  });

  it('binds every agent, slots by creation order, keeps names and seeds', () => {
    for (const a of agents) expect(byAgent[a.id]).toBeDefined();
    const s1 = directory.staff.find((s) => s.id === byAgent.a1!.staffId)!;
    const s2 = directory.staff.find((s) => s.id === byAgent.a2!.staffId)!;
    expect([s1.slot, s2.slot]).toEqual([0, 1]);
    expect(s1.name).toBe('小午');
    expect(s1.seed).toBe(agents[0]!.avatarSeed);
    expect(s1.presentAgentId).toBe('a1');
    const intern = directory.staff.find((s) => s.id === byAgent['a1/s1']!.staffId)!;
    expect(intern.kind).toBe('intern');
    expect(intern.title).toBe('帮手（Explore）');
  });

  it('adds absent veterans with unique names and records the current delivery', () => {
    const names = directory.staff.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    const veterans = directory.staff.filter((s) => s.kind === 'staff' && !s.presentAgentId);
    expect(veterans.length).toBe(4);
    expect(veterans.every((v) => v.workDays >= 10)).toBe(true);
    const a3 = directory.staff.find((s) => s.id === byAgent.a3!.staffId)!;
    expect(a3.recent[0]?.items?.[0]?.path).toBe('demo://handbook/员工手册.docx');
    for (const s of directory.staff) for (const r of s.recent) for (const i of r.items ?? []) expect(i.path.startsWith('demo://')).toBe(true);
  });

  it('(v0.3.0) says where everyone is, like the real directory: bound with a session, else in the office without one', () => {
    for (const s of directory.staff) expect(s.presence, s.name).toBe(s.presentAgentId ? 'bound' : 'unbound');
    expect(directory.staff.some((s) => s.presence === 'unbound')).toBe(true);
    expect(directory.staff.some((s) => s.presence === 'bound')).toBe(true);
  });

  it('is deterministic', () => {
    expect(buildDemoDirectory(agents, NOW, 'zh-CN')).toEqual(buildDemoDirectory(agents, NOW, 'zh-CN'));
  });
});
