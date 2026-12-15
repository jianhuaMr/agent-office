import { describe, expect, it } from 'vitest';
import type { InitialState } from '@shared/ipc';
import type { AgentSnapshot, AgentsUpdate, FeedItem } from '@shared/types';
import { makeFakeAgent, statsOf } from '../../../../src/renderer/src/mock/fakeAgents';
import { createOfficeApiMock } from '../../../../src/renderer/src/mock/officeApiMock';
import { connectOffice, TOAST_MAX_AGE_MS } from '../../../../src/renderer/src/store/bridge';
import { createOfficeStore } from '../../../../src/renderer/src/store/store';

const NOW = 1_765_000_000_000;
const agent = (id: string, extra: Partial<AgentSnapshot> = {}): AgentSnapshot => makeFakeAgent({ id, ...extra }, NOW);
const upd = (seq: number, parts: Partial<AgentsUpdate>): AgentsUpdate => ({
  seq,
  stats: statsOf([...(parts.full ?? []), ...(parts.upserts ?? [])]),
  ...parts
});
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(): {
  api: ReturnType<typeof createOfficeApiMock>;
  store: ReturnType<typeof createOfficeStore>;
  initial: ReturnType<typeof deferred<InitialState>>;
} {
  const api = createOfficeApiMock({ agents: [agent('a'), agent('b')], living: false, freeze: true, windowKind: 'main', locale: 'zh-CN' });
  const initial = deferred<InitialState>();
  api.getInitialState = () => initial.promise;
  const store = createOfficeStore({ persistUi: false, now: () => NOW });
  return { api, store, initial };
}

describe('connectOffice', () => {
  it('buffers agent updates that race the initial state and replays the newer ones', async () => {
    const { api, store, initial } = setup();
    const off = connectOffice(api, store, { isFocused: () => true, now: () => NOW });
    api.emit('agents:update', upd(1, { upserts: [agent('stale')] }));
    api.emit('agents:update', upd(3, { upserts: [agent('c', { status: 'working' })] }));
    expect(store.getState().ready).toBe(false);

    initial.resolve({
      agents: upd(2, { full: [agent('a'), agent('b')] }),
      settings: (await api.getSettings()),
      locale: 'zh-CN',
      appVersion: '9.9.9'
    });
    await flush();

    const s = store.getState();
    expect(s.ready).toBe(true);
    expect(s.seq).toBe(3);
    expect(s.order).toEqual(['a', 'b', 'c']);
    expect(s.agents.stale).toBeUndefined();

    // afterwards, updates are applied directly
    api.emit('agents:update', upd(4, { removed: ['b'] }));
    expect(store.getState().order).toEqual(['a', 'c']);
    off();
    api.emit('agents:update', upd(5, { removed: ['a'] }));
    expect(store.getState().order).toEqual(['a', 'c']);
  });

  it('reports a failed initial load and then applies live updates directly', async () => {
    const { api, store, initial } = setup();
    connectOffice(api, store, { isFocused: () => true, now: () => NOW });
    initial.reject(new Error('boom'));
    await flush();
    expect(store.getState().loadError).toBe('boom');
    api.emit('agents:update', upd(1, { full: [agent('x')] }));
    expect(store.getState().order).toEqual(['x']);
  });

  it('focus-agent selects, focuses and opens the drawer; open-dispatch opens the dialog', async () => {
    const { api, store, initial } = setup();
    connectOffice(api, store, { isFocused: () => true, now: () => NOW });
    initial.resolve({ agents: upd(1, { full: [agent('a'), agent('b')] }), settings: await api.getSettings(), locale: 'zh-CN', appVersion: '1' });
    await flush();
    store.getState().setPanelCollapsed(true);
    api.emit('ui:focusAgent', 'b');
    const s = store.getState();
    expect(s.selectedId).toBe('b');
    expect(s.viewCommand).toMatchObject({ kind: 'focus', id: 'b' });
    expect(s.ui.drawerOpen).toBe(true);
    expect(s.ui.panelCollapsed).toBe(false);
    api.emit('ui:openDispatch', null);
    expect(store.getState().ui.dialog).toEqual({ kind: 'dispatch' });
  });

  it('only fresh feed items pop toasts, and only while focused', async () => {
    let focused = true;
    const { api, store, initial } = setup();
    connectOffice(api, store, { isFocused: () => focused, now: () => NOW });
    initial.resolve({ agents: upd(1, { full: [agent('a')] }), settings: await api.getSettings(), locale: 'zh-CN', appVersion: '1' });
    await flush();
    const item = (id: string, at: number): FeedItem => ({
      id,
      at,
      agentId: 'a',
      agentName: 'A',
      level: 'warning',
      kind: 'waiting',
      text: 'waiting',
      params: { reason: 'permission', tool: 'Bash' }
    });
    api.emit('feed:item', item('old', NOW - TOAST_MAX_AGE_MS - 1));
    expect(store.getState().toasts).toHaveLength(0);
    api.emit('feed:item', item('fresh', NOW - 1000));
    expect(store.getState().toasts).toHaveLength(1);
    focused = false;
    api.emit('feed:item', item('unfocused', NOW));
    expect(store.getState().toasts).toHaveLength(1);
    expect(store.getState().feed.map((f) => f.id)).toEqual(['unfocused', 'fresh', 'old']);
  });

  it('settings and env pushes reach the store', async () => {
    const { api, store, initial } = setup();
    connectOffice(api, store, { isFocused: () => true, now: () => NOW });
    initial.resolve({ agents: upd(1, { full: [] }), settings: await api.getSettings(), locale: 'zh-CN', appVersion: '1' });
    await flush();
    await api.updateSettings({ locale: 'en' });
    expect(store.getState().locale).toBe('en');
    await flush();
    expect(store.getState().env).not.toBeNull();
    expect(store.getState().roles.length).toBeGreaterThan(0);
  });
});
