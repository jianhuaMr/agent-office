/**
 * State machine, waits: a session waiting for the person — certain (a dialog, a question) or a
 * guess (a PermissionRequest, a long silence after a tool that may need permission) — and what
 * ends a wait (docs/STATE-TABLE.md principle 5, rows permission / permission.guess / notify.* /
 * progress). PURE TS.
 */
import type { NormalizedEvent, SourceKind } from '@shared/events';
import { COLLAB_TIMING } from '@shared/collab';
import type { ToolCall, WaitingInfo, WaitingReason } from '@shared/types';
import type { AgentState, Live } from '../agentState';
import { REGISTRY_TIMING } from '../config';
import { clip, clipLine, str } from '../helpers';
import { guessTool, holdsWindow, isStale, recentlyEnded, sameCall } from '../intake';
import { LONG_ACTIVITIES } from './status';
import { WorkLayer } from './work';

export class WaitLayer extends WorkLayer {
  protected onWaiting(a: AgentState, e: Extract<NormalizedEvent, { type: 'waiting' }>, live: Live): void {
    if (a.status === 'offline' && e.at < a.statusSince) return; // stale
    const reason: WaitingReason =
      e.reason === 'permission' || e.reason === 'question' || e.reason === 'input' ? e.reason : 'unknown';
    // (WP9, TRUST.md §4 scenario 11) "waiting for your input" after the turn already ended is the
    // CLI's idle reminder (Notification `idle_prompt`), not a request: the finished turn already
    // says so (delivered / idle). It must never turn into a wait, let alone a permission wait.
    // (v0.3.0) Nor does a notification of a kind we do not know.
    if ((reason === 'input' || reason === 'unknown') && !a.turnOpen && a.status !== 'offline') return;
    // (v0.3.0) a request that may have come before the end of the turn (reorder window)
    if (a.status !== 'offline' && isStale(a, e.at, e.source)) return;
    // (v0.3.0) a PermissionRequest guess (hook) about a call that was already decided and ended
    // within the reorder window (async hooks: its PostToolUse overtook it): nothing to wait for
    const hookGuess = !e.certain && reason === 'permission' && e.source === 'hook';
    if (hookGuess) {
      const tool = guessTool(e.tool);
      if (tool && ![...a.open.values()].some((t) => sameCall(t, tool)) && recentlyEnded(a, tool, e.at)) return;
    }
    this.bumpActivity(a, e.at, 'waiting');
    const revived = this.reviveIfOffline(a, e.at, live);
    if (live && revived) this.feedArrived(a, e.at, true);
    // (v0.3.0) a request for permission or an answer means a turn is running
    this.openTurnIfClosed(a, e.at);
    // a guess never downgrades a confirmed wait (async hooks can arrive in any order: the
    // PermissionRequest guess may land after the Notification that confirmed the dialog)
    if (!e.certain && a.status === 'waiting' && a.waiting?.certain) return;
    // (v0.3.0, row wait.long) the dialog of a request already drawn as "maybe running", reported
    // again: the same request (no new call asks), not a new wait and not a second notification
    if (a.longRun && reason === 'permission' && a.status === 'working' && this.permissionCandidate(a)?.id === a.longRun.toolId) return;
    const info: WaitingInfo = { reason, certain: !!e.certain };
    if (str(e.message)) info.message = clip(e.message as string, 300);
    if (hookGuess) {
      const tool = guessTool(e.tool);
      // paired with the open call it names; when none is open yet, the call that starts within
      // the reorder window is the one (onToolStart)
      const open = tool ? [...a.open.values()].reverse().find((t) => sameCall(t, tool)) : undefined;
      this.setWaiting(a, info, e.at, live, tool?.name ?? a.currentTool?.name, open?.id, true, tool, e.source);
      if (tool && !open && a.hookGuess && a.waiting === info) a.waitToolId = undefined;
      return;
    }
    this.setWaiting(a, info, e.at, live, a.currentTool?.name, undefined, false, undefined, e.source);
  }

  protected onWaitingCleared(a: AgentState, e: Extract<NormalizedEvent, { type: 'waiting.cleared' }>): void {
    this.bumpActivity(a, e.at, 'waiting.cleared');
    this.clearWaiting(a, e, 'always');
  }

  /**
   * (v0.3.0, docs/STATE-TABLE.md rows progress / alive / unknown) Only progress (the session moved
   * on: an API retry, a compaction) may clear a guessed wait; 'alive' is evidence of a live
   * process and nothing more; 'unknown' is not even evidence that it is working.
   */
  protected onHeartbeat(a: AgentState, e: Extract<NormalizedEvent, { type: 'heartbeat' }>): void {
    const signal = e.signal ?? 'progress';
    if (signal === 'unknown') return;
    if (e.at > a.lastActivityAt) a.lastActivityAt = e.at;
    if (a.status === 'offline' || signal !== 'progress') return;
    if (a.waiting && !a.waiting.certain && e.at >= a.waitingSince && !(a.hookGuess && e.at < a.waitingSince + REGISTRY_TIMING.reorderWindowMs)) {
      a.waiting = undefined;
      a.guessFeed = undefined;
      this.setStatus(a, a.turnOpen ? 'working' : 'idle', e.at, false);
      if (a.turnOpen) this.syncActivityFromOpenTools(a);
      else a.activity = 'none';
    }
  }

  /**
   * Clear the current waiting state if `e` is newer than it (docs/STATE-TABLE.md principle 5).
   * 'always': the person acted or the wait's own tool ended (approved / refused / answered).
   * 'movedOn': the session went on — (v0.3.0) for a certain wait only once the reorder window has
   * passed, since a signal closer than that may have come before the wait.
   */
  protected clearWaiting(a: AgentState, e: NormalizedEvent, how: 'always' | 'movedOn'): void {
    if (!a.waiting) return;
    if (e.at < a.waitingSince) return; // older record (e.g. transcript lagging behind a hook)
    if (how === 'movedOn' && holdsWindow(a) && e.at < a.waitingSince + REGISTRY_TIMING.reorderWindowMs) return;
    this.collab.waitCleared(a, e.at);
    a.waiting = undefined;
    a.waitToolId = undefined;
    a.guessFeed = undefined;
    if (a.status === 'waiting') {
      if (a.turnOpen) {
        this.setStatus(a, 'working', e.at, false);
        this.syncActivityFromOpenTools(a);
      } else {
        this.setStatus(a, 'idle', e.at, false);
        a.activity = 'none';
      }
    }
  }

  protected setWaiting(
    a: AgentState,
    info: WaitingInfo,
    at: number,
    live: Live,
    tool?: string,
    toolId?: string,
    hookGuess = false,
    guessFor?: { name: string; summary?: string },
    source?: SourceKind
  ): void {
    const prev = a.waiting;
    const wasWaiting = a.status === 'waiting';
    // (v0.3.0) a guess never replaces a certain wait (docs/STATE-TABLE.md row notify.other)
    if (wasWaiting && prev?.certain && !info.certain) return;
    a.hookGuess = hookGuess && !info.certain ? (guessFor ? { tool: guessFor } : {}) : undefined;
    // the tool the wait is about: the one given, else the one already known for this wait, else
    // the most recent open tool that may need permission
    if (toolId !== undefined) a.waitToolId = toolId;
    else if (!(wasWaiting && prev?.certain && a.waitToolId !== undefined)) a.waitToolId = this.permissionCandidate(a)?.id;
    a.waiting = info;
    if (!(wasWaiting && prev?.certain && info.certain)) a.waitingSince = info.certain ? at : Math.min(at, a.lastActivityAt);
    this.setStatus(a, 'waiting', at, live, undefined, true);
    // (v0.3.0) collaboration record: only a certain request for the person is a moment
    if (info.certain && (info.reason === 'permission' || info.reason === 'question')) this.collab.asks(a, info.reason, at, source ?? 'unknown', live);
    else if (info.certain) this.collab.waitCleared(a, at);
    const changed =
      !wasWaiting ||
      !prev ||
      prev.reason !== info.reason ||
      (!prev.certain && info.certain);
    if (!changed) return;
    // a held guess is superseded by a new wait (its confirmation included); the same guess
    // reported again keeps it
    a.guessFeed = undefined;
    this.addTimeline(
      a,
      'status',
      `waiting (${info.reason}${info.certain ? '' : '?'})${info.message ? `: ${clipLine(info.message, 200)}` : ''}`,
      at,
      undefined,
      'waiting',
      // (WP9) a guessed wait is history as a guess, never as "等你处理" (TRUST §2.4)
      !info.certain
    );
    if (live) {
      const params: Record<string, string | number> = { reason: info.reason, certain: info.certain ? 1 : 0 };
      if (info.message) params.message = clipLine(info.message, 200);
      if (tool) params.tool = tool;
      // (v0.3.0) a PermissionRequest guess announces itself only if no confirmation follows within
      // a reorder window: in-order (guess, then notice) and overtaken (notice, then the dropped
      // guess) deliveries then give the same single feed item
      if (a.hookGuess) a.guessFeed = { at, params };
      else this.feed(a, 'waiting', 'warning', at, params);
    }
  }

  protected permissionModeOf(a: AgentState): string | undefined {
    if (a.permissionMode) return a.permissionMode;
    if (a.parentId) return this.agents.get(a.parentId)?.permissionMode;
    return undefined;
  }

  /** (v0.3.0) the most recent open tool that may be waiting for permission */
  protected permissionCandidate(a: AgentState): ToolCall | undefined {
    let candidate: ToolCall | undefined;
    for (const t of a.open.values()) if (this.dialect.mayAskPermission(t.name)) candidate = t;
    return candidate;
  }

  protected hooksActive(a: AgentState, now: number): boolean {
    const t = this.hookSeen.get(a.ref.sessionId);
    return t !== undefined && now - t <= REGISTRY_TIMING.hookSuppressMs;
  }

  /**
   * (v0.3.0, docs/STATE-TABLE.md row wait.long, docs/COLLAB.md longRun) A certain permission wait
   * for a call that may legitimately run for minutes (a command, browsing, a helper) that has had
   * no answer a minute after the person could first have allowed it: they may have allowed it and
   * the call is running. It is no longer "waiting for you" on any surface but "maybe running"
   * (working, unconfirmed); the call's own result settles it later. Not while the person was away
   * the whole time (nobody can have allowed it), not for a question or a quick call (an edit
   * would be done already: it still waits). The notification already sent is not repeated.
   */
  protected applyLongRun(a: AgentState, now: number, live: Live): void {
    const w = a.waiting;
    if (a.status !== 'waiting' || !w?.certain || w.reason !== 'permission' || a.waitToolId === undefined) return;
    const tool = a.tools.get(a.waitToolId);
    if (!tool || tool.endedAt !== undefined || !LONG_ACTIVITIES.has(tool.activity)) return;
    const from = this.collab.allowableSince(a.id);
    if (from === undefined) return;
    const crossing = Math.max(from, a.waitingSince) + COLLAB_TIMING.longRunMs;
    if (now < crossing) return;
    const toolId = a.waitToolId;
    this.collab.longRun(a, crossing, live);
    a.waiting = undefined;
    a.waitToolId = undefined;
    a.guessFeed = undefined;
    this.setStatus(a, 'working', crossing, false);
    this.syncActivityFromOpenTools(a);
    a.longRun = { toolId, since: crossing };
    a.unconfirmedSince = crossing;
    this.markDirty(a);
  }

  protected applyPermissionHeuristic(a: AgentState, now: number, live: Live): void {
    if (a.lastSemantic !== 'tool.start' || a.open.size === 0) return;
    if (this.hooksActive(a, now)) return;
    const policy = this.dialect.permissionPolicy(this.permissionModeOf(a));
    if (policy === 'never') return;
    let candidate: ToolCall | undefined;
    for (const t of a.open.values()) {
      if (!this.dialect.mayAskPermission(t.name)) continue;
      if (policy === 'notEdits' && this.dialect.isEditTool(t.name)) continue;
      candidate = t;
    }
    if (!candidate) return;
    // (WP9) hooks were live when this tool started: a permission prompt for it would arrive as a
    // hook event, so a long silence is a long tool (see "unconfirmed"), not a hidden prompt
    const hookAt = this.hookSeen.get(a.ref.sessionId);
    if (hookAt !== undefined && hookAt >= candidate.startedAt - REGISTRY_TIMING.hookSuppressMs) return;
    const threshold = policy === 'slow' ? REGISTRY_TIMING.autoModePermissionWaitMs : REGISTRY_TIMING.permissionWaitMs;
    if (now - a.lastActivityAt < threshold) return;
    const message = candidate.summary && candidate.summary !== candidate.name ? `${candidate.name}: ${candidate.summary}` : candidate.name;
    const crossing = a.lastActivityAt + threshold;
    const feedLive = live && now - crossing <= REGISTRY_TIMING.catchUpMs;
    this.setWaiting(a, { reason: 'permission', certain: false, message }, Math.min(now, crossing), feedLive, candidate.name);
    this.markDirty(a);
  }
}
