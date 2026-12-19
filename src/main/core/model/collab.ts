/**
 * Layer (c) of the state core — the collaboration record (docs/COLLAB.md). The ONLY place a
 * `CollabMoment` is made. The state machine reports its transitions here (a prompt the person
 * typed, a certain wait starting, the asked call's outcome, a wait that went away, a verified
 * delivery, a wait that became "maybe running"); the record turns them into moments, and time
 * into the fading of a back-and-forth. Guesses never become moments ("maybe running" is the one
 * moment marked as a guess).
 *
 * PURE TS: no Node/Electron imports; time comes from the registry's clock.
 */
import type { AgentId, AgentKind, AgentOrigin } from '@shared/types';
import {
  COLLAB_TIMING,
  type AwayDigestIds,
  type CollabEvidence,
  type CollabKind,
  type CollabMoment,
  type CollabState,
  type MePresence
} from '@shared/collab';
import { REGISTRY_TIMING } from './config';

/** what the record needs to know about a session */
export interface CollabAgent {
  id: AgentId;
  kind: AgentKind;
  origin: AgentOrigin;
}

/** how the call a certain wait was about ended (its own tool result) */
export type AskOutcome = 'ran' | 'answered' | 'notRun' | 'stopped';

/** why a wait went away without its call's result */
export type GoneWhy = 'turn.ended' | 'turn.interrupted' | 'prompt.replaced' | 'session.ended' | 'went.offline';

interface OpenAsk {
  moment: CollabMoment;
  /**
   * the first time the person was (or may have been) at the computer while it was open: from then
   * on the call may have been allowed. Undefined: away the whole time
   */
  presentAt?: number;
}

interface PerAgent {
  ask?: OpenAsk;
  /** the "maybe running" moment that replaced the ask */
  longRun?: OpenAsk;
  working?: CollabMoment;
  /** the person's latest exchange with this colleague */
  lastExchangeAt?: number;
}

export class CollabRecorder {
  private seq = 0;
  private idSeq = 0;
  private moments: CollabMoment[] = [];
  private readonly agents = new Map<AgentId, PerAgent>();
  private presence: MePresence = 'unknown';
  private presenceSince: number | undefined;
  /** when the current absence began */
  private awaySince: number | undefined;

  constructor(
    private readonly now: () => number,
    private readonly onChange: () => void
  ) {}

  /* ------------------------------- what the machine reports ------------------------------- */

  /** a prompt the person typed reached a main session (the intake only lets human prompts through) */
  handover(a: CollabAgent, at: number, source: string, live: boolean): void {
    if (a.kind !== 'main') return;
    this.waitGone(a, 'prompt.replaced', at, source, live);
    this.add(a, 'handover', at, at, 'certain', [{ signal: 'prompt.human', source, at }], live);
    this.exchange(a, at, live);
  }

  /** a certain wait for the person started (a dialog, a question); guesses are not reported */
  asks(a: CollabAgent, reason: 'permission' | 'question', at: number, source: string, live: boolean): void {
    const p = this.of(a.id);
    const cur = p.ask ?? p.longRun;
    if (cur && cur.moment.reason === reason) return; // the same wait, reported again
    if (cur) this.close(p, at);
    const m = this.add(a, 'asksMe', at, undefined, 'certain', [{ signal: reason === 'question' ? 'question' : 'permission.dialog', source, at }], live, { reason });
    p.ask = { moment: m, ...(this.presence !== 'away' ? { presentAt: at } : {}) };
  }

  /** the call the wait was about ended: allowed and ran, answered, did not run, or was stopped */
  resolved(a: CollabAgent, outcome: AskOutcome, at: number, source: string, live: boolean): void {
    const p = this.agents.get(a.id);
    const open = p?.ask ?? p?.longRun;
    if (!p || !open) return;
    this.close(p, at);
    const reason = open.moment.reason;
    const extra = reason ? { reason } : {};
    switch (outcome) {
      case 'ran':
      case 'answered':
        // a ✓ only for the person's own decision: never while they were away the whole time
        if (open.presentAt !== undefined) {
          this.add(a, 'approved', at, at, 'certain', [{ signal: outcome === 'ran' ? 'tool.ran' : 'tool.answered', source, at }], live, extra);
          // answering a question is talking to the colleague; allowing a call is not
          if (outcome === 'answered') this.exchange(a, at, live);
        }
        break;
      case 'notRun':
        this.add(a, 'notApproved', at, at, 'certain', [{ signal: 'tool.notRun', source, at }], live, extra);
        break;
      case 'stopped':
        this.add(a, 'requestGone', at, at, 'certain', [{ signal: 'tool.stopped', source, at }], live, extra);
        break;
    }
  }

  /** the wait went away without its call's result (the turn ended, the session ended, …) */
  waitGone(a: CollabAgent, why: GoneWhy, at: number, source?: string, live = false): void {
    const p = this.agents.get(a.id);
    const open = p?.ask ?? p?.longRun;
    if (!p || !open) return;
    this.close(p, at);
    const reason = open.moment.reason;
    this.add(a, 'requestGone', at, at, 'certain', [{ signal: why, ...(source ? { source } : {}), at }], live, reason ? { reason } : {});
  }

  /** the wait was cleared because the session moved on, the outcome unknown: it just ends */
  waitCleared(a: CollabAgent, at: number): void {
    const p = this.agents.get(a.id);
    if (p && (p.ask || p.longRun)) this.close(p, at);
  }

  /** a turn's delivery was shown with `files` verified files (0: nothing to act out) */
  delivered(a: CollabAgent, at: number, files: number, live: boolean): void {
    if (files <= 0) return;
    const same = this.moments.find((m) => m.kind === 'delivery' && m.agentId === a.id && m.startAt === at);
    if (same) {
      if (same.files !== files) {
        same.files = files;
        this.changed();
      }
      return;
    }
    this.add(a, 'delivery', at, at, 'certain', [{ signal: 'files.verified', at }], live, { files });
  }

  /** the agent left the record's view (removed): nothing of it stays open */
  forget(id: AgentId, at: number): void {
    const p = this.agents.get(id);
    if (!p) return;
    if (p.ask || p.longRun) this.close(p, at);
    if (p.working) this.endWorking(p, at);
    this.agents.delete(id);
  }

  /**
   * Since when the person may have allowed the open permission request of `id` (the first time
   * they were, or may have been, at the computer while it was open); undefined when there is no
   * such request or they were away the whole time. The state machine decides from it when a
   * certain wait becomes "maybe running" (docs/STATE-TABLE.md row wait.long).
   */
  allowableSince(id: AgentId): number | undefined {
    const ask = this.agents.get(id)?.ask;
    return ask && ask.moment.reason === 'permission' ? ask.presentAt : undefined;
  }

  /**
   * The state machine moved a certain wait to "maybe running" at `at` (row wait.long): the request
   * ends, a `longRun` moment (a guess: `likely`) stands until the call's own result or the turn's end.
   */
  longRun(a: CollabAgent, at: number, live: boolean): void {
    const p = this.agents.get(a.id);
    const ask = p?.ask;
    if (!p || !ask) return;
    ask.moment.endAt = Math.max(at, ask.moment.startAt);
    p.ask = undefined;
    const m = this.add(a, 'longRun', at, undefined, 'likely', [{ signal: 'wait.long', at }], live, { reason: 'permission' });
    p.longRun = { moment: m, ...(ask.presentAt !== undefined ? { presentAt: ask.presentAt } : {}) };
  }

  /** Time passes: a back-and-forth fades. */
  tick(now: number): void {
    for (const p of this.agents.values()) {
      if (p.working && p.lastExchangeAt !== undefined && now >= p.lastExchangeAt + COLLAB_TIMING.workingWithFadeMs) {
        this.endWorking(p, p.lastExchangeAt + COLLAB_TIMING.workingWithFadeMs);
      }
    }
    this.prune(now);
  }

  /* ----------------------------------- the person ----------------------------------- */

  /**
   * The shell says whether the computer is in use (undefined: it cannot tell). Coming back after
   * an absence of at least `awayMinMs` adds the away summary (`digest`, the widget's lists).
   * Never used to conclude anything about the colleagues.
   */
  setPresence(present: boolean | undefined, at: number, digest: (since: number) => AwayDigestIds | null): void {
    const next: MePresence = present === undefined ? 'unknown' : present ? 'present' : 'away';
    if (next === this.presence) return;
    const prev = this.presence;
    this.presence = next;
    this.presenceSince = at;
    if (next === 'away') {
      this.awaySince = at;
    } else {
      for (const p of this.agents.values()) {
        if (p.ask && p.ask.presentAt === undefined) p.ask.presentAt = at;
        if (p.longRun && p.longRun.presentAt === undefined) p.longRun.presentAt = at;
      }
      const since = this.awaySince;
      this.awaySince = undefined;
      if (prev === 'away' && next === 'present' && since !== undefined && at - since >= COLLAB_TIMING.awayMinMs) {
        const away = digest(since);
        if (away) this.addRaw(null, false, 'awaySummary', since, at, 'certain', [{ signal: 'me.returned', at }], true, { away });
      }
    }
    this.changed();
  }

  /* ------------------------------------- output ------------------------------------- */

  state(): CollabState {
    const me: CollabState['me'] = { presence: this.presence };
    if (this.presenceSince !== undefined) me.since = this.presenceSince;
    return {
      seq: this.seq,
      me,
      // oldest first (a back-and-forth starts at its first exchange, before it was recognized)
      moments: [...this.moments].sort((x, y) => x.startAt - y.startAt).map((m) => ({
        ...m,
        evidence: m.evidence.map((e) => ({ ...e })),
        ...(m.away ? { away: { ...m.away, finished: [...m.away.finished], waiting: [...m.away.waiting], maybe: [...m.away.maybe], errors: [...m.away.errors], working: [...m.away.working] } } : {})
      }))
    };
  }

  /* ------------------------------------ internals ------------------------------------ */

  private of(id: AgentId): PerAgent {
    let p = this.agents.get(id);
    if (!p) this.agents.set(id, (p = {}));
    return p;
  }

  /** made while it happened, and not long after the fact */
  private isLive(live: boolean, at: number): boolean {
    return live && this.now() - at <= REGISTRY_TIMING.catchUpMs;
  }

  private close(p: PerAgent, at: number): void {
    const open = p.ask ?? p.longRun;
    if (open && open.moment.endAt === undefined) open.moment.endAt = Math.max(at, open.moment.startAt);
    p.ask = undefined;
    p.longRun = undefined;
    this.changed();
  }

  /** the person talked to this colleague (a prompt, an answer): two within the fade window are a back-and-forth */
  private exchange(a: CollabAgent, at: number, live: boolean): void {
    const p = this.of(a.id);
    const prev = p.lastExchangeAt;
    if (prev !== undefined && at < prev) return; // older than what we know (a lagging source)
    p.lastExchangeAt = at;
    if (p.working) return;
    if (prev !== undefined && at - prev <= COLLAB_TIMING.workingWithFadeMs) {
      p.working = this.add(a, 'workingWith', prev, undefined, 'certain', [
        { signal: 'exchange', at: prev },
        { signal: 'exchange', at }
      ], live);
    }
  }

  private endWorking(p: PerAgent, at: number): void {
    if (p.working && p.working.endAt === undefined) p.working.endAt = Math.max(at, p.working.startAt);
    p.working = undefined;
    this.changed();
  }

  private add(
    a: CollabAgent,
    kind: CollabKind,
    startAt: number,
    endAt: number | undefined,
    certainty: CollabMoment['certainty'],
    evidence: CollabEvidence[],
    live: boolean,
    extra: Partial<Pick<CollabMoment, 'reason' | 'files' | 'away'>> = {}
  ): CollabMoment {
    // live by its newest evidence (a back-and-forth is recognized at its second exchange)
    const newest = evidence.reduce((t, e) => Math.max(t, e.at), endAt ?? startAt);
    return this.addRaw(a.id, a.origin === 'demo', kind, startAt, endAt, certainty, evidence, this.isLive(live, newest), extra);
  }

  private addRaw(
    agentId: AgentId | null,
    demo: boolean,
    kind: CollabKind,
    startAt: number,
    endAt: number | undefined,
    certainty: CollabMoment['certainty'],
    evidence: CollabEvidence[],
    live: boolean,
    extra: Partial<Pick<CollabMoment, 'reason' | 'files' | 'away'>> = {}
  ): CollabMoment {
    const m: CollabMoment = { id: `collab-${++this.idSeq}`, kind, agentId, startAt, certainty, evidence, live, ...extra };
    if (endAt !== undefined) m.endAt = endAt;
    if (demo) m.demo = true;
    this.moments.push(m);
    this.changed();
    return m;
  }

  private prune(now: number): void {
    const keep = (m: CollabMoment): boolean => m.endAt === undefined || now - m.endAt < COLLAB_TIMING.keepMs;
    let next = this.moments.filter(keep);
    while (next.length > COLLAB_TIMING.maxMoments) {
      const i = next.findIndex((m) => m.endAt !== undefined);
      if (i < 0) break;
      next = [...next.slice(0, i), ...next.slice(i + 1)];
    }
    if (next.length !== this.moments.length) {
      this.moments = next;
      this.changed();
    }
  }

  private changed(): void {
    this.seq++;
    this.onChange();
  }
}
