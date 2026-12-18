import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, AgentStatus, OfficeStats } from '../../../src/shared/types';
import { agentMenuLabel, buildTrayMenuModel, MAX_TRAY_AGENTS, trayAgents, trayTooltip } from '../../../src/main/shell/trayMenu';

let seq = 0;
function agent(status: AgentStatus, over: Partial<AgentSnapshot> = {}): AgentSnapshot {
  seq += 1;
  return {
    id: `agent-${seq}`,
    sessionId: `s-${seq}`,
    kind: 'main',
    origin: 'external',
    displayName: `Agent ${seq}`,
    avatarSeed: seq,
    project: { cwd: '/w', name: 'w' },
    status,
    activity: 'none',
    statusSince: 0,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
    counters: {},
    createdAt: 0,
    lastActivityAt: seq,
    capabilities: {},
    ...over
  } as AgentSnapshot;
}

const stats = (working = 1, waiting = 2, idle = 3): OfficeStats =>
  ({ working, waiting, idle, offline: 0, total: working + waiting + idle }) as OfficeStats;

describe('tray menu model', () => {
  it('empty office: header, empty note, actions, widget toggle state', () => {
    const items = buildTrayMenuModel({ agents: [], stats: stats(0, 0, 0), locale: 'en', widgetEnabled: true });
    expect(items).toEqual([
      { kind: 'header', label: '0 need you · 0 to review · 0 working' },
      { kind: 'header', label: 'Nobody is in the office yet' },
      { kind: 'separator' },
      { kind: 'action', action: 'showMain', label: 'Show Office' },
      { kind: 'toggle', action: 'toggleWidget', label: 'Desktop Widget', checked: true },
      { kind: 'action', action: 'dispatch', label: 'Dispatch Task…' },
      { kind: 'separator' },
      { kind: 'action', action: 'quit', label: 'Quit Agent Office' }
    ]);
    const zh = buildTrayMenuModel({ agents: [], stats: stats(), locale: 'zh-CN', widgetEnabled: false });
    expect(zh[0]).toEqual({ kind: 'header', label: '等你 0 · 交付 0 · 工作中 0' });
    expect(zh.find((i) => i.kind === 'toggle')).toMatchObject({ label: '桌面挂件', checked: false });
    expect(zh.at(-1)).toEqual({ kind: 'action', action: 'quit', label: '退出 Agent Office' });
  });

  it('offers "restart to update" when an update is ready', () => {
    const zh = buildTrayMenuModel({ agents: [], stats: stats(), locale: 'zh-CN', widgetEnabled: false, updateReadyVersion: '0.1.42' });
    expect(zh.slice(-2)).toEqual([
      { kind: 'action', action: 'installUpdate', label: '重启以更新到 v0.1.42' },
      { kind: 'action', action: 'quit', label: '退出 Agent Office' }
    ]);
  });

  it('lists present main agents in attention order: needs me first, then deliveries, working, calm', () => {
    const idleOld = agent('idle', { lastActivityAt: 1 });
    const working = agent('working', { lastActivityAt: 5 });
    const waiting = agent('waiting', { lastActivityAt: 2 });
    const idleNew = agent('idle', { lastActivityAt: 9 });
    const offline = agent('offline');
    const sub = agent('working', { kind: 'subagent' });
    const ordered = trayAgents([idleOld, working, waiting, idleNew, offline, sub]);
    // a subagent whose parent is unknown keeps its own entry (never lost)
    expect(ordered.map((e) => e.agent.id)).toEqual([waiting.id, working.id, sub.id, idleNew.id, idleOld.id]);

    const err = agent('error', { statusSince: 5 });
    const maybe = agent('waiting', { waiting: { reason: 'permission', since: 0, certain: false } } as Partial<AgentSnapshot>);
    const delivered = agent('done', { title: 'parser', delivery: { at: 10, durationSec: 60, edits: 1, commands: 0 } });
    const items = buildTrayMenuModel({ agents: [idleOld, delivered, maybe, err, working, waiting], locale: 'zh-CN', widgetEnabled: false });
    expect(items[0]).toEqual({ kind: 'header', label: '等你 1 · 出错 1 · 可能在等 1 · 交付 1 · 工作中 1' });
    expect(items.filter((i) => i.kind === 'agent').map((i) => (i.kind === 'agent' ? i.label.slice(0, 2) : ''))).toEqual(['! ', '× ', '? ', '✓ ', '● ', '○ ']);
    expect(items.find((i) => i.kind === 'agent' && i.agentId === delivered.id)).toMatchObject({ label: `✓ ${delivered.displayName} — 交付：parser` });
  });

  it('a subagent waiting for permission escalates its parent, named in the label', () => {
    const parent = agent('working', { displayName: '小橙' });
    const kid = agent('waiting', {
      kind: 'subagent',
      parentId: parent.id,
      displayName: '豆芽',
      waiting: { reason: 'permission', since: 0, certain: true, approval: { requestId: 'r', toolName: 'Bash', summary: 'ls', input: {}, createdAt: 0 } }
    } as Partial<AgentSnapshot>);
    const items = buildTrayMenuModel({ agents: [parent, kid], locale: 'en', widgetEnabled: false });
    const agents = items.filter((i) => i.kind === 'agent');
    // (WP9) the item opens the intern that needs the user, as the top bar does
    expect(agents).toEqual([{ kind: 'agent', agentId: kid.id, label: '! 小橙 — 豆芽: Needs you · Bash' }]);
  });

  it('(WP9) calm agents read idle or resting, never "just finished"; an unseen delivery reads 交付待看', () => {
    const done = agent('done', { displayName: '小橙' });
    const resting = agent('resting', { displayName: '小蓝' });
    const idle = agent('idle', { displayName: '小绿' });
    expect(agentMenuLabel(done, 'zh-CN')).toBe('○ 小橙 — 空闲');
    expect(agentMenuLabel(done, 'en')).toBe('○ 小橙 — Idle');
    expect(agentMenuLabel(resting, 'zh-CN')).toBe('○ 小蓝 — 休息中');
    expect(agentMenuLabel(idle, 'zh-CN')).toBe('○ 小绿 — 空闲');
    const delivered = agent('done', { displayName: '小橙', delivery: { at: 1, durationSec: 60, edits: 1, commands: 0 } });
    expect(agentMenuLabel(delivered, 'zh-CN')).toMatch(/交付待看$/);
    expect(agentMenuLabel(delivered, 'en')).toMatch(/To review$/);
  });

  it(`caps the list at ${MAX_TRAY_AGENTS} with a "more" entry`, () => {
    const many = Array.from({ length: MAX_TRAY_AGENTS + 3 }, () => agent('idle'));
    const items = buildTrayMenuModel({ agents: many, stats: stats(), locale: 'en', widgetEnabled: false });
    expect(items.filter((i) => i.kind === 'agent')).toHaveLength(MAX_TRAY_AGENTS);
    expect(items.find((i) => i.kind === 'more')).toEqual({ kind: 'more', label: '3 more…' });
  });

  it('agent labels: glyph, name, activity + tool summary, waiting tool, clipping, & escaping', () => {
    const w = agent('working', {
      displayName: '小橙',
      activity: 'writing',
      currentTool: { id: 't', name: 'Edit', summary: 'App.tsx', startedAt: 0 } as AgentSnapshot['currentTool']
    });
    expect(agentMenuLabel(w, 'zh-CN')).toBe('● 小橙 — 写代码 App.tsx');
    expect(agentMenuLabel(w, 'en')).toBe('● 小橙 — Writing App.tsx');

    const wait = agent('waiting', {
      displayName: 'Bob',
      waiting: { reason: 'permission', since: 0, certain: true, approval: { requestId: 'r', toolName: 'Bash', summary: 'ls', input: { command: 'ls' }, createdAt: 0 } }
    } as Partial<AgentSnapshot>);
    expect(agentMenuLabel(wait, 'en')).toBe('! Bob — Needs you · Bash');

    const amp = agent('idle', { displayName: 'R&D' });
    expect(agentMenuLabel(amp, 'en')).toMatch(/^○ R&&D — /);

    const long = agent('working', { displayName: 'x', activity: 'thinking', currentTool: { id: 't', name: 'Bash', summary: 'y'.repeat(200), startedAt: 0 } as AgentSnapshot['currentTool'] });
    const label = agentMenuLabel(long, 'en');
    expect(label.length).toBe(60);
    expect(label.endsWith('…')).toBe(true);
  });

  it('(v0.3.0) demo people are named as a demo in the header, labels and tooltip', () => {
    const demoWait = agent('waiting', { displayName: 'Demo A', origin: 'demo' });
    const demoWork = agent('working', { displayName: 'Demo B', origin: 'demo' });
    const real = agent('working', { displayName: 'Real' });
    const zh = buildTrayMenuModel({ agents: [demoWait, demoWork, real], locale: 'zh-CN', widgetEnabled: false });
    expect(zh[1]).toEqual({ kind: 'header', label: '演示模式：其中 2 位是演示员工，不是真实会话' });
    const labels = zh.filter((i) => i.kind === 'agent').map((i) => (i.kind === 'agent' ? i.label : ''));
    expect(labels).toEqual([expect.stringMatching(/^! Demo A（演示） — /), expect.stringMatching(/^● Demo B（演示） — /), expect.stringMatching(/^● Real — /)]);
    expect(trayTooltip([demoWait, real], 'zh-CN')).toBe('Agent Office · 1 人等你 · 0 份交付 · 演示中：1 位是演示员工，不是真实会话');
    expect(trayTooltip([demoWait], 'en')).toBe('Agent Office · 1 need you · 0 to review · Demo: 1 demo people, not real sessions');
    expect(agentMenuLabel(demoWork, 'en')).toMatch(/^● Demo B \(demo\) — /);
    // no demo people: no demo line, unchanged tooltip
    const plain = buildTrayMenuModel({ agents: [real], locale: 'zh-CN', widgetEnabled: false });
    expect(plain.some((i) => i.kind === 'header' && i.label.includes('演示'))).toBe(false);
    expect(trayTooltip([real], 'zh-CN')).not.toContain('演示');
  });

  it('tooltip: who needs me and how many deliveries wait', () => {
    const list = [agent('waiting'), agent('error'), agent('done', { delivery: { at: 1, durationSec: 1, edits: 0, commands: 0 } }), agent('working')];
    expect(trayTooltip(list, 'zh-CN')).toBe('Agent Office · 1 人等你 · 1 人出错 · 1 份交付');
    expect(trayTooltip(list, 'en')).toBe('Agent Office · 1 need you · 1 error · 1 to review');
    expect(trayTooltip([agent('working')], 'zh-CN')).toBe('Agent Office · 0 人等你 · 0 份交付 · 1 人工作中');
  });

  it('(WP9) tooltip and header count certain and guessed waits apart', () => {
    const maybe = agent('waiting', { displayName: 'M', waiting: { reason: 'permission', certain: false } } as Partial<AgentSnapshot>);
    const list = [agent('waiting'), maybe];
    expect(trayTooltip(list, 'zh-CN')).toBe('Agent Office · 1 人等你 · 1 人可能在等你 · 0 份交付');
    expect(trayTooltip(list, 'en')).toBe('Agent Office · 1 need you · 1 may need you · 0 to review');
    const model = buildTrayMenuModel({ agents: list, locale: 'zh-CN', widgetEnabled: false });
    expect(model[0]).toEqual({ kind: 'header', label: '等你 1 · 可能在等 1 · 交付 0 · 工作中 0' });
    expect(agentMenuLabel(maybe, 'zh-CN')).toMatch(/^\? M — 可能在等你/);
    const quiet = agent('working', { displayName: 'Q', unconfirmedSince: 1 });
    expect(agentMenuLabel(quiet, 'zh-CN')).toBe('? Q — 暂时无法确认');
  });

  it('(WP9) errors are counted apart from waits, never worded as "等你"', () => {
    const maybe = agent('waiting', { waiting: { reason: 'permission', certain: false } } as Partial<AgentSnapshot>);
    const list = [agent('waiting'), agent('error'), maybe];
    expect(trayTooltip(list, 'zh-CN')).toBe('Agent Office · 1 人等你 · 1 人出错 · 1 人可能在等你 · 0 份交付');
    expect(trayTooltip(list, 'en')).toBe('Agent Office · 1 need you · 1 error · 1 may need you · 0 to review');
    expect(trayTooltip([agent('error')], 'zh-CN')).toBe('Agent Office · 0 人等你 · 1 人出错 · 0 份交付');
    expect(buildTrayMenuModel({ agents: list, locale: 'en', widgetEnabled: false })[0]).toEqual({
      kind: 'header',
      label: '1 need you · 1 error · 1 may need you · 0 to review · 0 working'
    });
  });

  it('(WP9) English counts errors in the singular and plural like the other surfaces; Chinese unchanged', () => {
    const two = [agent('error'), agent('error')];
    expect(trayTooltip(two, 'en')).toBe('Agent Office · 0 need you · 2 errors · 0 to review');
    expect(buildTrayMenuModel({ agents: two, locale: 'en', widgetEnabled: false })[0]).toEqual({
      kind: 'header',
      label: '0 need you · 2 errors · 0 to review · 0 working'
    });
    expect(buildTrayMenuModel({ agents: [two[0]!], locale: 'en', widgetEnabled: false })[0]).toEqual({
      kind: 'header',
      label: '0 need you · 1 error · 0 to review · 0 working'
    });
    expect(trayTooltip(two, 'zh-CN')).toBe('Agent Office · 0 人等你 · 2 人出错 · 0 份交付');
    expect(buildTrayMenuModel({ agents: two, locale: 'zh-CN', widgetEnabled: false })[0]).toMatchObject({ label: '等你 0 · 出错 2 · 交付 0 · 工作中 0' });
  });
});

describe('tray menu: board mode (v0.3.0)', () => {
  const toggles = (board?: { phase: 'off' | 'shown' | 'waiting'; available: boolean }, locale: 'en' | 'zh-CN' = 'en') =>
    buildTrayMenuModel({ agents: [], locale, widgetEnabled: false, ...(board ? { board } : {}) }).filter((i) => i.kind === 'toggle');

  it('no board input: no item (callers that do not know about it)', () => {
    expect(toggles().map((i) => i.kind === 'toggle' && i.action)).toEqual(['toggleWidget']);
  });

  it('sits right after the widget toggle; checked while on', () => {
    expect(toggles({ phase: 'off', available: true })).toEqual([
      { kind: 'toggle', action: 'toggleWidget', label: 'Desktop Widget', checked: false },
      { kind: 'toggle', action: 'toggleBoard', label: 'Board on Second Display', checked: false, enabled: true }
    ]);
    expect(toggles({ phase: 'shown', available: true })[1]).toMatchObject({ checked: true, enabled: true });
    expect(toggles({ phase: 'shown', available: true }, 'zh-CN')[1]).toMatchObject({ label: '副屏模式' });
  });

  it('waiting for its display: says so, stays checked and can be turned off', () => {
    expect(toggles({ phase: 'waiting', available: false }, 'zh-CN')[1]).toEqual({
      kind: 'toggle',
      action: 'toggleBoard',
      label: '副屏模式（显示器未连接）',
      checked: true,
      enabled: true
    });
  });

  it('off with no display to put it on: disabled', () => {
    expect(toggles({ phase: 'off', available: false })[1]).toMatchObject({ checked: false, enabled: false });
  });
});
