/**
 * Layer (d) of the state core — the view model for the windows: what the per-session state looks
 * like to the outside (`AgentSnapshot`, `OfficeStats`, the staff directory's `AgentPresence`, the
 * default text of a feed item). Read only; never changes state. PURE TS.
 */
import type { AgentSnapshot, FeedKind, OfficeStats, TokenUsage } from '@shared/types';
import type { AgentState } from './agentState';
import type { AgentPresence } from './identity';

/** The snapshot of `a` as the windows get it (cached on the state until it changes). */
export function snapshotOf(a: AgentState, displayName: string): AgentSnapshot {
  if (a.snapCache) return a.snapCache;
  const s: AgentSnapshot = {
    id: a.id,
    sessionId: a.ref.sessionId,
    kind: a.kind,
    origin: a.origin,
    displayName,
    avatarSeed: a.identity?.seed ?? a.avatarSeed,
    project: { ...a.project },
    status: a.status,
    activity: a.activity,
    statusSince: a.statusSince,
    usage: { ...a.usage },
    counters: { ...a.counters },
    createdAt: a.createdAt,
    lastActivityAt: a.lastActivityAt
  };
  if (a.ref.subagentId) s.subagentId = a.ref.subagentId;
  if (a.parentId) s.parentId = a.parentId;
  if (a.role) s.role = a.role;
  if (a.title) s.title = a.title;
  if (a.firstPrompt) s.firstPrompt = a.firstPrompt;
  if (a.lastPrompt) s.lastPrompt = a.lastPrompt;
  if (a.lastText) s.lastText = a.lastText;
  if (a.model) s.model = a.model;
  if (a.permissionMode) s.permissionMode = a.permissionMode;
  if (a.currentTool) s.currentTool = { ...a.currentTool };
  if (a.waiting) s.waiting = { ...a.waiting };
  if (a.lastError) s.lastError = a.lastError;
  if (a.todos) s.todos = a.todos.map((t) => ({ ...t }));
  if (a.turnStartedAt !== undefined) s.turnStartedAt = a.turnStartedAt;
  if (a.claudeVersion) s.claudeVersion = a.claudeVersion;
  if (a.entrypoint) s.entrypoint = a.entrypoint;
  if (a.configDir) s.configDir = a.configDir;
  if (a.liveText) s.liveText = { ...a.liveText };
  if (a.unconfirmedSince !== undefined && a.status === 'working') s.unconfirmedSince = a.unconfirmedSince;
  if (a.identity) {
    s.staffId = a.identity.staffId;
    s.departmentId = a.identity.departmentId;
  }
  if (a.delivery) {
    s.delivery = {
      ...a.delivery,
      ...(a.delivery.files ? { files: [...a.delivery.files] } : {}),
      ...(a.delivery.items ? { items: a.delivery.items.map((i) => ({ ...i })) } : {})
    };
  }
  a.snapCache = s;
  return s;
}

/** Today's totals as the registry keeps them. */
export interface TodayTotals {
  usage: TokenUsage;
  toolCalls: number;
  edits: number;
  commands: number;
  deliveries: number;
  sessions: Set<string>;
}

/** The office counts: agents by status, and today's totals. */
export function statsOf(agents: Iterable<AgentState>, today: TodayTotals): OfficeStats {
  const s: OfficeStats = {
    working: 0,
    waiting: 0,
    idle: 0,
    offline: 0,
    total: 0,
    today: {
      usage: { ...today.usage },
      toolCalls: today.toolCalls,
      sessions: today.sessions.size,
      edits: today.edits,
      commands: today.commands,
      deliveries: today.deliveries
    }
  };
  for (const a of agents) {
    s.total++;
    switch (a.status) {
      case 'working':
        s.working++;
        break;
      case 'waiting':
        s.waiting++;
        break;
      case 'done':
      case 'idle':
      case 'resting':
        s.idle++;
        break;
      case 'offline':
        s.offline++;
        break;
      default:
        break;
    }
  }
  return s;
}

/** (WP12) The light view of an agent the staff directory binds people with. */
export function presenceOf(a: AgentState, displayName: string, baseName: string): AgentPresence {
  const p: AgentPresence = {
    id: a.id,
    kind: a.kind,
    origin: a.origin,
    status: a.status,
    createdAt: a.createdAt,
    lastActivityAt: a.lastActivityAt,
    cwd: a.project.cwd,
    avatarSeed: a.avatarSeed,
    displayName,
    baseName
  };
  if (a.role) p.role = a.role;
  if (a.parentId) p.parentId = a.parentId;
  if (a.identity) p.identity = { ...a.identity };
  return p;
}

/** The default (English) text of a feed item; the windows translate from `kind` + `params`. */
export function feedText(kind: FeedKind, name: string, p: Record<string, string | number>): string {
  const s = (k: string): string => (p[k] === undefined ? '' : String(p[k]));
  switch (kind) {
    case 'arrived':
      return `${name} arrived${s('project') ? ` (${s('project')})` : ''}`;
    case 'left':
      return `${name} left${s('project') ? ` (${s('project')})` : ''}`;
    case 'finished':
      return `${name} finished${s('title') ? ` "${s('title')}"` : ''} in ${s('durationSec')}s`;
    case 'waiting':
      switch (s('reason')) {
        case 'permission':
          return `${name} needs your permission${s('tool') ? ` for ${s('tool')}` : ''}`;
        case 'question':
          return `${name} has a question${s('message') ? `: ${s('message')}` : ''}`;
        case 'input':
          return `${name} is waiting for your input`;
        default:
          return `${name} is waiting for you`;
      }
    case 'error':
      return `${name} hit an error${s('message') ? `: ${s('message')}` : ''}`;
    case 'subagent':
      return `${name} started subagent ${s('child')}${s('description') ? `: ${s('description')}` : ''}`;
    case 'tool':
      return `${name} is editing ${s('summary') || s('tool')}`;
    case 'prompt':
      return `${name} got a new task: ${s('text')}`;
    default:
      return name;
  }
}
