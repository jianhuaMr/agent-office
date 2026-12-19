/**
 * (v0.3.0) The collaboration record — what happened between "me" (the person at this computer)
 * and a colleague (an AI session), as `CollabMoment`s (docs/COLLAB.md). It is made in ONE place,
 * the state core (src/main/core/model/collab.ts), from the sessions' state transitions, and
 * travels to the windows with `AgentsUpdate.collab`. Every surface — the office, the widget, the
 * tray, the board, the notifications — reads it through `collabView` below and never derives a
 * moment of its own (tests/unit/trust/collab.test.ts checks this).
 *
 * Owned by the architect. Pure, no Electron / DOM.
 */
import { buildRoster } from './attention';
import type { AgentId, AgentSnapshot } from './types';

export type CollabKind =
  /** a prompt the person typed started work (never automation, a helper's first message, or an unknown source) */
  | 'handover'
  /** the colleague certainly waits for the person: a permission dialog is up, or a question (a guess never) */
  | 'asksMe'
  /** the person allowed (or answered) while at the computer, and the call ran */
  | 'approved'
  /** allowed but still running after a while: no longer "waiting for you", only "maybe running" */
  | 'longRun'
  /** the call did not run (refused or blocked: which one is not claimed) */
  | 'notApproved'
  /** the request went away (the turn was stopped or ended, the session ended) while asking */
  | 'requestGone'
  /** a turn ended with files verified on disk */
  | 'delivery'
  /** the person and the colleague went back and forth recently (fades after a quiet while) */
  | 'workingWith'
  /** back at the computer: what finished and what waits (the widget's "while you were away" data) */
  | 'awaySummary';

export const COLLAB_KINDS: readonly CollabKind[] = [
  'handover',
  'asksMe',
  'approved',
  'longRun',
  'notApproved',
  'requestGone',
  'delivery',
  'workingWith',
  'awaySummary'
];

/**
 * The kinds the office acts out as a beat (engine/api.ts `OfficeBeat`). The others are not
 * beats: workingWith is drawn as a state (the wall screen, a note on the desk), awaySummary is the
 * widget's card and the wall screen's line. (v0.3.0) longRun is a beat too: the colleague walks
 * back from the person's desk with the request, which is now only "maybe running"
 * (docs/STATE-TABLE.md row wait.long).
 */
export type CollabBeatKind = Exclude<CollabKind, 'workingWith' | 'awaySummary'>;

const BEAT_KINDS: ReadonlySet<CollabKind> = new Set<CollabKind>(['handover', 'asksMe', 'approved', 'longRun', 'notApproved', 'requestGone', 'delivery']);

/** A moment of a colleague the office acts out as a beat (`OfficeBeat`). */
export function isBeatMoment(m: CollabMoment): m is CollabMoment & { kind: CollabBeatKind; agentId: AgentId } {
  return m.agentId !== null && BEAT_KINDS.has(m.kind);
}

/**
 * A beat moment that leaves something to draw when it is not acted out (history, a reload, after
 * a gap): a request still open (the colleague stands at the person's desk with it) and a delivery
 * (its copy lies on the person's desk while it is unseen). Every other beat ends where the state
 * alone puts the colleague.
 */
export function leavesEndState(m: CollabMoment): boolean {
  return (m.kind === 'asksMe' && m.endAt === undefined) || m.kind === 'delivery';
}

/**
 * The colleagues the person works with right now, most recent first (`CollabView.workingWith`
 * is oldest first).
 */
export function workingWithLatest(view: CollabView): AgentId[] {
  return view.ongoing
    .filter((m) => m.kind === 'workingWith' && m.agentId)
    .sort((x, y) => latestExchange(y) - latestExchange(x))
    .map((m) => m.agentId as AgentId);
}

/**
 * Every colleague the person works or worked with, and when that ended (undefined: still going);
 * the latest moment per colleague. The office fades the desk note after the end.
 */
export function workingWithEnds(view: CollabView): Map<AgentId, number | undefined> {
  const out = new Map<AgentId, number | undefined>();
  for (const m of view.history) if (m.kind === 'workingWith' && m.agentId) out.set(m.agentId, m.endAt);
  return out;
}

function latestExchange(m: CollabMoment): number {
  return m.evidence.reduce((t, e) => Math.max(t, e.at), m.startAt);
}

/** 'likely' is drawn as a guess (longRun: "maybe running"); everything else rests on evidence */
export type CollabCertainty = 'certain' | 'likely';

/** What a moment rests on: the signal, the channel it came from, when. */
export interface CollabEvidence {
  signal:
    | 'prompt.human'
    | 'permission.dialog'
    | 'question'
    | 'tool.ran'
    | 'tool.answered'
    | 'tool.notRun'
    | 'tool.stopped'
    | 'turn.ended'
    | 'turn.interrupted'
    | 'prompt.replaced'
    | 'session.ended'
    | 'went.offline'
    | 'wait.long'
    | 'files.verified'
    | 'exchange'
    | 'me.present'
    | 'me.returned';
  /** the channel of the session source ('transcript' / 'hook' / 'demo'); absent for the person's own presence or a timer */
  source?: string;
  at: number;
}

export interface AwayDigestIds {
  /** when the absence began */
  since: number;
  /** turns delivered while away */
  finished: AgentId[];
  /** certain waits now */
  waiting: AgentId[];
  /** guessed waits now (listed apart, never as certain) */
  maybe: AgentId[];
  errors: AgentId[];
  working: AgentId[];
}

export interface CollabMoment {
  /** unique within a run */
  id: string;
  kind: CollabKind;
  /** the colleague; null only for `awaySummary`, which is about everyone */
  agentId: AgentId | null;
  startAt: number;
  /** absent while the moment is still going on (asksMe, longRun, workingWith) */
  endAt?: number;
  certainty: CollabCertainty;
  evidence: CollabEvidence[];
  /**
   * made while it happened. False for moments rebuilt from history (the replay at start), and
   * for ones whose evidence came long after the fact (a gap): those are never animated
   */
  live: boolean;
  /** asksMe / approved / longRun / notApproved / requestGone: what was asked */
  reason?: 'permission' | 'question';
  /** delivery: verified files */
  files?: number;
  /** awaySummary: the same lists as the widget's away digest */
  away?: AwayDigestIds;
  /** a demo session (shown only with demo mode, labelled as such) */
  demo?: true;
}

/** Whether the person is at the computer: fed by the shell ("computer in use"); unknown until it says. */
export type MePresence = 'present' | 'away' | 'unknown';

export interface CollabState {
  /** increases with every change */
  seq: number;
  me: { presence: MePresence; since?: number };
  /** oldest first; bounded (COLLAB_TIMING.keepMs, COLLAB_TIMING.maxMoments) */
  moments: CollabMoment[];
}

export const COLLAB_TIMING = {
  /** an allowed call still running this long is "maybe running", not "waiting for you" */
  longRunMs: 60_000,
  /** back-and-forth with a colleague fades after this long without a new exchange */
  workingWithFadeMs: 10 * 60_000,
  /** an absence shorter than this is no absence (same as the widget's "while you were away") */
  awayMinMs: 5 * 60_000,
  /** a live moment may be acted out this long after it started (or ended) */
  playableMs: 30_000,
  /** the away summary is shown this long after the return */
  awayShowMs: 60_000,
  /** moments older than this are dropped */
  keepMs: 48 * 3_600_000,
  maxMoments: 500
} as const;

/** What every surface reads. */
export interface CollabView {
  me: {
    presence: MePresence;
    /** the "我" seat is occupied: present, or not known (unknown is drawn as present) */
    seated: boolean;
  };
  /** moments still going on, oldest first */
  ongoing: CollabMoment[];
  /** open asksMe / longRun by colleague */
  asking: Record<AgentId, CollabMoment>;
  /** colleagues the person is working with right now */
  workingWith: AgentId[];
  /** moments that may be acted out now: live, and recent */
  playable: CollabMoment[];
  /** the away summary to show now, if any */
  awaySummary?: CollabMoment;
  /** the record (oldest first) */
  history: CollabMoment[];
}

const EMPTY: CollabState = { seq: 0, me: { presence: 'unknown' }, moments: [] };

/** THE selector: every surface derives what it shows of the collaboration from this. */
export function collabView(state: CollabState | undefined, now: number): CollabView {
  const s = state ?? EMPTY;
  const ongoing = s.moments.filter((m) => m.endAt === undefined);
  const asking: Record<AgentId, CollabMoment> = {};
  for (const m of ongoing) if ((m.kind === 'asksMe' || m.kind === 'longRun') && m.agentId) asking[m.agentId] = m;
  const workingWith = ongoing.filter((m) => m.kind === 'workingWith' && m.agentId).map((m) => m.agentId as AgentId);
  const playable = s.moments.filter((m) => isPlayable(m, now));
  let awaySummary: CollabMoment | undefined;
  for (const m of s.moments) {
    if (m.kind === 'awaySummary' && m.live && now - (m.endAt ?? m.startAt) <= COLLAB_TIMING.awayShowMs) awaySummary = m;
  }
  return {
    me: { presence: s.me.presence, seated: s.me.presence !== 'away' },
    ongoing,
    asking,
    workingWith,
    playable,
    ...(awaySummary ? { awaySummary } : {}),
    history: s.moments
  };
}

/** A moment may be acted out: it was made live, and it is recent. Replayed history never is. */
export function isPlayable(m: CollabMoment, now: number): boolean {
  if (!m.live) return false;
  const at = m.endAt ?? m.startAt;
  return now - at <= COLLAB_TIMING.playableMs;
}

/**
 * The away summary's lists, made exactly as the widget's "while you were away" card makes its
 * own (src/renderer/src/ui/widget/model.ts `awayDigest`, from the shared roster): turns
 * delivered since `since`, everyone who needs the person now, who is still working. Null when
 * there is nothing to report.
 */
export function awayDigestIds(agents: readonly AgentSnapshot[], since: number): AwayDigestIds | null {
  const entries = buildRoster(agents);
  const ids = (pred: (e: (typeof entries)[number]) => boolean): AgentId[] => entries.filter(pred).map((e) => e.agent.id);
  const finished = ids((e) => e.level === 'delivered' && (e.agent.delivery?.at ?? 0) >= since);
  const waiting = ids((e) => e.level === 'waiting');
  const maybe = ids((e) => e.level === 'maybeWaiting');
  const errors = ids((e) => e.level === 'error');
  const working = ids((e) => e.level === 'working');
  if (finished.length + waiting.length + maybe.length + errors.length + working.length === 0) return null;
  return { since, finished, waiting, maybe, errors, working };
}
