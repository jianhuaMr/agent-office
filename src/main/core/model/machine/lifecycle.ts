/**
 * State machine, session lifecycle: a session (or subagent) comes into the office, reports its
 * metadata, ends (SessionEnd, or a persisted end replayed after a restart) and what a late signal
 * of an ended session may still do (docs/STATE-TABLE.md column ended, docs/TRUST.md §2.2). PURE TS.
 */
import { agentIdOf, type NormalizedEvent } from '@shared/events';
import type { AgentOrigin } from '@shared/types';
import type { AgentState, Live } from '../agentState';
import { REGISTRY_TIMING } from '../config';
import { BoundedSet, clip, clipLine, projectFromCwd, str, zeroUsage } from '../helpers';
import { hash32, uniqueDisplayName } from '../names';
import { TurnLayer } from './turns';

export class LifecycleLayer extends TurnLayer {
  protected createAgent(e: NormalizedEvent): AgentState {
    const id = agentIdOf(e.ref);
    const isSub = !!e.ref.subagentId;
    const parentId = isSub ? e.ref.sessionId : undefined;
    const parent = parentId ? this.agents.get(parentId) : undefined;
    let origin: AgentOrigin = e.source === 'demo' ? 'demo' : 'cli';
    if (parent) origin = parent.origin;
    const a: AgentState = {
      id,
      ref: { sessionId: e.ref.sessionId, ...(e.ref.subagentId ? { subagentId: e.ref.subagentId } : {}) },
      kind: isSub ? 'subagent' : 'main',
      origin,
      ...(parentId ? { parentId } : {}),
      generatedName: uniqueDisplayName(id, this.locale, this.takenNames()),
      avatarSeed: hash32(id),
      project: parent ? { ...parent.project } : { key: '', cwd: '', name: '' },
      status: e.type === 'subagent.meta' ? 'working' : 'idle',
      activity: e.type === 'subagent.meta' ? 'thinking' : 'none',
      statusSince: e.at,
      waitingSince: 0,
      usage: zeroUsage(),
      counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
      createdAt: e.at,
      lastActivityAt: e.at,
      lastSeenAt: e.at,
      turnOpen: e.type === 'subagent.meta',
      turnEndedBy: new Map(),
      promptSeq: 0,
      srcPromptSeq: {},
      tools: new Map(),
      open: new Map(),
      knownToolIds: new BoundedSet(5000),
      endedToolIds: new BoundedSet(64),
      earlyEnds: new Map(),
      erroredToolIds: new BoundedSet(64),
      toolInputs: new Map(),
      toolWork: new Map(),
      usageIds: new BoundedSet(5000),
      timeline: [],
      timelineSeq: 0,
      delegations: [],
      lastToolFeedAt: Number.NEGATIVE_INFINITY,
      ...(e.configDir ? { configDir: e.configDir } : {})
    };
    if (a.turnOpen) a.turnStartedAt = e.at;
    this.agents.set(id, a);
    return a;
  }

  protected afterCreate(a: AgentState, live: Live, e: NormalizedEvent): void {
    if (a.kind === 'subagent') this.link(a);
    if (a.kind === 'subagent' && a.parentId) {
      const parent = this.agents.get(a.parentId);
      if (parent) {
        const desc = a.description ?? a.title;
        this.addTimeline(parent, 'subagent', `${this.nameOf(a)}${desc ? `: ${clipLine(desc, 160)}` : ''}`, e.at);
        if (live) {
          this.feed(parent, 'subagent', 'info', e.at, {
            child: this.nameOf(a),
            ...(desc ? { description: clipLine(desc, 160) } : {})
          });
        }
        this.markDirty(parent);
      }
    }
    if (live && a.status !== 'offline') this.feedArrived(a, e.at, true);
  }

  /** (WP9) what a late event of an ended session may still do: usage, metadata, history */
  protected recordAfterEnd(a: AgentState, e: NormalizedEvent, live: Live): void {
    switch (e.type) {
      case 'usage':
        this.onUsage(a, e);
        break;
      case 'session.meta':
        this.onSessionMeta(a, e, live);
        break;
      case 'subagent.meta':
        this.onSubagentMeta(a, e);
        break;
      case 'todos':
        this.onTodos(a, e);
        break;
      case 'tool.end':
        // the outcome of a call we know (e.g. approved just before the end): settle it, no status
        this.onToolEnd(a, e, live);
        break;
      case 'assistant.text': {
        const text = typeof e.text === 'string' ? e.text.trim() : '';
        if (!text) break;
        this.addTimeline(a, 'text', clip(text, 300), e.at);
        // (v0.3.0) the reply of the last turn, read after the session end overtook it: it counts
        // for that turn as it would have in order (STATE-TABLE §5)
        if (a.endedAt !== undefined && e.at < a.endedAt + REGISTRY_TIMING.reorderWindowMs) this.updateWorkText(a, text, e.at, e.source);
        break;
      }
      case 'turn.end':
        // (v0.3.0) the end of the turn that was running when the session ended, arriving just
        // after the end: settle that turn (counts, history, feed), no status change
        if (a.prev?.open && a.endedAt !== undefined && e.at < a.endedAt + REGISTRY_TIMING.reorderWindowMs && !a.prev.endedBy.has(e.source)) {
          this.settlePrevious(a, e, live);
        }
        break;
      default:
        // thinking, tool.start, waiting, heartbeat, …: nothing to show for an ended session
        break;
    }
  }

  protected onSessionMeta(a: AgentState, e: Extract<NormalizedEvent, { type: 'session.meta' }>, live: Live = false): void {
    if (str(e.cwd)) {
      const p = projectFromCwd(e.cwd as string, this.platform);
      const branch = a.project.gitBranch;
      a.project = { ...p, ...(branch ? { gitBranch: branch } : {}) };
    }
    if (typeof e.gitBranch === 'string') {
      if (e.gitBranch) a.project.gitBranch = e.gitBranch;
      else delete a.project.gitBranch;
    }
    if (str(e.model)) a.model = e.model;
    if (str(e.version)) a.claudeVersion = e.version;
    if (str(e.entrypoint)) a.entrypoint = e.entrypoint;
    if (str(e.permissionMode)) a.permissionMode = e.permissionMode;
    if (str(e.title)) a.title = clip(e.title as string, 200);
    if (str(e.firstPrompt) && !a.firstPrompt) a.firstPrompt = clip(e.firstPrompt as string, 500);
    const origin = e.origin ?? (e.source === 'demo' ? 'demo' : undefined);
    if (origin) this.mergeOrigin(a, origin);
    // (WP9) the session (re)started (SessionStart hook: startup / resume / clear): it is back
    if (e.sessionStart === true && a.kind === 'main' && a.status === 'offline' && e.at >= a.statusSince) {
      a.endedAt = undefined;
      this.bumpActivity(a, e.at, 'session.meta');
      this.reviveIfOffline(a, e.at, live);
      if (live) this.feedArrived(a, e.at, true);
    }
  }

  protected mergeOrigin(a: AgentState, origin: AgentOrigin): void {
    // a demo agent stays a demo agent
    if (origin === 'demo' || a.origin !== 'demo') a.origin = origin;
  }

  protected onSubagentMeta(a: AgentState, e: Extract<NormalizedEvent, { type: 'subagent.meta' }>): void {
    if (a.kind !== 'subagent') return;
    if (str(e.description)) {
      a.description = clip(e.description as string, 200);
      a.title = a.description;
    }
    if (str(e.subagentType)) a.role = e.subagentType;
    if (str(e.parentToolUseId) && a.parentToolUseId !== e.parentToolUseId) {
      a.parentToolUseId = e.parentToolUseId;
      if (a.linkedToolUseId && a.linkedToolUseId !== e.parentToolUseId) this.unlink(a);
    }
    this.link(a);
  }

  protected onSessionEnd(a: AgentState, e: Extract<NormalizedEvent, { type: 'session.end' }>, live: Live): void {
    // every turn that ended by now is finished: the agent takes its unseen delivery (or one still
    // being verified, or a reply not read yet) with it. Recorded in acks.json, so the replay after
    // a restart (transcripts have no session end) does not bring them back (TRUST.md §2.2)
    const dropped = Math.max(e.at, a.delivery?.at ?? Number.NEGATIVE_INFINITY, a.pendingDeliveryAt ?? Number.NEGATIVE_INFINITY);
    if (a.status === 'offline') {
      // already gone for inactivity: the session has now ended for good
      if (a.endedAt === undefined && e.at >= a.statusSince) {
        this.markEnded(a, e.at);
        this.recordAck(a, dropped);
      }
      return;
    }
    a.lastSemantic = 'session.end';
    // (v0.3.0) a turn still open at the end may have ended just before it (its end overtaken by
    // the session end): kept so that end, arriving late, still settles it (recordAfterEnd)
    if (a.kind === 'main' && a.turnOpen && a.work && a.turnStartedAt !== undefined) {
      a.prev = { work: a.work, startedAt: a.turnStartedAt, replacedAt: e.at, open: true, endedBy: new Map() };
    }
    this.collab.waitGone(a, 'session.ended', e.at, e.source, live);
    this.goOffline(a, e.at, live);
    this.markEnded(a, e.at);
    this.recordAck(a, dropped);
    this.recordEnd(a, e.at);
  }

  /** (v0.2.0) persist the session end, so the replay after a restart ends the session there too */
  protected recordEnd(a: AgentState, at: number): void {
    if (a.kind !== 'main') return;
    a.endApplied = Math.max(a.endApplied ?? at, at);
    if (!this.acks?.recordEnded || a.origin === 'demo') return;
    try {
      this.acks.recordEnded(a.ref.sessionId, at);
    } catch (err) {
      console.warn('[registry] cannot record the session end', err);
    }
  }

  /**
   * (v0.2.0) A main agent whose session ended at a persisted time E (acks.json `ended`): before the
   * first event after E — or at once when the replay is over (`before` = +∞) or for any event that
   * arrives afterwards — it goes offline and is marked ended at E, as it was live. A later prompt
   * or session start then brings it back as usual (`revivesEnded`).
   */
  protected applyPersistedEnd(a: AgentState, before: number): void {
    if (a.kind !== 'main' || a.origin === 'demo' || !this.acks?.endedAt) return;
    let end: number | undefined;
    try {
      end = this.acks.endedAt(a.ref.sessionId);
    } catch {
      end = undefined;
    }
    if (end === undefined || end <= (a.endApplied ?? Number.NEGATIVE_INFINITY)) return;
    if (before <= end && !this.initialLoaded) return; // still the session's history before its end
    a.endApplied = end;
    if (a.status !== 'offline') this.goOffline(a, Math.max(end, a.statusSince), false);
    if (a.endedAt === undefined) this.markEnded(a, end);
  }
}
