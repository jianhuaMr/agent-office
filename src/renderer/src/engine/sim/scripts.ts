/**
 * (v0.3.0) Action scripts and the priority table (docs/OFFICE.md §8.3), pure.
 *
 * A collaboration beat ("walk to X, carry Y, wait, return") is a small declarative script: a list
 * of steps the simulation plays one after the other (sim.ts `stepScript`). A script only shows a
 * real moment of the collaboration record (`BeatMoment`, wired to the record by a later task): it
 * never starts from a guess, from replayed history or from a moment that is not live.
 *
 * Who drives a person at any time is decided by the priority table (`decide`):
 *
 *   a certain wait  >  real work  >  a beat  >  idle behaviour
 *
 * - real work (working, an error, a guessed wait, an unconfirmed state) always beats idle
 *   behaviour: no break, no gesture, no hanging out while the person works;
 * - a certain wait beats everything: whatever ran stops, and the person waits for the user (at the
 *   desk, or at the user's desk when the wait itself is the beat: the asksMe script);
 * - a beat runs only under the states it was written for (`ScriptDef.under`): it is the picture of
 *   that state ("returns the approved document while working again"). When the state changes to
 *   one it was not written for, the beat is cut and the person is shown in the new state's place
 *   and pose at once — the state first, the animation is optional;
 * - a moment that is not live (history, a replay, after a gap) never starts a beat.
 */
import type { AttentionLevel } from '../../../../shared/attention';
import type { CollabBeatKind } from '../../../../shared/collab';
import type { OfficeBeat } from '../api';
import type { Pose } from './director';

/**
 * the beats of the collaboration record that the office acts out: the record's own kinds
 * (src/shared/collab.ts). The office picks a script by the kind; it never names, makes or
 * decides a moment itself.
 */
export type BeatKind = CollabBeatKind;

/** (internal) a known colleague whose session starts: the cup goes down, then back to the desk */
export type ScriptKind = BeatKind | 'bind';

/** where a step goes: the person's own place, beside the user's desk, beside the colleague's desk */
export type Place = 'home' | 'meSide' | 'colleagueSide';

/**
 * What a person carries: a document (a permission), a notebook (a question), the document with
 * a ✓ (approved), a grey document (the request is gone), the result of a finished turn.
 */
export type Carry = 'doc' | 'notebook' | 'docOk' | 'docGrey' | 'docMaybe' | 'result';

export type Step =
  /** walk there (with reduced motion: appear there) */
  | { walk: Place; carry?: Carry }
  /** stand still in a pose: for `ms`, or for as long as the state lasts ('state') */
  | { hold: number | 'state'; pose: Pose; carry?: Carry }
  /** leave a copy of the result on the user's desk (instant) */
  | { drop: 'meDesk' };

/** the state drivers of the priority table (an attention level maps to one, `driverOf`) */
export type Driver = 'idle' | 'work' | 'wait';

export interface ScriptDef {
  kind: ScriptKind;
  /** who acts: the colleague of the moment, or the user */
  actor: 'colleague' | 'me';
  /** the states it may run under (start and continue); any other cuts it */
  under: readonly Driver[];
  /** it continues a beat at the user's desk: it starts only there (else the state just applies) */
  fromMeSide?: boolean;
  /** it brings what is asked: a question's notebook in place of the document (the moment's `reason`) */
  bringsAsked?: true;
  steps: readonly Step[];
}

/** a moment of the collaboration record, as the office receives it (api.ts `OfficeBeat`) */
export type BeatMoment = OfficeBeat;

const TABLE: Readonly<Record<ScriptKind, Omit<ScriptDef, 'kind'>>> = {
  // ① the user walks to the colleague's desk, hands the task over, walks back
  handover: { actor: 'me', under: ['idle', 'work', 'wait'], steps: [{ walk: 'colleagueSide' }, { hold: 900, pose: 'chat' }, { walk: 'home' }] },
  // ② a certain wait: the colleague brings the document (a question: the notebook) and waits by the user
  asksMe: { actor: 'colleague', under: ['wait'], bringsAsked: true, steps: [{ walk: 'meSide', carry: 'doc' }, { hold: 'state', pose: 'holdFile', carry: 'doc' }] },
  // ③ allowed and run: the document gets its ✓ and goes back with them
  approved: { actor: 'colleague', under: ['work', 'idle'], fromMeSide: true, steps: [{ hold: 600, pose: 'holdFile', carry: 'docOk' }, { walk: 'home', carry: 'docOk' }] },
  // not run (denied or blocked by a rule: never said which): back empty-handed
  notApproved: { actor: 'colleague', under: ['work', 'idle'], fromMeSide: true, steps: [{ walk: 'home' }] },
  // the request is gone (session ended, interrupted): the grey document goes back alone
  requestGone: { actor: 'colleague', under: ['work', 'idle'], fromMeSide: true, steps: [{ walk: 'home', carry: 'docGrey' }] },
  // no answer for a minute, and the call may be running: back to the desk, the document marked "?"
  // (the state is unconfirmed now: the grey "?" over the head, never amber)
  longRun: { actor: 'colleague', under: ['work'], fromMeSide: true, steps: [{ walk: 'home', carry: 'docMaybe' }] },
  // ④ a finished turn with verified files: the result to the user's desk, a copy stays there; the
  // person's own copy is put down at their desk afterwards (the end-of-turn ritual, sim.ts)
  delivery: {
    actor: 'colleague',
    under: ['idle'],
    steps: [{ walk: 'meSide', carry: 'result' }, { hold: 700, pose: 'putDown', carry: 'result' }, { drop: 'meDesk' }, { walk: 'home' }]
  },
  bind: { actor: 'colleague', under: ['idle', 'work'], steps: [{ hold: 500, pose: 'putDown' }, { walk: 'home' }] }
};

/** the scripts by kind (each knows its own kind: the key it is listed under) */
export const SCRIPTS = Object.fromEntries(
  (Object.keys(TABLE) as ScriptKind[]).map((kind) => [kind, { kind, ...TABLE[kind] }])
) as Readonly<Record<ScriptKind, ScriptDef>>;

/** the state driver of an attention level */
export function driverOf(level: AttentionLevel): Driver {
  switch (level) {
    case 'waiting':
      return 'wait';
    case 'working':
    case 'error':
    case 'maybeWaiting':
    case 'unconfirmed':
      return 'work';
    default:
      return 'idle';
  }
}

/** what can hold a person: a state, a beat, or idle behaviour (breaks, gestures, hanging out) */
export type Claim = 'idleBehaviour' | 'beat' | 'work' | 'wait';

/** rank in the priority table: higher wins */
export const PRIORITY: Readonly<Record<Claim, number>> = { idleBehaviour: 0, beat: 1, work: 2, wait: 3 };

function isState(c: Claim): boolean {
  return c === 'work' || c === 'wait';
}

/**
 * The priority table. `held`: what holds the person now; `wants`: what asks for them (a new
 * state, a beat, an idle behaviour). Returns what holds them afterwards.
 * - `beatFits`: the beat involved (the one asking, or the one running) was written for the state
 *   the person is in now. Such a beat is that state's own picture and holds whatever the rank
 *   (the certain wait's asksMe script; the approved document carried back while working again).
 * - A new state replaces the old one (the snapshot says what is true); a beat that does not fit
 *   it is cut.
 * - Otherwise the higher rank wins, and a tie keeps what holds.
 */
export function decide(held: Claim, wants: Claim, beatFits = false): Claim {
  if ((wants === 'beat' || held === 'beat') && beatFits) return 'beat';
  if (isState(held) && isState(wants)) return wants;
  if (held === 'beat' && isState(wants)) return wants;
  return PRIORITY[wants] > PRIORITY[held] ? wants : held;
}

/** whether `def` may run while the person's state is `level` */
export function fits(def: ScriptDef, level: AttentionLevel): boolean {
  return def.under.includes(driverOf(level));
}

/**
 * Whether a moment starts its beat: live only, never with a guess (asksMe needs the certain
 * wait: `fits` checks the level), only under the states it was written for, and the user's figure
 * must be in the office for anything that goes to the user's desk.
 */
export function mayStart(def: ScriptDef, o: { live: boolean; level: AttentionLevel; meThere: boolean; atMeSide: boolean }): boolean {
  if (!o.live) return false;
  if (!fits(def, o.level)) return false;
  if (def.fromMeSide && !o.atMeSide) return false;
  const toMe = def.steps.some((s) => 'walk' in s && s.walk === 'meSide') || def.actor === 'me';
  if (toMe && !o.meThere) return false;
  return true;
}
