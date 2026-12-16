/**
 * A small living office for the browser mock: agents switch tools, finish turns, rest,
 * wait for approvals and get new prompts; feed items flow every few seconds. Driven by a
 * seeded PRNG so runs look alike. `freeze` keeps the initial setup and never ticks.
 */
import type { IpcEvents } from '@shared/ipc';
import type {
  AgentId,
  AgentSnapshot,
  AgentsUpdate,
  ApprovalDecision,
  DispatchSpec,
  FeedItem,
  OfficeStats,
  ProjectInfo,
  TimelineEntry
} from '@shared/types';
import { hashSeed, makeFakeAgent } from './fakeAgents';
import { buildCast, buildFeedBacklog, buildTimeline, deliverySummaryOf, feedItem, NAME_POOL, tool, WORK_STEPS } from './scenario';
import { enText, toEnglish } from './scenarioEn';
import { deliveryFor, liveTextFor } from './widgetPresets';

export type MockEmit = <C extends keyof IpcEvents>(channel: C, payload: IpcEvents[C]) => void;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SimState {
  /** ticks spent in the current phase */
  ticks: number;
  /** ticks this work phase lasts before finishing */
  workTicks: number;
  step: number;
}

export interface SimulationOptions {
  emit: MockEmit;
  living: boolean;
  /** start with nobody in the office */
  empty?: boolean;
  /** static agents instead of the scenario cast */
  agents?: AgentSnapshot[];
  tickMs?: number;
  /** English agent content (the scenario is authored in Chinese) */
  english?: boolean;
}

const TICK_MS = 2500;

export class OfficeSimulation {
  readonly agents = new Map<AgentId, AgentSnapshot>();
  private order: AgentId[] = [];
  private readonly timelines = new Map<AgentId, TimelineEntry[]>();
  private readonly sim = new Map<AgentId, SimState>();
  private seq = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly rnd = mulberry32(20261215);
  private readonly emit: MockEmit;
  private backlog: FeedItem[] = [];
  private requestCounter = 1;
  private dispatched = 0;
  private liveCounter = 0;
  /** deliveries produced today (`id@at`), kept after they are acknowledged, like main's count */
  private readonly deliveredToday = new Set<string>();

  private readonly tx = (s: string): string => (this.opts.english ? enText(s) : s);
  private readonly txDeep = <T,>(v: T): T => (this.opts.english ? toEnglish(v) : v);

  constructor(private readonly opts: SimulationOptions) {
    this.emit = opts.emit;
    if (opts.agents) this.setAll(opts.agents, false);
    else if (!opts.empty) this.populate('cli', false);
  }

  /* ------------------------------------------------------------ state */

  list(): AgentSnapshot[] {
    return this.order.map((id) => this.agents.get(id)).filter((a): a is AgentSnapshot => !!a);
  }

  stats(): OfficeStats {
    const list = this.list();
    const count = (pred: (a: AgentSnapshot) => boolean): number => list.filter(pred).length;
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let toolCalls = 0;
    let edits = 0;
    let commands = 0;
    const midnight = new Date().setHours(0, 0, 0, 0);
    for (const a of list) {
      if (a.delivery && a.kind === 'main' && a.delivery.at >= midnight) this.deliveredToday.add(`${a.id}@${a.delivery.at}`);
      usage.input += a.usage.input;
      usage.output += a.usage.output;
      usage.cacheRead += a.usage.cacheRead;
      usage.cacheWrite += a.usage.cacheWrite;
      toolCalls += a.counters.toolCalls;
      edits += a.counters.edits;
      commands += a.counters.commands;
    }
    return {
      working: count((a) => a.status === 'working'),
      waiting: count((a) => a.status === 'waiting'),
      idle: count((a) => a.status === 'done' || a.status === 'idle' || a.status === 'resting'),
      offline: count((a) => a.status === 'offline'),
      total: list.length,
      today: {
        usage,
        toolCalls,
        sessions: list.filter((a) => a.kind === 'main').length,
        edits,
        commands,
        deliveries: [...this.deliveredToday].filter((k) => Number(k.slice(k.lastIndexOf('@') + 1)) >= midnight).length
      }
    };
  }

  fullUpdate(): AgentsUpdate {
    return { seq: this.seq, full: this.list(), stats: this.stats() };
  }

  timeline(id: AgentId): TimelineEntry[] {
    return [...(this.timelines.get(id) ?? [])];
  }

  /** Feed items emitted once right after the UI connects (history + one fresh event). */
  takeBacklog(): FeedItem[] {
    const items = this.backlog;
    this.backlog = [];
    return items;
  }

  setAll(agents: AgentSnapshot[], notify = true): void {
    this.agents.clear();
    this.order = [];
    for (const a of agents) {
      this.agents.set(a.id, a);
      this.order.push(a.id);
    }
    if (notify) {
      this.seq += 1;
      this.emit('agents:update', this.fullUpdate());
    }
  }

  populate(origin: 'cli' | 'demo', notify = true): void {
    const now = Date.now();
    const cast = this.txDeep(buildCast({ now, origin })).map((a, i) => this.decorate(a, i, now));
    for (const a of cast) {
      this.timelines.set(a.id, this.txDeep(buildTimeline(a, now)));
      this.sim.set(a.id, { ticks: 0, workTicks: 10 + Math.floor(this.rnd() * 12), step: Math.floor(this.rnd() * WORK_STEPS.length) });
    }
    this.setAll(cast, notify);
    this.backlog = this.txDeep(buildFeedBacklog(cast, now));
    const blue = cast.find((a) => a.id === 'sess-blue');
    // one fresh live event so the toast stack has something to show
    if (blue) this.backlog.push(feedItem(blue, 'waiting', now, { reason: 'permission', tool: 'Bash', message: 'npm run test -- --coverage' }));
  }

  /** (WP8) live thoughts for working agents, an unseen delivery for finished ones */
  private decorate(a: AgentSnapshot, i: number, now: number): AgentSnapshot {
    const en = !!this.opts.english;
    if (a.status === 'working' && a.kind === 'main' && i % 3 !== 2) return { ...a, liveText: liveTextFor(i, now - 5_000, en) };
    // (WP10) the scenario's deliveries carry their reply in full: the summary follows the (translated) text
    if (a.delivery?.text) return { ...a, delivery: { ...a.delivery, summary: deliverySummaryOf(a.delivery.text) } };
    if (a.status === 'done') {
      const at = a.statusSince;
      return { ...a, delivery: deliveryFor(i, at, Math.round((at - (a.turnStartedAt ?? at - 240_000)) / 1000), en, a.project.cwd, a.origin === 'demo') };
    }
    return a;
  }

  /** (WP8) the user has seen the delivery ('all' = everyone's); `at` = the one they saw (a newer one stays) */
  acknowledge(id: AgentId | 'all', at?: number): void {
    const targets = (id === 'all' ? this.list() : [this.agents.get(id)]).filter(
      (a): a is AgentSnapshot => !!a?.delivery && (at === undefined || a.delivery.at <= at)
    );
    for (const a of targets) this.patch(a.id, { delivery: undefined });
  }

  clearDemo(): void {
    const keep = this.list().filter((a) => a.origin !== 'demo');
    this.setAll(keep);
  }

  private upsert(a: AgentSnapshot): void {
    const isNew = !this.agents.has(a.id);
    this.agents.set(a.id, a);
    if (isNew) this.order.push(a.id);
    this.seq += 1;
    this.emit('agents:update', { seq: this.seq, upserts: [a], stats: this.stats() });
  }

  private patch(id: AgentId, p: Partial<AgentSnapshot>): AgentSnapshot | undefined {
    const a = this.agents.get(id);
    if (!a) return undefined;
    const next: AgentSnapshot = { ...a, ...p };
    if (p.status && p.status !== a.status) next.statusSince = p.statusSince ?? Date.now();
    this.upsert(next);
    return next;
  }

  private addTimeline(id: AgentId, e: Omit<TimelineEntry, 'id'>): void {
    const list = this.timelines.get(id) ?? [];
    list.push({ id: `${id}#live${list.length}-${e.at}`, ...e });
    if (list.length > 300) list.splice(0, list.length - 300);
    this.timelines.set(id, list);
  }

  private feed(a: AgentSnapshot, kind: FeedItem['kind'], params: Record<string, string | number> = {}): void {
    this.emit('feed:item', feedItem(a, kind, Date.now(), params));
  }

  /* ------------------------------------------------------------ clock */

  start(): void {
    if (!this.opts.living || this.timer) return;
    this.timer = setInterval(() => this.tick(), this.opts.tickMs ?? TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick(): void {
    const now = Date.now();
    for (const a of this.list()) {
      const st = this.sim.get(a.id) ?? { ticks: 0, workTicks: 12, step: 0 };
      this.sim.set(a.id, st);
      st.ticks += 1;
      switch (a.status) {
        case 'working':
          this.tickWorking(a, st, now);
          break;
        case 'done':
          if (st.ticks >= 6) {
            this.patch(a.id, { status: 'idle', activity: 'none' });
            st.ticks = 0;
          }
          break;
        case 'idle':
          if (st.ticks >= 10 && this.rnd() < 0.3) this.newPrompt(a, st, now);
          break;
        case 'waiting':
          // uncertain (heuristic) waits clear on their own after a while
          if (!a.waiting?.approval && st.ticks >= 14) {
            this.patch(a.id, { status: 'working', waiting: undefined, lastActivityAt: now });
            st.ticks = 0;
          }
          break;
        case 'error':
          if (st.ticks >= 16 && this.rnd() < 0.2) this.newPrompt(a, st, now);
          break;
        default:
          break;
      }
    }
    this.maybeRequestApproval(now);
  }

  private tickWorking(a: AgentSnapshot, st: SimState, now: number): void {
    if (a.kind === 'main' && st.ticks >= st.workTicks && a.origin !== 'office') {
      this.finish(a, st, now);
      return;
    }
    if (a.kind === 'main' && this.rnd() < 0.35) {
      const k = this.liveCounter++;
      this.patch(a.id, { liveText: liveTextFor(k, now, !!this.opts.english, k % 3 === 0 ? 'text' : 'thinking') });
      return;
    }
    if (this.rnd() > 0.55) return;
    // end the current tool, start the next one
    const cur = a.currentTool;
    if (cur && !cur.endedAt) {
      const ended = { ...cur, endedAt: now };
      this.addTimeline(a.id, { at: cur.startedAt, kind: 'tool', text: cur.name, tool: ended });
    }
    st.step = (st.step + 1) % WORK_STEPS.length;
    const step = WORK_STEPS[st.step] ?? WORK_STEPS[0];
    if (!step) return;
    const next = tool(step.name, step.input(a.project.cwd), now);
    const grow = (n: number): number => Math.round(n * (0.6 + this.rnd()));
    const updated = this.patch(a.id, {
      activity: next.activity,
      currentTool: next,
      lastActivityAt: now,
      usage: {
        input: a.usage.input + grow(900),
        output: a.usage.output + grow(400),
        cacheRead: a.usage.cacheRead + grow(14_000),
        cacheWrite: a.usage.cacheWrite + grow(800)
      },
      counters: {
        ...a.counters,
        toolCalls: a.counters.toolCalls + 1,
        edits: a.counters.edits + (next.activity === 'writing' ? 1 : 0),
        commands: a.counters.commands + (next.activity === 'running' ? 1 : 0)
      }
    });
    if (updated && next.activity === 'writing' && this.rnd() < 0.6) {
      this.feed(updated, 'tool', { tool: next.name, summary: next.summary, activity: next.activity });
    }
  }

  private finish(a: AgentSnapshot, st: SimState, now: number): void {
    const durationSec = Math.round((now - (a.turnStartedAt ?? a.statusSince)) / 1000);
    const delivery = a.kind === 'main' ? deliveryFor(this.liveCounter++, now, durationSec, !!this.opts.english, a.project.cwd, a.origin === 'demo') : undefined;
    const done = this.patch(a.id, { status: 'done', activity: 'none', currentTool: undefined, liveText: undefined, delivery, lastActivityAt: now });
    st.ticks = 0;
    if (!done) return;
    this.addTimeline(a.id, { at: now, kind: 'status', text: 'done', status: 'done' });
    this.feed(done, 'finished', { durationSec: Math.round((now - (a.turnStartedAt ?? a.statusSince)) / 1000), title: a.title ?? '' });
  }

  private newPrompt(a: AgentSnapshot, st: SimState, now: number): void {
    const prompts = ['顺手把 README 里的截图也更新一下', 'Now add a regression test for this', '再检查一遍边界情况', 'Polish the error messages'];
    const text = this.tx(prompts[Math.floor(this.rnd() * prompts.length)] ?? prompts[0] ?? '');
    st.ticks = 0;
    st.workTicks = 10 + Math.floor(this.rnd() * 14);
    const next = this.patch(a.id, {
      status: 'working',
      activity: 'thinking',
      currentTool: undefined,
      liveText: undefined,
      delivery: undefined,
      lastPrompt: text,
      turnStartedAt: now,
      lastActivityAt: now,
      counters: { ...a.counters, turns: a.counters.turns + 1 }
    });
    this.addTimeline(a.id, { at: now, kind: 'prompt', text });
    if (next) this.feed(next, 'prompt', { text });
  }

  /** office agents that are idle get a new approval request now and then */
  private maybeRequestApproval(now: number): void {
    for (const a of this.list()) {
      if (a.origin !== 'office' || !a.capabilities.canApprove) continue;
      const st = this.sim.get(a.id);
      if (!st || a.status !== 'working' || st.ticks < 4 || this.rnd() > 0.25) continue;
      const requestId = `req-${++this.requestCounter}`;
      const input = { command: 'npm run lint -- --fix', description: 'Fix lint errors' };
      const waiting = this.patch(a.id, {
        status: 'waiting',
        activity: 'running',
        currentTool: tool('Bash', input, now),
        waiting: {
          reason: 'permission',
          certain: true,
          message: this.tx(`Claude 想要运行一条命令：${input.command}`),
          approval: { requestId, toolName: 'Bash', summary: input.command, input, createdAt: now }
        }
      });
      st.ticks = 0;
      if (waiting) {
        this.addTimeline(a.id, { at: now, kind: 'approval', text: this.tx(`Bash 请求执行：${input.command}`) });
        this.feed(waiting, 'waiting', { reason: 'permission', tool: 'Bash', message: input.command });
      }
    }
  }

  /* ------------------------------------------------------------ API operations */

  approve(id: AgentId, requestId: string, decision: ApprovalDecision): void {
    const a = this.agents.get(id);
    if (!a) throw new Error(`NOT_FOUND: no agent ${id}`);
    if (a.origin !== 'office') throw new Error('NOT_OFFICE_AGENT: not an office agent');
    if (a.waiting?.approval?.requestId !== requestId) throw new Error('NOT_FOUND: approval request expired');
    const now = Date.now();
    const st = this.sim.get(id);
    if (st) st.ticks = 0;
    if (decision.behavior === 'allow') {
      this.addTimeline(id, { at: now, kind: 'approval', text: this.tx(decision.always ? '已批准（本会话总是允许）' : '已批准') });
      this.patch(id, { status: 'working', waiting: undefined, lastActivityAt: now, currentTool: a.currentTool ? { ...a.currentTool, startedAt: now } : undefined });
    } else {
      this.addTimeline(id, { at: now, kind: 'approval', text: this.tx(decision.message ? `已拒绝：${decision.message}` : '已拒绝') });
      this.patch(id, { status: 'working', activity: 'thinking', waiting: undefined, currentTool: undefined, lastActivityAt: now });
    }
  }

  dispatch(spec: DispatchSpec, cliFound: boolean): AgentId {
    if (!cliFound) throw new Error('CLI_NOT_FOUND: Claude Code CLI was not found on this machine');
    if (!spec.cwd || !spec.cwd.startsWith('/')) throw new Error(`CWD_INVALID: ${spec.cwd} is not a directory`);
    const now = Date.now();
    const id = `office-${now.toString(36)}-${++this.dispatched}`;
    const name = spec.name?.trim() || this.tx(NAME_POOL[(this.dispatched - 1) % NAME_POOL.length] ?? 'Nova');
    const cwd = spec.cwd.replace(/\/+$/, '');
    const project: ProjectInfo = { key: cwd, cwd, name: cwd.split('/').pop() || cwd };
    const agent = makeFakeAgent(
      {
        id,
        displayName: name,
        avatarSeed: hashSeed(id),
        origin: 'office',
        role: spec.roleId,
        project,
        title: spec.prompt.split('\n')[0]?.slice(0, 40),
        firstPrompt: spec.prompt,
        lastPrompt: spec.prompt,
        model: spec.model && spec.model !== 'default' ? `claude-${spec.model}-4-5` : undefined,
        permissionMode: spec.permissionMode,
        status: 'working',
        activity: 'thinking',
        statusSince: now,
        turnStartedAt: now,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 1 },
        createdAt: now,
        lastActivityAt: now,
        capabilities: { canMessage: true, canInterrupt: true, canApprove: true },
        entrypoint: 'sdk-ts'
      },
      now
    );
    this.timelines.set(id, [{ id: `${id}#0`, at: now, kind: 'prompt', text: spec.prompt }]);
    this.sim.set(id, { ticks: 0, workTicks: 16, step: 0 });
    // the HTTP round trip + elevator ride: appear a moment later
    setTimeout(() => {
      this.upsert(agent);
      this.feed(agent, 'arrived', { project: project.name });
      this.feed(agent, 'prompt', { text: spec.prompt.slice(0, 120) });
    }, 250);
    return id;
  }

  send(id: AgentId, text: string): void {
    const a = this.requireOffice(id);
    const now = Date.now();
    this.addTimeline(id, { at: now, kind: 'prompt', text });
    const st = this.sim.get(id);
    if (st) st.ticks = 0;
    const next = this.patch(id, {
      status: a.status === 'waiting' ? 'waiting' : 'working',
      activity: a.status === 'waiting' ? a.activity : 'thinking',
      lastPrompt: text,
      lastActivityAt: now,
      delivery: undefined,
      turnStartedAt: a.status === 'working' || a.status === 'waiting' ? a.turnStartedAt : now
    });
    if (next) this.feed(next, 'prompt', { text: text.slice(0, 120) });
  }

  interrupt(id: AgentId): void {
    this.requireOffice(id);
    const now = Date.now();
    this.addTimeline(id, { at: now, kind: 'status', text: 'interrupted', status: 'idle' });
    this.patch(id, { status: 'idle', activity: 'none', currentTool: undefined, waiting: undefined, lastActivityAt: now });
  }

  stopAgent(id: AgentId): void {
    const a = this.requireOffice(id);
    const now = Date.now();
    this.addTimeline(id, { at: now, kind: 'status', text: 'offline', status: 'offline' });
    const next = this.patch(id, { status: 'offline', activity: 'none', currentTool: undefined, waiting: undefined, capabilities: { canMessage: false, canInterrupt: false, canApprove: false } });
    this.feed(next ?? a, 'left', { project: a.project.name });
  }

  rename(id: AgentId, name: string | null, fallback: string): void {
    if (!this.agents.has(id)) throw new Error(`NOT_FOUND: no agent ${id}`);
    this.patch(id, { displayName: name ?? fallback });
  }

  private requireOffice(id: AgentId): AgentSnapshot {
    const a = this.agents.get(id);
    if (!a) throw new Error(`NOT_FOUND: no agent ${id}`);
    if (a.origin !== 'office') throw new Error('NOT_OFFICE_AGENT: only office agents accept this');
    return a;
  }
}
