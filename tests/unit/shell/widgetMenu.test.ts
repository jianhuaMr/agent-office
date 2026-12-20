import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '../../../src/shared/types';
import type { NormalizedEvent, NormalizedEventBody } from '../../../src/shared/events';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { buildWidgetMenuModel, endOfLocalDay, isFocusActive, outlineWidgetMenu, type WidgetMenuItem } from '../../../src/main/shell/widgetMenu';

const NOW = new Date(2026, 5, 3, 14, 10, 0).getTime();

function agent(over: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id: 'a1',
    sessionId: 's1',
    kind: 'main',
    origin: 'cli',
    displayName: '小橙',
    avatarSeed: 1,
    project: { key: '/w', cwd: '/w', name: 'w' },
    status: 'idle',
    activity: 'none',
    statusSince: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 1 },
    createdAt: 0,
    lastActivityAt: 0,
    ...over
  };
}

const base = { locale: 'zh-CN' as const, now: NOW, form: 'roster' as const, scale: 2, alwaysOnTop: true, clickThrough: true, deliveries: {} };

function sub(items: WidgetMenuItem[], label: string): WidgetMenuItem[] {
  const s = items.find((i) => i.kind === 'submenu' && i.label === label);
  if (!s || s.kind !== 'submenu') throw new Error(`no submenu ${label}`);
  return s.items;
}

describe('widget context menu', () => {
  it('general menu: form ▸, mark all seen, open office, focus ▸, size ▸, on top, click-through, hide, quit', () => {
    expect(outlineWidgetMenu(buildWidgetMenuModel(base))).toEqual([
      '形态 >',
      '  [ ] 迷你办公室',
      '  [x] 同事横排',
      '  [ ] 极简状态条',
      '(全部已阅)',
      '打开办公室',
      '---',
      '专注 >',
      '  30 分钟',
      '  1 小时',
      '  到今天结束',
      '  [x] 关闭',
      '大小 >',
      '  [ ] 小',
      '  [x] 中',
      '  [ ] 大',
      '[x] 置顶',
      '[x] 点击穿透',
      '---',
      '隐藏挂件',
      '退出'
    ]);
  });

  it('agent items come first; mark-seen needs a delivery; demo agents cannot be resumed', () => {
    const plain = buildWidgetMenuModel({ ...base, agent: agent({ entrypoint: 'cli' }) });
    expect(outlineWidgetMenu(plain).slice(0, 6)).toEqual(['小橙', '打开详情', '(标记已阅)', '复制恢复命令', '在终端继续', '---']);
    // (v0.3.0) "continue in terminal" only for a session that runs in one
    for (const entrypoint of ['claude-desktop', 'claude-vscode', undefined]) {
      const other = buildWidgetMenuModel({ ...base, agent: agent(entrypoint ? { entrypoint } : {}) });
      expect(outlineWidgetMenu(other).slice(0, 5), String(entrypoint)).toEqual(['小橙', '打开详情', '(标记已阅)', '复制恢复命令', '---']);
    }
    const delivered = buildWidgetMenuModel({
      ...base,
      locale: 'en',
      deliveries: { a1: NOW },
      agent: agent({ displayName: 'R&D', entrypoint: 'cli', delivery: { at: NOW, durationSec: 60, edits: 1, commands: 0 } })
    });
    expect(outlineWidgetMenu(delivered).slice(0, 5)).toEqual(['R&&D', 'Open Details', 'Mark as Seen', 'Copy Resume Command', 'Continue in Terminal']);
    expect(outlineWidgetMenu(delivered)).toContain('Mark All as Seen');
    // (WP10) the mark-seen actions carry what the menu was built for: the delivery's time, the
    // build time for "all" (a delivery arriving while the menu is open stays unseen)
    const actionOf = (label: string) => {
      const i = delivered.find((x) => x.kind === 'item' && x.label === label);
      return i?.kind === 'item' ? i.action : undefined;
    };
    expect(actionOf('Mark as Seen')).toEqual({ type: 'agentAck', agentId: 'a1', at: NOW });
    expect(actionOf('Mark All as Seen')).toEqual({ type: 'ackAll', seen: { a1: NOW } });
    const demo = buildWidgetMenuModel({ ...base, agent: agent({ origin: 'demo', entrypoint: 'cli' }) });
    // (v0.3.0) the header says the person is a demo
    expect(outlineWidgetMenu(demo).slice(0, 5)).toEqual(['小橙（演示）', '打开详情', '(标记已阅)', '(复制恢复命令)', '---']);
    const first = demo[1];
    expect(first?.kind === 'item' && first.action).toEqual({ type: 'agentDetail', agentId: 'a1' });
  });

  it('(WP10) "Mark all as seen" marks exactly the deliveries the menu showed, not one that appeared while it was open', async () => {
    let t = NOW;
    const reg = new AgentRegistry({ now: () => t, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
    reg.finishInitialLoad(t);
    const send = (body: NormalizedEventBody, sessionId: string, at: number, source: NormalizedEvent['source']) =>
      reg.ingest({ ...body, ref: { sessionId }, at, source } as NormalizedEvent);
    // A delivered; B's Stop hook beat its transcript (no delivery yet)
    send({ type: 'user.prompt', text: 'a' }, 'A', t, 'hook');
    send({ type: 'assistant.text', text: 'Done A.' }, 'A', t + 10, 'transcript');
    send({ type: 'turn.end', reason: 'end_turn' }, 'A', t + 10, 'transcript');
    send({ type: 'user.prompt', text: 'b' }, 'B', t, 'hook');
    const T = t + 1000;
    t = T;
    send({ type: 'turn.end', reason: 'stop_hook' }, 'B', T, 'hook');
    await reg.whenSettled();
    expect(reg.get('B')!.delivery).toBeUndefined();
    // the menu is built
    t = T + 300;
    const deliveries = Object.fromEntries(reg.list().flatMap((a) => (a.delivery ? [[a.id, a.delivery.at]] : [])));
    const menu = buildWidgetMenuModel({ ...base, now: t, deliveries });
    const item = menu.find((i) => i.kind === 'item' && i.action.type === 'ackAll');
    const action = item?.kind === 'item' ? item.action : undefined;
    if (action?.type !== 'ackAll') throw new Error('no ackAll item');
    // B's reply is read while the menu is open: its delivery (turn end T < build time) appears
    t = T + 700;
    send({ type: 'assistant.text', text: 'Done B.' }, 'B', T - 100, 'transcript');
    await reg.whenSettled();
    expect(reg.get('B')!.delivery).toBeDefined();
    // the click, as shell/index.ts runs it
    t = T + 2500;
    for (const [id, at] of Object.entries(action.seen)) reg.acknowledge(id, at);
    expect(reg.get('A')!.delivery).toBeUndefined();
    expect(reg.get('B')!.delivery).toBeDefined();
  });

  it('focus actions: 30 min, 1 hour, end of the local day, off; the active focus shows its end time', () => {
    const items = sub(buildWidgetMenuModel(base), '专注');
    const actions = items.flatMap((i) => (i.kind === 'item' || i.kind === 'radio' ? [i.action] : []));
    expect(actions).toEqual([
      { type: 'focus', until: NOW + 30 * 60_000 },
      { type: 'focus', until: NOW + 60 * 60_000 },
      { type: 'focus', until: new Date(2026, 5, 4, 0, 0, 0).getTime() },
      { type: 'focus', until: null }
    ]);
    const on = buildWidgetMenuModel({ ...base, focusUntil: NOW + 30 * 60_000 });
    const focusItems = sub(on, '专注中');
    expect(focusItems[0]).toEqual({ kind: 'header', label: '专注到 14:40' });
    expect(focusItems.at(-1)).toMatchObject({ kind: 'radio', checked: false });
    // expired focus = off
    expect(outlineWidgetMenu(buildWidgetMenuModel({ ...base, focusUntil: NOW - 1 }))).toContain('专注 >');
  });

  it('form and size radios carry their actions', () => {
    const forms = sub(buildWidgetMenuModel({ ...base, form: 'pill' }), '形态');
    expect(forms.map((i) => (i.kind === 'radio' ? [i.action, i.checked] : null))).toEqual([
      [{ type: 'form', form: 'office' }, false],
      [{ type: 'form', form: 'roster' }, false],
      [{ type: 'form', form: 'pill' }, true]
    ]);
    const sizes = sub(buildWidgetMenuModel({ ...base, scale: 3 }), '大小');
    expect(sizes.map((i) => (i.kind === 'radio' ? i.action : null))).toEqual([
      { type: 'scale', scale: 1 },
      { type: 'scale', scale: 2 },
      { type: 'scale', scale: 3 }
    ]);
  });

  it('helpers', () => {
    expect(endOfLocalDay(NOW)).toBe(new Date(2026, 5, 4).getTime());
    expect(isFocusActive(undefined, NOW)).toBe(false);
    expect(isFocusActive(0, NOW)).toBe(false);
    expect(isFocusActive(NOW + 1, NOW)).toBe(true);
  });
});
