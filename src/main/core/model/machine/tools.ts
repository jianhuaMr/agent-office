/**
 * State machine, tool calls: a call starts, ends (succeeded / failed / refused / stopped), is
 * counted once whatever order its start and end arrive in (docs/STATE-TABLE.md rows tool.*), plus
 * the token usage and the todo list a session reports. PURE TS.
 */
import type { NormalizedEvent } from '@shared/events';
import { classifyTool, isInterruptedToolResult, summarizeToolInput } from '@shared/tools';
import type { TodoItem, ToolCall } from '@shared/types';
import type { AgentState, Delegation, EarlyEnd, Live } from '../agentState';
import { REGISTRY_TIMING } from '../config';
import { addUsage, clip, str, TODO_STATUSES } from '../helpers';
import { holdsWindow, isStale, ofPreviousTurn, sameCall } from '../intake';
import { WaitLayer } from './waits';

export class ToolLayer extends WaitLayer {
  protected onToolStart(a: AgentState, e: Extract<NormalizedEvent, { type: 'tool.start' }>, live: Live): void {
    const id = typeof e.toolUseId === 'string' ? e.toolUseId : '';
    const name = typeof e.name === 'string' && e.name ? e.name : 'unknown';
    if (!id || a.knownToolIds.has(id)) return; // idempotent across sources
    a.knownToolIds.add(id);
    // already ended (async hooks: PostToolUse can overtake PreToolUse) → record it as a finished
    // call (so it counts exactly as if the events had come in order), but never open it
    if (a.endedToolIds.has(id)) {
      const end = a.earlyEnds.get(id);
      a.earlyEnds.delete(id);
      if (end) this.recordFinishedTool(a, id, name, e, end, live);
      // (v0.3.0) a PermissionRequest guess about this very call: it was decided (it ended)
      const g = a.hookGuess?.tool;
      if (end && g && a.status === 'waiting' && a.waiting?.certain === false && a.waitToolId === undefined && sameCall(a.tools.get(id) ?? { name, summary: summarizeToolInput(name, e.input) }, g)) {
        this.clearWaiting(a, { ...e, at: Math.max(e.at, a.waitingSince) }, 'always');
      }
      return;
    }
    // a lagging source reporting a tool of an already closed turn: (v0.3.0) record the call (it
    // counts, its result settles it), never reopen the turn
    if (isStale(a, e.at, e.source)) {
      if (a.status !== 'offline') {
        this.addTool(a, id, name, e);
        a.toolInputs.set(id, e.input);
        this.noteDelegation(a, id, name, e);
      }
      return;
    }
    this.bumpActivity(a, e.at, 'tool.start');
    const revived = this.reviveIfOffline(a, e.at, live);
    // (v0.3.0) a tool that starts within the reorder window of a certain wait may have started
    // before it (async hooks race): it does not clear the wait, it is what the wait is about
    const beforeWait = holdsWindow(a) && e.at < a.waitingSince + REGISTRY_TIMING.reorderWindowMs;
    if (!beforeWait) this.clearWaiting(a, e, 'movedOn');
    this.openTurnIfClosed(a, e.at);

    const tool = this.addTool(a, id, name, e);
    a.open.set(id, tool);
    a.toolInputs.set(id, e.input);
    a.currentTool = tool;
    const activity = tool.activity;
    this.noteDelegation(a, id, name, e);

    if (this.dialect.isQuestionTool(name)) {
      // the CLI shows the question and blocks until the user answers
      this.setWaiting(a, { reason: 'question', certain: true, message: tool.summary }, e.at, live, name, id, false, undefined, e.source);
    } else if (a.status !== 'waiting') {
      this.setStatus(a, 'working', e.at, live);
      a.activity = activity;
    } else if (beforeWait) {
      const g = a.waiting?.certain ? undefined : a.hookGuess?.tool;
      if (a.waitToolId === undefined && (!g || sameCall(tool, g))) a.waitToolId = id;
      this.syncActivityFromOpenTools(a);
    }

    // (WP9) no "edited X" here: the tool has only been proposed (it may still await permission,
    // be refused or fail). The edit feed and the counts follow a successful tool.end.
    if (live && revived) this.feedArrived(a, e.at, true);
  }

  /** a delegation call (dialect): remember it to link the subagent it starts */
  protected noteDelegation(a: AgentState, id: string, name: string, e: Extract<NormalizedEvent, { type: 'tool.start' }>): void {
    if (!this.dialect.isDelegationTool(name)) return;
    const input = (e.input && typeof e.input === 'object' ? e.input : {}) as Record<string, unknown>;
    const d: Delegation = { toolUseId: id, at: e.at };
    const desc = str(input.description);
    const type = str(input.subagent_type);
    if (desc) d.description = desc;
    if (type) d.subagentType = type;
    a.delegations.push(d);
    if (a.delegations.length > 100) a.delegations.shift();
    this.linkChildrenOf(a);
  }

  /** (WP9) a tool call record: attempts count at start (`toolCalls`), timeline entry */
  protected addTool(a: AgentState, id: string, name: string, e: Extract<NormalizedEvent, { type: 'tool.start' }>): ToolCall {
    const activity = classifyTool(name);
    const tool: ToolCall = { id, name, activity, summary: summarizeToolInput(name, e.input), startedAt: e.at };
    a.tools.set(id, tool);
    // (v0.3.0) its result counts in the unit of work it started in, even if it arrives after the
    // next prompt
    const work = ofPreviousTurn(a, e.source, e.at) ? a.prev?.work : a.work;
    if (work) a.toolWork.set(id, work);
    if (a.tools.size > 400) {
      const first = a.tools.keys().next();
      if (!first.done && !a.open.has(first.value)) {
        a.tools.delete(first.value);
        a.toolWork.delete(first.value);
      }
    }
    a.counters.toolCalls++;
    if (e.at >= this.day.start) {
      this.today.toolCalls++;
      this.statsDirty = true;
    }
    this.countSession(a, e.at);
    this.addTimeline(a, 'tool', `${name}${tool.summary && tool.summary !== name ? ` ${tool.summary}` : ''}`, e.at, tool);
    return tool;
  }

  /** (WP9) a tool whose end arrived before its start: record and settle it, state unchanged */
  protected recordFinishedTool(
    a: AgentState,
    id: string,
    name: string,
    e: Extract<NormalizedEvent, { type: 'tool.start' }>,
    end: EarlyEnd,
    live: Live
  ): void {
    if (e.at > a.lastActivityAt) a.lastActivityAt = e.at;
    const tool = this.addTool(a, id, name, e);
    this.settleTool(a, tool, e.input, end.at, end.isError, end.denied, end.interrupted, end.preview, live);
  }

  /**
   * (WP9) Mark a tool ended. Only a success counts as an edit / command and enters the unit of
   * work (delivery files) and today's stats; only a successful write produces "edited X".
   */
  protected settleTool(
    a: AgentState,
    t: ToolCall,
    input: unknown,
    at: number,
    isError: boolean,
    denied: boolean,
    interrupted: boolean,
    preview: string | undefined,
    live: Live
  ): void {
    t.endedAt = at;
    t.isError = isError || denied;
    if (denied) t.denied = true;
    a.open.delete(t.id);
    a.toolInputs.delete(t.id);
    // (v0.3.0) a call the person stopped (Esc while it ran) is not an error either
    // (docs/STATE-TABLE.md principle 3); it stays "did not succeed"
    const stopped = interrupted || (preview !== undefined && isInterruptedToolResult(preview));
    if (t.isError && !denied && !stopped) {
      a.counters.errors++;
      a.erroredToolIds.add(t.id);
    }
    this.updateToolTimeline(a, t, denied ? undefined : preview);
    const work = a.toolWork.get(t.id) ?? a.work;
    a.toolWork.delete(t.id);
    if (t.isError) return;
    if (t.activity === 'writing') a.counters.edits++;
    if (t.activity === 'running') a.counters.commands++;
    this.addToolToWork(a, t.name, t.activity, input, at, work);
    // (v0.3.0) the result of a turn that already ended (its end overtook it): that turn's delivery
    // includes it, as it would have in order
    if (work && work.endedAt !== undefined && a.kind === 'main') this.reconsiderEndedWork(a, work);
    if (at >= this.day.start && (t.activity === 'writing' || t.activity === 'running')) {
      if (t.activity === 'writing') this.today.edits++;
      else this.today.commands++;
      this.statsDirty = true;
    }
    if (live && t.activity === 'writing' && at - a.lastToolFeedAt >= REGISTRY_TIMING.toolFeedMs) {
      a.lastToolFeedAt = at;
      this.feed(a, 'tool', 'info', at, { tool: t.name, summary: t.summary, activity: t.activity });
    }
  }

  protected onToolEnd(a: AgentState, e: Extract<NormalizedEvent, { type: 'tool.end' }>, live: Live): void {
    const denied = e.denied === true;
    const interrupted = e.interrupted === true || (e.isError && e.preview !== undefined && isInterruptedToolResult(e.preview));
    const t = a.tools.get(e.toolUseId);
    if (typeof e.toolUseId === 'string' && e.toolUseId) {
      a.endedToolIds.add(e.toolUseId);
      // its start may still come (async hooks): keep the result for it
      if (!t && !a.knownToolIds.has(e.toolUseId)) {
        const early = a.earlyEnds.get(e.toolUseId);
        if (early) {
          // (v0.3.0) a second report of the same end: a refusal or a stop corrects a failure,
          // never the reverse
          if (denied && early.isError && !early.denied) early.denied = true;
          if (interrupted && early.isError && !early.denied) early.interrupted = true;
        } else {
          a.earlyEnds.set(e.toolUseId, { at: e.at, isError: !!e.isError, denied, interrupted, ...(e.preview ? { preview: e.preview } : {}) });
        }
        if (a.earlyEnds.size > 64) {
          const first = a.earlyEnds.keys().next();
          if (!first.done) a.earlyEnds.delete(first.value);
        }
      }
    }
    if (!t) return; // unknown (its start may still come)
    if (t.endedAt !== undefined) {
      // (v0.3.0) already ended: a refusal or a stop reported after a failure (hook first,
      // transcript later) corrects it — neither is an error (docs/STATE-TABLE.md rows tool.deny,
      // interrupt)
      if (denied && t.isError && !t.denied) {
        t.denied = true;
        this.updateToolTimeline(a, t);
      }
      if ((denied || interrupted) && a.erroredToolIds.has(t.id)) {
        a.erroredToolIds.delete(t.id);
        a.counters.errors = Math.max(0, a.counters.errors - 1);
      }
      return;
    }
    this.settleTool(a, t, a.toolInputs.get(t.id), e.at, !!e.isError, denied, interrupted, e.preview, live);
    if (a.status === 'offline') return;
    this.bumpActivity(a, e.at, 'tool.end');
    // the end of the call the wait is about resolves it, whatever the clocks say (a transcript
    // record can carry a time before a hook that arrived late)
    if (t.id === a.waitToolId && a.waiting) {
      // (v0.3.0) collaboration record: the asked call's own result says how the request ended
      const outcome = denied ? 'notRun' : interrupted ? 'stopped' : a.waiting.reason === 'question' ? 'answered' : 'ran';
      this.collab.resolved(a, outcome, Math.max(e.at, a.waitingSince), e.source, live);
      this.clearWaiting(a, { ...e, at: Math.max(e.at, a.waitingSince) }, 'always');
    } else if (a.longRun && t.id === a.longRun.toolId) {
      // (v0.3.0, row wait.long) the call of a "maybe running" request ended: now it is known
      const outcome = denied ? 'notRun' : interrupted ? 'stopped' : 'ran';
      this.collab.resolved(a, outcome, Math.max(e.at, a.longRun.since), e.source, live);
      a.longRun = undefined;
      this.clearWaiting(a, e, 'movedOn');
    } else this.clearWaiting(a, e, 'movedOn');
    if (a.currentTool?.id === t.id) a.currentTool = undefined;
    if (a.turnOpen && (a.status === 'working' || a.status === 'waiting')) {
      if (a.status !== 'waiting') this.setStatus(a, 'working', e.at, false);
      this.syncActivityFromOpenTools(a);
    } else if (!a.turnOpen) {
      a.currentTool = undefined;
    }
  }

  protected onUsage(a: AgentState, e: Extract<NormalizedEvent, { type: 'usage' }>): void {
    const mid = typeof e.messageId === 'string' ? e.messageId : '';
    if (!mid || a.usageIds.has(mid)) return;
    a.usageIds.add(mid);
    if (!e.usage || typeof e.usage !== 'object') return;
    addUsage(a.usage, e.usage);
    if (str(e.model)) a.model = e.model;
    if (e.at >= this.day.start) {
      addUsage(this.today.usage, e.usage);
      this.statsDirty = true;
    }
  }

  protected onTodos(a: AgentState, e: Extract<NormalizedEvent, { type: 'todos' }>): void {
    if (!Array.isArray(e.todos)) return;
    const todos: TodoItem[] = [];
    for (const t of e.todos.slice(0, 100)) {
      if (!t || typeof t !== 'object' || typeof t.content !== 'string') continue;
      const item: TodoItem = {
        content: clip(t.content, 300),
        status: TODO_STATUSES.has(t.status) ? t.status : 'pending'
      };
      if (str(t.activeForm)) item.activeForm = clip(t.activeForm as string, 300);
      todos.push(item);
    }
    a.todos = todos;
    if (a.status === 'offline') return;
    this.bumpActivity(a, e.at, 'todos');
    this.clearWaiting(a, e, 'movedOn');
  }
}
