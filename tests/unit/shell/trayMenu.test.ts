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
      { kind: 'header', label: '0 working · 0 waiting · 0 idle' },
      { kind: 'header', label: 'Nobody is in the office yet' },
      { kind: 'separator' },
      { kind: 'action', action: 'showMain', label: 'Show Office' },
      { kind: 'toggle', action: 'toggleWidget', label: 'Desktop Widget', checked: true },
      { kind: 'action', action: 'dispatch', label: 'Dispatch Task…' },
      { kind: 'separator' },
      { kind: 'action', action: 'quit', label: 'Quit Agent Office' }
    ]);
    const zh = buildTrayMenuModel({ agents: [], stats: stats(), locale: 'zh-CN', widgetEnabled: false });
    expect(zh[0]).toEqual({ kind: 'header', label: '忙碌 1 · 等你 2 · 空闲 3' });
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

  it('lists main, non-offline agents: waiting first, then working, …, most recent first', () => {
    const idleOld = agent('idle', { lastActivityAt: 1 });
    const working = agent('working', { lastActivityAt: 5 });
    const waiting = agent('waiting', { lastActivityAt: 2 });
    const idleNew = agent('idle', { lastActivityAt: 9 });
    const offline = agent('offline');
    const sub = agent('working', { kind: 'subagent' });
    const ordered = trayAgents([idleOld, working, waiting, idleNew, offline, sub]);
    expect(ordered.map((a) => a.id)).toEqual([waiting.id, working.id, idleNew.id, idleOld.id]);

    const items = buildTrayMenuModel({ agents: [idleOld, working, waiting], stats: stats(), locale: 'en', widgetEnabled: false });
    expect(items.filter((i) => i.kind === 'agent').map((i) => (i.kind === 'agent' ? i.agentId : ''))).toEqual([
      waiting.id,
      working.id,
      idleOld.id
    ]);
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

  it('tooltip', () => {
    expect(trayTooltip(stats(4, 1, 0), 'en')).toBe('Agent Office · 4 working · 1 waiting · 0 idle');
  });
});
