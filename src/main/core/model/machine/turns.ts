/**
 * State machine, turns: a prompt the person typed starts one, the model's output keeps it going,
 * its end settles it — or settles the turn before it, when the end arrives after the next prompt
 * (docs/STATE-TABLE.md rows prompt.human / assistant / stop / stop.error / interrupt, §5). PURE TS.
 */
import type { NormalizedEvent } from '@shared/events';
import { newWork, type AgentState, type Live } from '../agentState';
import { REGISTRY_TIMING } from '../config';
import { clip, clipLine } from '../helpers';
import { endsPreviousTurn, isStale, promptVerdict, repeatsPreviousEnd } from '../intake';
import { ToolLayer } from './tools';

export class TurnLayer extends ToolLayer {
  protected onPrompt(a: AgentState, e: Extract<NormalizedEvent, { type: 'user.prompt' }>, live: Live): void {
    const text = typeof e.text === 'string' ? e.text.trim() : '';
    if (!text) return;
    // the same prompt reported by a second source (hook + transcript), or old history (intake)
    const verdict = promptVerdict(a, e, text);
    if (verdict === 'duplicate') {
      a.srcPromptSeq[e.source] = a.promptSeq;
      return;
    }
    if (verdict === 'stale') return;
    this.bumpActivity(a, e.at, 'user.prompt');
    const revived = this.reviveIfOffline(a, e.at, live);
    // (v0.3.0) the person handed work over (the intake lets only typed prompts through)
    this.collab.handover(a, e.at, e.source, live);
    this.clearWaiting(a, e, 'always');
    this.closeOpenTools(a);
    a.longRun = undefined;
    // (v0.3.0) the replaced unit of work: its end / late reply may still arrive (STATE-TABLE §5)
    if (a.work && a.kind === 'main') {
      a.prev = { work: a.work, startedAt: a.turnStartedAt ?? a.work.startAt, replacedAt: e.at, open: a.turnOpen, endedBy: new Map(a.turnEndedBy) };
    }
    a.turnEndedBy = new Map();
    a.turnOpen = true;
    a.turnStartedAt = e.at;
    a.counters.turns++;
    a.promptSeq++;
    a.srcPromptSeq[e.source] = a.promptSeq;
    a.lastPromptSource = e.source;
    a.lastPrompt = clip(text, 500);
    a.lastPromptText = text;
    a.lastPromptAt = e.at;
    // a new prompt starts a new unit of work: the user has seen the previous result (in the terminal)
    a.work = newWork(e.at);
    a.liveText = undefined;
    a.delivery = undefined;
    a.pendingDeliveryAt = undefined;
    if (!a.firstPrompt) a.firstPrompt = clip(text, 500);
    this.setStatus(a, 'working', e.at, live);
    a.activity = 'thinking';
    this.addTimeline(a, 'prompt', clip(text, 300), e.at);
    this.countSession(a, e.at);
    if (live) {
      if (revived) this.feedArrived(a, e.at, true);
      this.feed(a, 'prompt', 'info', e.at, { text: clipLine(text, 120) });
    }
  }

  protected onAssistant(
    a: AgentState,
    e: Extract<NormalizedEvent, { type: 'assistant.thinking' } | { type: 'assistant.text' }>,
    live: Live
  ): void {
    const stale = isStale(a, e.at, e.source);
    this.bumpActivity(a, e.at, e.type);
    const revived = stale ? false : this.reviveIfOffline(a, e.at, live);
    if (!stale) {
      this.clearWaiting(a, e, 'movedOn');
      this.openTurnIfClosed(a, e.at);
    }
    this.updateLiveText(a, e);
    if (e.type === 'assistant.text') {
      const text = typeof e.text === 'string' ? e.text.trim() : '';
      if (text) {
        this.updateWorkText(a, text, e.at, e.source);
        a.lastText = clip(text, 500);
        const prev = a.lastTimelineText;
        if (!prev || prev.text !== text || Math.abs(prev.at - e.at) > REGISTRY_TIMING.promptDedupeMs) {
          this.addTimeline(a, 'text', clip(text, 300), e.at);
          a.lastTimelineText = { text, at: e.at };
        }
      }
    }
    if (!stale && a.status !== 'waiting') {
      this.setStatus(a, 'working', e.at, live);
      this.syncActivityFromOpenTools(a);
    }
    this.countSession(a, e.at);
    if (live && revived) this.feedArrived(a, e.at, true);
  }

  protected onTurnEnd(a: AgentState, e: Extract<NormalizedEvent, { type: 'turn.end' }>, live: Live): void {
    if (a.status === 'offline') return;
    // (v0.3.0) the end of the turn a new prompt replaced, arriving after it: it settles that turn
    // and leaves the new one open (docs/STATE-TABLE.md §5); a second delivery of that end changes nothing
    if (repeatsPreviousEnd(a, e)) return;
    if (endsPreviousTurn(a, e)) {
      this.settlePrevious(a, e, live);
      return;
    }
    a.turnEndedBy.set(e.source, e.at);
    if (!a.turnOpen && a.status !== 'working' && a.status !== 'waiting') return; // already ended
    this.bumpActivity(a, e.at, 'turn.end');
    a.turnOpen = false;
    a.turnClosedAt = e.at;
    a.turnClosedBy = e.source;
    this.closeOpenTools(a);
    this.collab.waitGone(a, e.reason === 'interrupted' ? 'turn.interrupted' : 'turn.ended', e.at, e.source, live);
    a.waiting = undefined;
    a.waitToolId = undefined;
    a.guessFeed = undefined;
    const isError = e.reason === 'error';
    const interrupted = e.reason === 'interrupted';
    if (isError) a.counters.errors++;
    if (interrupted) {
      // (v0.3.0) an interruption is neither an error nor "just finished": back to idle at once
      this.addTimeline(a, 'status', 'done (interrupted)', e.at, undefined, 'done');
      this.setStatus(a, 'idle', e.at, live);
    } else {
      this.setStatus(a, isError ? 'error' : 'done', e.at, live, isError ? undefined : `done (${e.reason})`);
    }
    a.activity = 'none';
    if (isError) {
      const msg = clipLine(e.error ?? 'error', 300);
      a.lastError = msg;
      this.addTimeline(a, 'error', msg, e.at);
      if (live) this.feed(a, 'error', 'error', e.at, { message: msg });
    } else if (live && e.reason !== 'interrupted' && a.turnStartedAt !== undefined) {
      const dur = e.at - a.turnStartedAt;
      if (dur >= REGISTRY_TIMING.finishedMinMs) {
        this.feed(a, 'finished', 'success', e.at, {
          durationSec: Math.round(dur / 1000),
          ...(a.title ? { title: clipLine(a.title, 120) } : {})
        });
      }
    }
    if (!isError && e.reason !== 'interrupted') {
      this.deliver(a, e.at, undefined, false, live);
      // (WP12) an intern handing in its report: one more task in its profile
      if (a.kind === 'subagent' && a.origin !== 'demo' && this.staff) {
        const staff = this.staff;
        this.staffCall(() => {
          if (staff.wantsTurn(a.id, e.at)) staff.turnDone({ agentId: a.id, kind: 'subagent', endedAt: e.at, deliveryKind: 'note' });
        });
      }
    }
  }

  /** (v0.3.0) settle the replaced turn with its (late) end: counts, history, feed — no status change */
  protected settlePrevious(a: AgentState, e: Extract<NormalizedEvent, { type: 'turn.end' }>, live: Live): void {
    const p = a.prev!;
    p.endedBy.set(e.source, e.at);
    if (!p.open) return; // another source already reported it
    p.open = false;
    const at = Math.min(e.at, p.replacedAt);
    if (e.reason === 'error') {
      a.counters.errors++;
      const msg = clipLine(e.error ?? 'error', 300);
      this.addTimeline(a, 'error', msg, at);
      if (live) this.feed(a, 'error', 'error', at, { message: msg });
      return;
    }
    this.addTimeline(a, 'status', `done (${e.reason})`, at, undefined, 'done');
    if (e.reason === 'interrupted') return;
    if (live && at - p.startedAt >= REGISTRY_TIMING.finishedMinMs) {
      this.feed(a, 'finished', 'success', at, { durationSec: Math.round((at - p.startedAt) / 1000), ...(a.title ? { title: clipLine(a.title, 120) } : {}) });
    }
    this.deliver(a, at, p.work, true);
  }
}
