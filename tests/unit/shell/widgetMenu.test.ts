import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '../../../src/shared/types';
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
    capabilities: { canMessage: false, canInterrupt: false, canApprove: false },
    ...over
  };
}

const base = { locale: 'zh-CN' as const, now: NOW, form: 'roster' as const, scale: 2, alwaysOnTop: true, clickThrough: true, anyDelivery: false };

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
      '  [x] 员工横排',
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
    const plain = buildWidgetMenuModel({ ...base, agent: agent() });
    expect(outlineWidgetMenu(plain).slice(0, 6)).toEqual(['小橙', '打开详情', '(标记已阅)', '复制恢复命令', '在终端继续', '---']);
    const delivered = buildWidgetMenuModel({
      ...base,
      locale: 'en',
      anyDelivery: true,
      agent: agent({ displayName: 'R&D', delivery: { at: NOW, durationSec: 60, edits: 1, commands: 0 } })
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
    expect(actionOf('Mark All as Seen')).toEqual({ type: 'ackAll', at: NOW });
    const demo = buildWidgetMenuModel({ ...base, agent: agent({ origin: 'demo' }) });
    expect(outlineWidgetMenu(demo).slice(0, 5)).toEqual(['小橙', '打开详情', '(标记已阅)', '(复制恢复命令)', '(在终端继续)']);
    const first = demo[1];
    expect(first?.kind === 'item' && first.action).toEqual({ type: 'agentDetail', agentId: 'a1' });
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
