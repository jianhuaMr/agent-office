/**
 * (WP10/WP12) UI logic of deliveries, profiles, the team view, the wardrobe, department settings
 * and the live mock directory. Synthetic agents and fictional paths only.
 */
import { describe, expect, it, vi } from 'vitest';
import { buildDemoDirectory, DEMO_DEPARTMENTS } from '@shared/demoStaff';
import { TEMP_AREA, type StaffInfo } from '@shared/staff';
import type { AgentSnapshot } from '@shared/types';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { StaffMock } from '../../../../src/renderer/src/mock/staffMock';
import {
  deliveryViewOfAgent,
  deliveryViewOfRecord,
  fileActions,
  folderOf,
  middleTruncate,
  openFailureOf,
  previewLines
} from '../../../../src/renderer/src/store/delivery';
import { presenceOf, recordStart, teamGroups, weekCounts, weekCutShort } from '../../../../src/renderer/src/store/staff';
import { failureKey } from '../../../../src/renderer/src/ui/lib/deliveries';
import { localizeError, localizeStaffError } from '../../../../src/renderer/src/ui/lib/errors';
import { buildGroups } from '../../../../src/renderer/src/store/selectors';
import { choicesOf, stepChoice } from '../../../../src/renderer/src/ui/components/WardrobePanel';
import { demoCellBlocked, departmentPatch, isDemoDepartment } from '../../../../src/renderer/src/ui/components/DepartmentPanel';
import { habitsLine } from '../../../../src/renderer/src/ui/components/ProfilePanel';
import { presenceKey } from '../../../../src/renderer/src/ui/components/DispatchDialog';
import { translate } from '../../../../src/renderer/src/i18n';
import { createOfficeStore } from '../../../../src/renderer/src/store/store';

const NOW = new Date(2026, 11, 16, 15, 0, 0).getTime();
const DAY = 86_400_000;
const FIN = DEMO_DEPARTMENTS[0]!.cwd;
const agent = (id: string, extra: Partial<AgentSnapshot> = {}): AgentSnapshot =>
  makeFakeAgent({ id, project: { key: FIN, cwd: FIN, name: 'finance' }, ...extra }, NOW);

describe('delivery view', () => {
  it('opening errors map to plain words; open-failed never says the file is gone', () => {
    const err = (code: string): Error => new Error(`Error invoking remote method 'delivery:open': Error: ${code}: x`);
    expect(openFailureOf(err('delivery:not-found'))).toBe('gone');
    expect(openFailureOf(err('delivery:not-allowed'))).toBe('notAllowed');
    expect(openFailureOf(err('delivery:demo'))).toBe('demo');
    expect(openFailureOf(err('delivery:open-failed'))).toBe('openFailed');
    const text = translate('zh-CN', failureKey('openFailed'));
    expect(text).toContain('没有能打开这种文件的应用');
    expect(text).not.toContain('不在原处');
  });

  it('code and scripts are only revealed; documents open', () => {
    expect(fileActions({ path: '/work/demo/a.xlsx', name: 'a.xlsx', kind: 'sheet' }).open).toBe(true);
    expect(fileActions({ path: '/work/demo/run.sh', name: 'run.sh', kind: 'code' }).open).toBe(false);
  });

  it('folder, middle truncation and the 6-line preview', () => {
    expect(folderOf('/work/finance-reports/out/12月.xlsx')).toBe('/work/finance-reports/out');
    const long = '/work/a-very-long-folder-name/with/many/levels/inside/it';
    const cut = middleTruncate(long, 20);
    expect(cut.length).toBeLessThanOrEqual(20);
    expect(cut.startsWith('/work')).toBe(true);
    expect(cut.endsWith('it')).toBe(true);
    const p = previewLines('1\n2\n3\n4\n5\n6\n7\n8', 6);
    expect(p.more).toBe(true);
    expect(p.lines.split('\n')).toHaveLength(6);
    expect(previewLines('a\nb', 6).more).toBe(false);
  });

  it('an agent with a delivery becomes a view with its items and text', () => {
    const a = agent('a', {
      status: 'idle',
      delivery: { at: NOW, durationSec: 252, edits: 1, commands: 5, kind: 'sheet', text: 'done', items: [{ path: `${FIN}/x.xlsx`, name: 'x.xlsx', kind: 'sheet' }] }
    });
    const v = deliveryViewOfAgent(a);
    expect(v?.kind).toBe('sheet');
    expect(v?.items).toHaveLength(1);
    expect(v?.durationSec).toBe(252);
    expect(v?.source).toBe('desk');
  });

  it('a history record says where it was opened from: the profile, or elsewhere (already seen)', () => {
    const person = { id: 's1', name: '阿青', presentAgentId: 'a' } as StaffInfo;
    const r = { at: NOW, kind: 'doc' as const, summary: 'x' };
    expect(deliveryViewOfRecord(person, r).source).toBe('profile');
    expect(deliveryViewOfRecord(person, r, 'seen').source).toBe('seen');
  });
});

describe('profile numbers', () => {
  const base = (recent: number[]): Pick<StaffInfo, 'recent'> => ({ recent: recent.map((d) => ({ at: NOW - d * DAY, kind: 'doc' as const })) });

  it('7-day counts are a lower bound only when the kept history may be cut short', () => {
    expect(weekCounts(base([0.1, 1, 2, 9]), NOW)).toMatchObject({ total: 3, atLeast: false, counts: { doc: 3 } });
    const ten = base([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5]);
    expect(weekCounts(ten, NOW)).toMatchObject({ total: 10, atLeast: true });
  });

  it('the record starts at hiring or at the first recording, whichever is later', () => {
    expect(recordStart({ hiredAt: NOW - 50 * DAY }, { recordingSince: NOW - 3 * DAY })).toBe(NOW - 3 * DAY);
    expect(recordStart({ hiredAt: NOW - DAY }, { recordingSince: NOW - 3 * DAY })).toBe(NOW - DAY);
  });

  it('presence: on duty by level, resting, left today, not here today', () => {
    const s = { lastWorkedAt: NOW - 2 * DAY } as StaffInfo;
    expect(presenceOf(s, agent('w', { status: 'working' }), NOW)).toEqual({ presence: 'onDuty', level: 'working' });
    expect(presenceOf(s, agent('i', { status: 'idle' }), NOW).presence).toBe('resting');
    expect(presenceOf(s, agent('o', { status: 'offline', lastActivityAt: NOW - 3_600_000 }), NOW).presence).toBe('left');
    expect(presenceOf(s, undefined, NOW).presence).toBe('absent');
  });
});

describe('demo directory', () => {
  it('does not hang when demo agents already carry every veteran name', () => {
    const names = ['阿青', '小米', '豆豆', '可可', '团团', '栗子'];
    const cast = names.map((n, i) => agent(`m${i}`, { displayName: n, project: { key: `/work/other-${i}`, cwd: `/work/other-${i}`, name: `other-${i}` } }));
    const { directory } = buildDemoDirectory(cast, NOW, 'zh-CN');
    const all = directory.staff.map((s) => s.name);
    expect(new Set(all).size).toBe(all.length);
  });

  it('the team view lists everyone by department, including people not here today', () => {
    const cast = [agent('a', { status: 'working', displayName: '小午' })];
    const { directory } = buildDemoDirectory(cast, NOW, 'zh-CN');
    const groups = teamGroups(directory, { a: cast[0]! }, NOW);
    const fin = groups.find((g) => g.department.cwd === FIN);
    expect(fin?.staff.map((m) => m.presence)).toContain('onDuty');
    expect(fin?.staff.some((m) => m.presence === 'left' || m.presence === 'absent')).toBe(true);
  });

  it('a department counts only its staff as present; interns are listed apart', () => {
    const lead = agent('a', { status: 'working', displayName: '小午' });
    const kid = agent('k', { status: 'working', kind: 'subagent', parentId: 'a', displayName: 'Explore' });
    const { directory } = buildDemoDirectory([lead, kid], NOW, 'zh-CN');
    const fin = teamGroups(directory, { a: lead, k: kid }, NOW).find((g) => g.department.cwd === FIN);
    expect(fin?.interns.length).toBeGreaterThan(0);
    expect(fin?.present).toBe(fin?.staff.filter((m) => m.presence === 'onDuty' || m.presence === 'resting').length);
    expect(translate('zh-CN', 'team.subInterns', { n: 2 })).toBe('2 位实习生');
  });
});

describe('office list groups', () => {
  it('are departments: the department name and theme, the folders in the tooltip; a rename follows', () => {
    const a = agent('a', { status: 'working', displayName: '小午' });
    const b = agent('b', { status: 'idle', displayName: '布丁', project: { key: `${FIN}/sub`, cwd: `${FIN}/sub`, name: 'sub' } });
    const { directory, byAgent } = buildDemoDirectory([a], NOW, 'zh-CN');
    const dept = directory.departments.find((d) => d.cwd === FIN)!;
    const agents = { a: { ...a, departmentId: byAgent.a!.departmentId }, b: { ...b, departmentId: dept.id } };
    const [g] = buildGroups(agents, ['a', 'b'], '', 'zh-CN', directory);
    expect(g?.name).toBe(dept.name);
    expect(g?.theme).toBe(dept.theme);
    expect(g?.rows).toHaveLength(2);
    expect(g?.cwd.split('\n')).toEqual([FIN, `${FIN}/sub`]);
    const renamed = { ...directory, departments: directory.departments.map((d) => (d.id === dept.id ? { ...d, name: '账房' } : d)) };
    expect(buildGroups(agents, ['a', 'b'], '', 'zh-CN', renamed)[0]?.name).toBe('账房');
    expect(buildGroups(agents, ['a', 'b'], '账房', 'zh-CN', renamed)[0]?.rows).toHaveLength(2);
    // unknown to the directory: by project, as before
    expect(buildGroups(agents, ['a', 'b'], '', 'zh-CN', null).map((x) => x.name)).toEqual(['finance', 'sub']);
  });
});

describe('profile habits', () => {
  it('the 习惯 line includes the signature desk item (OFFICE.md §1.4)', () => {
    const t = (k: string): string => translate('zh-CN', k as never);
    const line = habitsLine(t as never, { traits: { walk: 'brisk', breakSpot: 'window', restHabit: 'read', signature: 'mug' } } as never);
    expect(line).toContain('桌上放着马克杯');
    expect(line.split(' · ')).toHaveLength(4);
  });
});

describe('profile week', () => {
  it('a record that starts inside the week says since when; an empty week says so plainly', () => {
    expect(weekCutShort(NOW - 2 * DAY, NOW)).toBe(true);
    expect(weekCutShort(NOW - 30 * DAY, NOW)).toBe(false);
    expect(translate('zh-CN', 'pf.weekNone')).toBe('最近 7 天没有交付');
    expect(translate('zh-CN', 'pf.weekSince', { date: '12/14' })).toBe('自 12/14 起');
  });
});

describe('save errors (profile, wardrobe)', () => {
  it('go through localizeError, without Electron\'s invoke prefix; a taken name has its own line', () => {
    const wrap = (m: string) => new Error(`Error invoking remote method 'staff:edit': Error: ${m}`);
    expect(localizeStaffError(wrap('staff:name-taken'), 'zh-CN')).toBe(translate('zh-CN', 'pf.nameTaken'));
    expect(localizeStaffError(wrap('NOT_FOUND: s-9'), 'zh-CN')).toBe(translate('zh-CN', 'error.NOT_FOUND'));
    const other = localizeStaffError(wrap('disk full'), 'en');
    expect(other).toBe(translate('en', 'error.generic', { message: 'disk full' }));
    expect(other).not.toContain('invoking remote method');
  });

  it('an unreadable staff record and a refused demo-department spot have their own lines (zh and en)', () => {
    const wrap = (m: string) => new Error(`Error invoking remote method 'staff:edit': Error: ${m}`);
    for (const locale of ['zh-CN', 'en'] as const) {
      expect(localizeError(wrap('staff:unavailable'), locale)).toBe(translate(locale, 'error.staffUnavailable'));
      expect(localizeError(wrap('staff:demo-area'), locale)).toBe(translate(locale, 'error.staffDemoArea'));
    }
    expect(translate('zh-CN', 'error.staffUnavailable')).toBe('员工记录暂时读不到，改动不会保存');
  });
});

describe('dispatch preview', () => {
  it('re-asks when who is here or their status changes, not on every live update', () => {
    const a = agent('a', { status: 'working' });
    const b = agent('b', { status: 'idle' });
    const key = presenceKey({ a, b });
    expect(presenceKey({ a: { ...a, lastActivityAt: NOW + 5_000, liveText: { kind: 'thinking', text: 'x', at: NOW } }, b })).toBe(key);
    expect(presenceKey({ a: { ...a, status: 'idle' }, b })).not.toBe(key);
    expect(presenceKey({ a })).not.toBe(key);
    expect(presenceKey({ a, b: { ...b, status: 'offline' } })).toBe(presenceKey({ a }));
  });
});

describe('wardrobe', () => {
  it('steps through "as born" first and wraps around', () => {
    expect(choicesOf('beard')).toEqual([undefined, true, false]);
    let look = stepChoice({}, 'beard', 1);
    expect(look.beard).toBe(true);
    look = stepChoice(look, 'beard', 1);
    expect(look.beard).toBe(false);
    look = stepChoice(look, 'beard', 1);
    expect('beard' in look).toBe(false);
    expect(stepChoice({}, 'hairStyle', -1).hairStyle).toBe(choicesOf('hairStyle').at(-1));
  });
});

describe('department settings', () => {
  it('a demo department cannot pick a spot a real department holds; demo-held and free spots stay open (main-staff-4)', () => {
    const demo = buildDemoDirectory([agent('a')], NOW, 'zh-CN').directory.departments;
    expect(demo.length).toBeGreaterThan(0);
    expect(demo.every(isDemoDepartment)).toBe(true);
    const mine = demo[0]!;
    const real = { id: 'd-7f3k' };
    expect(isDemoDepartment(real)).toBe(false);
    expect(demoCellBlocked(mine, real)).toBe(true);
    expect(demoCellBlocked(mine, { id: 'demo-d-other' })).toBe(false);
    expect(demoCellBlocked(mine, undefined)).toBe(false);
    expect(demoCellBlocked(mine, mine)).toBe(false);
    // a real department may take any spot
    expect(demoCellBlocked(real, mine)).toBe(false);
    expect(translate('zh-CN', 'dept.realHolds', { name: '财务部' })).toBe('财务部 是真实部门，演示部门不能换到这里');
  });

  const d = { name: '财务部', folderName: 'finance-reports', theme: 'finance' as const, themeSource: 'user' as const, pinned: false };
  it('sends only what changed; an empty name means the folder name', () => {
    expect(departmentPatch(d, { name: '财务部', theme: 'finance', pinned: false })).toEqual({});
    expect(departmentPatch(d, { name: '  ', theme: 'finance', pinned: true })).toEqual({ name: null, pinned: true });
    expect(departmentPatch(d, { name: '账房', theme: 'auto', pinned: false })).toEqual({ name: '账房', theme: 'auto' });
  });
});

describe('mock directory (browser mock)', () => {
  const make = (agents: AgentSnapshot[]): { mock: StaffMock; renamed: [string, string | null][]; sent: number[] } => {
    const renamed: [string, string | null][] = [];
    const sent: number[] = [];
    const mock = new StaffMock({
      agents: () => agents,
      locale: () => 'zh-CN',
      now: () => NOW,
      renameAgent: (id, name) => renamed.push([id, name]),
      emit: () => sent.push(1)
    });
    return { mock, renamed, sent };
  };

  it('renames a person (and their agent); a taken name is refused', () => {
    const cast = [agent('a', { displayName: '小午' }), agent('b', { displayName: '布丁' })];
    const { mock, renamed } = make(cast);
    const s = mock.directory().staff.find((x) => x.presentAgentId === 'a')!;
    const info = mock.editStaff(s.id, { name: '午饭' });
    expect(info.name).toBe('午饭');
    expect(renamed).toContainEqual(['a', '午饭']);
    expect(() => mock.editStaff(s.id, { name: '布丁' })).toThrow(/staff:name-taken/);
  });

  it('like main, an edit answers at once and pushes `staff:update` later, throttled', () => {
    vi.useFakeTimers();
    try {
      const { mock, sent } = make([agent('a', { displayName: '小午' })]);
      const s = mock.directory().staff.find((x) => x.presentAgentId === 'a')!;
      expect(mock.editStaff(s.id, { title: '对账' }).title).toBe('对账');
      expect(sent).toHaveLength(0);
      vi.advanceTimersByTime(600);
      expect(sent).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the store merges an edit\'s answer at once', () => {
    const store = createOfficeStore();
    const { directory } = buildDemoDirectory([agent('a', { displayName: '小午' })], NOW, 'zh-CN');
    store.getState().setStaff(directory);
    const s = directory.staff[0]!;
    store.getState().mergeStaffInfo({ ...s, name: '午饭' });
    expect(store.getState().staff?.staff.find((x) => x.id === s.id)?.name).toBe('午饭');
    expect(store.getState().staff?.staff).toHaveLength(directory.staff.length);
  });

  it('moving a department swaps areas with the holder', () => {
    const { mock } = make([agent('a')]);
    const dir = mock.directory();
    const fin = dir.departments.find((x) => x.cwd === FIN)!;
    const other = dir.departments.find((x) => x.area === 3)!;
    const next = mock.editDepartment(fin.id, { area: 3 });
    expect(next.departments.find((x) => x.id === fin.id)?.area).toBe(3);
    expect(next.departments.find((x) => x.id === other.id)?.area).toBe(fin.area);
  });

  it('a department without a spot takes one; its holder goes to the temporary group, nobody else moves', () => {
    const { mock } = make([agent('a')]);
    const fin = mock.directory().departments.find((x) => x.cwd === FIN)!;
    // let the office choose: the finance department has no spot of its own now
    const dir = mock.editDepartment(fin.id, { area: null });
    const side = dir.departments.find((x) => x.id === fin.id)!;
    expect(side.area).toBeUndefined();
    const holder = dir.departments.find((x) => x.area === 2)!;
    const before = new Map(dir.departments.map((x) => [x.id, x.area]));
    const next = mock.editDepartment(side.id, { area: 2 });
    expect(next.departments.find((x) => x.id === side.id)?.area).toBe(2);
    expect(next.departments.find((x) => x.id === holder.id)?.area).toBe(TEMP_AREA);
    for (const x of next.departments) if (x.id !== side.id && x.id !== holder.id) expect(x.area).toBe(before.get(x.id));
  });

  it('a department name may be up to 40 characters', () => {
    const { mock } = make([agent('a')]);
    const fin = mock.directory().departments.find((x) => x.cwd === FIN)!;
    expect(mock.editDepartment(fin.id, { name: '财'.repeat(40) }).departments.find((x) => x.id === fin.id)?.name).toHaveLength(40);
    expect(() => mock.editDepartment(fin.id, { name: '财'.repeat(41) })).toThrow(/too long/);
  });

  it('dispatch preview: a free person of the department, or a new hire', () => {
    const { mock } = make([agent('a', { status: 'working' })]);
    const p = mock.preview(FIN);
    expect(p.departmentName).toBeTruthy();
    expect(p.staffName).toBeTruthy();
    expect(mock.preview('/work/brand-new').staffName).toBeUndefined();
  });
});

describe('mock read-only directory', () => {
  it('says readOnly and refuses edits with staff:unavailable, so the panels can be tried', () => {
    const cast: AgentSnapshot[] = [agent('a', { createdAt: NOW - DAY })];
    const host = { agents: () => cast, locale: () => 'zh-CN' as const, now: () => NOW, renameAgent: () => undefined, emit: () => undefined };
    expect(new StaffMock(host).directory().readOnly).toBeUndefined();
    const mock = new StaffMock({ ...host, readOnly: () => true });
    const dir = mock.directory();
    expect(dir.readOnly).toBe(true);
    const s = dir.staff[0]!;
    expect(() => mock.editStaff(s.id, { name: '改名' })).toThrow(/staff:unavailable/);
    expect(() => mock.editDepartment(dir.departments[0]!.id, { name: '新名' })).toThrow(/staff:unavailable/);
    expect(mock.directory().staff.find((x) => x.id === s.id)!.name).toBe(s.name);
  });
});

describe('mock new hires', () => {
  it('an agent that arrives after the mock opened starts its record today, with nothing invented', () => {
    let now = NOW;
    const cast: AgentSnapshot[] = [agent('a', { createdAt: NOW - DAY })];
    const mock = new StaffMock({ agents: () => cast, locale: () => 'zh-CN', now: () => now, renameAgent: () => undefined, emit: () => undefined });
    now = NOW + 60_000;
    cast.push(agent('n', { createdAt: NOW + 30_000, displayName: '新人' }));
    const s = mock.directory().staff.find((x) => x.presentAgentId === 'n')!;
    expect(s.workDays).toBe(1);
    expect(s.tasksDone).toBe(0);
    expect(s.recent).toEqual([]);
    expect(s.hiredAt).toBe(NOW + 30_000);
    const old = mock.directory().staff.find((x) => x.presentAgentId === 'a')!;
    expect(old.workDays).toBeGreaterThan(1);
  });
});
