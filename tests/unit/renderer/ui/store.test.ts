import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, AgentsUpdate, FeedItem } from '@shared/types';
import { defaultSettings } from '@shared/settings';
import { makeFakeAgent, statsOf } from '../../../../src/renderer/src/mock/fakeAgents';
import {
  applyAgentsUpdate,
  FEED_LIMIT,
  initialAgentsSlice,
  neighborId,
  pushCapped,
  pushFeed,
  reconcileSelection,
  TOAST_LIMIT
} from '../../../../src/renderer/src/store/reducers';
import { clampPanelWidth, createOfficeStore, PANEL_MAX, PANEL_MIN } from '../../../../src/renderer/src/store/store';
import { buildGroups, firstWaiting, navigableIds, OFFLINE_GROUP, presentCount } from '../../../../src/renderer/src/store/selectors';

const NOW = 1_765_000_000_000;
const agent = (id: string, extra: Partial<AgentSnapshot> = {}): AgentSnapshot => makeFakeAgent({ id, ...extra }, NOW);

function update(seq: number, parts: Partial<Omit<AgentsUpdate, 'seq' | 'stats'>> = {}): AgentsUpdate {
  const all = [...(parts.full ?? []), ...(parts.upserts ?? [])];
  return { seq, stats: statsOf(all), ...parts };
}

function feed(id: string, kind: FeedItem['kind'] = 'tool', at = NOW): FeedItem {
  return { id, at, agentId: 'a', agentName: 'A', level: 'info', kind, text: kind, params: {} };
}

describe('applyAgentsUpdate', () => {
  it('applies a full update and keeps first-seen order', () => {
    const s = applyAgentsUpdate(initialAgentsSlice(), update(1, { full: [agent('a'), agent('b'), agent('c')] }));
    expect(s.order).toEqual(['a', 'b', 'c']);
    expect(Object.keys(s.agents).sort()).toEqual(['a', 'b', 'c']);
    expect(s.seq).toBe(1);
  });

  it('full update keeps the previous relative order, drops missing ids, appends newcomers', () => {
    const s1 = applyAgentsUpdate(initialAgentsSlice(), update(1, { full: [agent('a'), agent('b'), agent('c')] }));
    const s2 = applyAgentsUpdate(s1, update(2, { full: [agent('d'), agent('c'), agent('a')] }));
    expect(s2.order).toEqual(['a', 'c', 'd']);
    expect(s2.agents.b).toBeUndefined();
  });

  it('upserts replace existing agents in place and append new ones', () => {
    const s1 = applyAgentsUpdate(initialAgentsSlice(), update(1, { full: [agent('a'), agent('b')] }));
    const s2 = applyAgentsUpdate(s1, update(2, { upserts: [agent('a', { displayName: 'Renamed' }), agent('z')] }));
    expect(s2.order).toEqual(['a', 'b', 'z']);
    expect(s2.agents.a?.displayName).toBe('Renamed');
    expect(s2.agents.b).toBe(s1.agents.b);
  });

  it('(v0.3.0) keeps the collaboration record: replaced when an update carries it, kept when not', () => {
    const rec1 = { seq: 1, me: { presence: 'present' as const }, moments: [] };
    const rec2 = { seq: 2, me: { presence: 'away' as const }, moments: [] };
    const s1 = applyAgentsUpdate(initialAgentsSlice(), { ...update(1, { full: [agent('a')] }), collab: rec1 });
    expect(s1.collab).toBe(rec1);
    const s2 = applyAgentsUpdate(s1, update(2, { upserts: [agent('a')] }));
    expect(s2.collab).toBe(rec1);
    const s3 = applyAgentsUpdate(s2, { ...update(3, {}), collab: rec2 });
    expect(s3.collab).toBe(rec2);
    expect(applyAgentsUpdate(initialAgentsSlice(), update(1, { full: [] }))).not.toHaveProperty('collab');
  });

  it('removed ids are dropped from agents and order', () => {
    const s1 = applyAgentsUpdate(initialAgentsSlice(), update(1, { full: [agent('a'), agent('b'), agent('c')] }));
    const s2 = applyAgentsUpdate(s1, update(2, { removed: ['b'] }));
    expect(s2.order).toEqual(['a', 'c']);
    expect('b' in s2.agents).toBe(false);
  });

  it('ignores stale and duplicate seq (returns the same object)', () => {
    const s1 = applyAgentsUpdate(initialAgentsSlice(), update(5, { full: [agent('a')] }));
    expect(applyAgentsUpdate(s1, update(5, { upserts: [agent('x')] }))).toBe(s1);
    expect(applyAgentsUpdate(s1, update(3, { full: [] }))).toBe(s1);
    const s2 = applyAgentsUpdate(s1, update(6, { upserts: [agent('x')] }));
    expect(s2).not.toBe(s1);
    expect(s2.order).toEqual(['a', 'x']);
  });

  it('takes stats from the update', () => {
    const u = update(1, { full: [agent('a', { status: 'working' }), agent('b', { status: 'waiting' })] });
    const s = applyAgentsUpdate(initialAgentsSlice(), u);
    expect(s.stats).toBe(u.stats);
    expect(s.stats.working).toBe(1);
    expect(s.stats.waiting).toBe(1);
  });
});

describe('selection helpers', () => {
  it('reconcileSelection keeps existing ids and returns the same object when unchanged', () => {
    const agents = { a: agent('a') };
    const sel = { selectedId: 'a', followId: 'a' };
    expect(reconcileSelection(sel, agents)).toBe(sel);
  });

  it('reconcileSelection clears removed ids', () => {
    const agents = { a: agent('a') };
    expect(reconcileSelection({ selectedId: 'b', followId: 'b' }, agents)).toEqual({ selectedId: null, followId: null });
    expect(reconcileSelection({ selectedId: 'a', followId: 'gone' }, agents)).toEqual({ selectedId: 'a', followId: null });
  });

  it('neighborId wraps around and starts at the ends', () => {
    const ids = ['a', 'b', 'c'];
    expect(neighborId(ids, 'a', 1)).toBe('b');
    expect(neighborId(ids, 'c', 1)).toBe('a');
    expect(neighborId(ids, 'a', -1)).toBe('c');
    expect(neighborId(ids, null, 1)).toBe('a');
    expect(neighborId(ids, null, -1)).toBe('c');
    expect(neighborId(ids, 'missing', 1)).toBe('a');
    expect(neighborId([], 'a', 1)).toBeNull();
  });
});

describe('feed and toast lists', () => {
  it('pushFeed puts newest first, dedupes by id and caps at FEED_LIMIT', () => {
    let list: FeedItem[] = [];
    for (let i = 0; i < FEED_LIMIT + 20; i++) list = pushFeed(list, feed(`f${i}`));
    expect(list).toHaveLength(FEED_LIMIT);
    expect(list[0]?.id).toBe(`f${FEED_LIMIT + 19}`);
    list = pushFeed(list, feed(`f${FEED_LIMIT + 5}`, 'error'));
    expect(list).toHaveLength(FEED_LIMIT);
    expect(list.filter((f) => f.id === `f${FEED_LIMIT + 5}`)).toHaveLength(1);
    expect(list[0]?.kind).toBe('error');
  });

  it('pushCapped keeps at most N items', () => {
    let list: { id: string }[] = [];
    for (let i = 0; i < 6; i++) list = pushCapped(list, { id: `t${i}` }, TOAST_LIMIT);
    expect(list.map((x) => x.id)).toEqual(['t5', 't4', 't3']);
  });
});

describe('office store', () => {
  function readyStore(agents: AgentSnapshot[] = [agent('a'), agent('b'), agent('c')]) {
    const store = createOfficeStore({ persistUi: false, now: () => NOW });
    store.getState().init({
      agents: update(1, { full: agents }),
      settings: { ...defaultSettings(), locale: 'zh-CN' },
      locale: 'zh-CN',
      appVersion: '1.2.3'
    });
    return store;
  }

  it('init loads the initial state and resolves the locale', () => {
    const store = readyStore();
    const s = store.getState();
    expect(s.ready).toBe(true);
    expect(s.order).toEqual(['a', 'b', 'c']);
    expect(s.locale).toBe('zh-CN');
    expect(s.appVersion).toBe('1.2.3');
  });

  it('auto locale follows the main-process system locale', () => {
    const store = createOfficeStore({ persistUi: false });
    store.getState().init({ agents: update(1, { full: [] }), settings: { ...defaultSettings(), locale: 'auto' }, locale: 'en', appVersion: '1' });
    expect(store.getState().locale).toBe('en');
    store.getState().setSettings({ ...defaultSettings(), locale: 'zh-CN' });
    expect(store.getState().locale).toBe('zh-CN');
  });

  it('selection survives updates of the selected agent', () => {
    const store = readyStore();
    store.getState().select('b');
    store.getState().applyUpdate(update(2, { upserts: [agent('b', { status: 'working' })] }));
    expect(store.getState().selectedId).toBe('b');
    store.getState().applyUpdate(update(3, { full: [agent('c'), agent('b')] }));
    expect(store.getState().selectedId).toBe('b');
  });

  it('removing the selected / followed agent clears selection and follow', () => {
    const store = readyStore();
    store.getState().setFollow('b');
    expect(store.getState().selectedId).toBe('b');
    expect(store.getState().followId).toBe('b');
    store.getState().applyUpdate(update(2, { removed: ['b'] }));
    expect(store.getState().selectedId).toBeNull();
    expect(store.getState().followId).toBeNull();
  });

  it('stale updates do not change state', () => {
    const store = readyStore();
    const before = store.getState().agents;
    store.getState().applyUpdate(update(1, { full: [] }));
    expect(store.getState().agents).toBe(before);
  });

  it('select ignores unknown ids and focus bumps the view command', () => {
    const store = readyStore();
    store.getState().select('nope');
    expect(store.getState().selectedId).toBeNull();
    store.getState().select('a', { focus: true });
    const cmd = store.getState().viewCommand;
    expect(cmd).toMatchObject({ kind: 'focus', id: 'a' });
    store.getState().select('a', { focus: true });
    expect(store.getState().viewCommand?.nonce).toBe((cmd?.nonce ?? 0) + 1);
  });

  it('selecting another agent stops following', () => {
    const store = readyStore();
    store.getState().setFollow('a');
    store.getState().select('c');
    expect(store.getState().followId).toBeNull();
    store.getState().setFollow('c');
    store.getState().select('c');
    expect(store.getState().followId).toBe('c');
  });

  it('addFeed toasts only toastable kinds when asked, max 3 toasts', () => {
    const store = readyStore();
    store.getState().addFeed(feed('f1', 'tool'), true);
    expect(store.getState().toasts).toHaveLength(0);
    store.getState().addFeed(feed('f2', 'waiting'), false);
    expect(store.getState().toasts).toHaveLength(0);
    for (let i = 0; i < 5; i++) store.getState().addFeed(feed(`w${i}`, i % 2 ? 'error' : 'finished'), true);
    const toasts = store.getState().toasts;
    expect(toasts).toHaveLength(3);
    expect(toasts[0]?.feed?.id).toBe('w4');
    expect(toasts[0]?.level).toBe('success');
    expect(toasts[1]?.level).toBe('error');
    expect(store.getState().feed).toHaveLength(7);
    store.getState().dismissToast(toasts[0]?.id ?? '');
    expect(store.getState().toasts).toHaveLength(2);
  });

  it('closing the dialog also closes the hooks preview', () => {
    const store = readyStore();
    store.getState().openDialog({ kind: 'settings', tab: 'hooks' });
    store.getState().setHooksPreviewOpen(true);
    store.getState().closeDialog();
    expect(store.getState().ui.dialog).toBeNull();
    expect(store.getState().ui.hooksPreviewOpen).toBe(false);
  });

  it('panel width is clamped', () => {
    expect(clampPanelWidth(100)).toBe(PANEL_MIN);
    expect(clampPanelWidth(9999)).toBe(PANEL_MAX);
    const store = readyStore();
    store.getState().setPanelWidth(10_000);
    expect(store.getState().ui.panelWidth).toBe(PANEL_MAX);
  });
});

describe('selectors', () => {
  const p1 = { key: '/p/one', cwd: '/p/one', name: 'one' };
  const p2 = { key: '/p/two', cwd: '/p/two', name: 'two' };
  const cast = [
    agent('m1', { project: p1, status: 'working', displayName: '小橙' }),
    agent('m2', { project: p2, status: 'waiting', displayName: 'Mochi', title: 'Fix checkout' }),
    agent('m1/s', { project: p1, kind: 'subagent', parentId: 'm1', status: 'working', displayName: '豆芽' }),
    agent('m3', { project: p1, status: 'offline', displayName: '阿青' }),
    agent('m4', { project: p2, status: 'waiting', displayName: 'Kiko' })
  ];
  const agents = Object.fromEntries(cast.map((a) => [a.id, a]));
  const order = cast.map((a) => a.id);

  it('groups by project in first-seen order, nests subagents, offline last', () => {
    const groups = buildGroups(agents, order, '', 'zh-CN');
    expect(groups.map((g) => g.key)).toEqual(['/p/one', '/p/two', OFFLINE_GROUP]);
    const one = groups[0];
    expect(one?.rows.map((r) => r.agent.id)).toEqual(['m1', 'm1/s']);
    expect(one?.rows[1]?.depth).toBe(1);
    expect(one?.working).toBe(1); // a lead and their working intern are one person (TRUST.md §2.6)
    expect(groups[1]?.waiting).toBe(2);
    expect(groups[2]?.rows.map((r) => r.agent.id)).toEqual(['m3']);
  });

  it('filters by name, title and project', () => {
    expect(buildGroups(agents, order, 'mochi', 'en').flatMap((g) => g.rows.map((r) => r.agent.id))).toEqual(['m2']);
    expect(buildGroups(agents, order, 'checkout', 'en').flatMap((g) => g.rows.map((r) => r.agent.id))).toEqual(['m2']);
    expect(buildGroups(agents, order, 'two', 'en').flatMap((g) => g.rows.map((r) => r.agent.id))).toEqual(['m2', 'm4']);
    expect(buildGroups(agents, order, 'zzz', 'en')).toEqual([]);
  });

  it('navigableIds skips collapsed groups', () => {
    const groups = buildGroups(agents, order, '', 'en');
    expect(navigableIds(groups, {})).toEqual(['m1', 'm1/s', 'm2', 'm4', 'm3']);
    expect(navigableIds(groups, { '/p/one': true })).toEqual(['m2', 'm4', 'm3']);
  });

  it('counts present agents and finds the first waiting one', () => {
    expect(presentCount(agents)).toBe(4);
    expect(firstWaiting(agents, order)).toBe('m2');
    expect(firstWaiting({ m1: agents.m1 as AgentSnapshot }, ['m1'])).toBeNull();
  });
});
