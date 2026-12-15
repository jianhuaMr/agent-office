/**
 * Fake AgentSnapshot factory for the browser mock, the engine playground and renderer
 * tests. Deterministic (no Date.now()/Math.random() unless you pass them in).
 */
import type { AgentActivity, AgentSnapshot, AgentStatus, OfficeStats } from '@shared/types';

/** FNV-1a 32-bit — stable avatar seeds from ids. */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface FakeAgentInit extends Partial<AgentSnapshot> {
  id: string;
}

export function makeFakeAgent(init: FakeAgentInit, now = 1_765_000_000_000): AgentSnapshot {
  const status: AgentStatus = init.status ?? 'idle';
  const activity: AgentActivity = init.activity ?? (status === 'working' ? 'thinking' : 'none');
  const cwd = init.project?.cwd ?? '/home/dev/agent-office';
  const name = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
  return {
    sessionId: init.id,
    kind: 'main',
    origin: 'cli',
    displayName: init.id,
    avatarSeed: hashSeed(init.id),
    project: { key: cwd, cwd, name },
    statusSince: now - 60_000,
    usage: { input: 1200, output: 3400, cacheRead: 52_000, cacheWrite: 4_000 },
    counters: { toolCalls: 12, edits: 4, commands: 3, errors: 0, turns: 2 },
    createdAt: now - 3_600_000,
    lastActivityAt: now - 30_000,
    capabilities: { canMessage: false, canInterrupt: false, canApprove: false },
    ...init,
    status,
    activity
  };
}

/** One agent per on-screen status (offline excluded: offline agents leave the office). */
export function sampleAgents(now?: number): AgentSnapshot[] {
  const rows: [string, AgentStatus, AgentActivity, Partial<AgentSnapshot>][] = [
    ['小橙', 'working', 'writing', { currentTool: { id: 't1', name: 'Edit', activity: 'writing', summary: 'src/App.tsx', startedAt: 0 } }],
    ['阿蓝', 'waiting', 'running', { waiting: { reason: 'permission', certain: true, message: 'Bash: npm test' } }],
    ['Mochi', 'done', 'none', {}],
    ['豆豆', 'idle', 'none', {}],
    ['Pixel', 'resting', 'none', {}],
    ['小米', 'error', 'none', {}]
  ];
  return rows.map(([displayName, status, activity, extra], i) =>
    makeFakeAgent({ id: `sample-${i}`, displayName, status, activity, ...extra }, now)
  );
}

export function statsOf(agents: AgentSnapshot[]): OfficeStats {
  const count = (pred: (a: AgentSnapshot) => boolean): number => agents.filter(pred).length;
  return {
    working: count((a) => a.status === 'working'),
    waiting: count((a) => a.status === 'waiting'),
    idle: count((a) => a.status === 'done' || a.status === 'idle' || a.status === 'resting'),
    offline: count((a) => a.status === 'offline'),
    total: agents.length,
    today: {
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      toolCalls: 0,
      sessions: agents.length,
      edits: 0,
      commands: 0
    }
  };
}
