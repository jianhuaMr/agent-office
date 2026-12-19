/**
 * (v0.3.0) The collaboration record's moments as beats for an office engine (docs/OFFICE.md §8.3,
 * docs/COLLAB.md §3). Pure; one instance per engine (the main window's office, the board). The
 * widget gets none: it shows states only.
 *
 * - Every moment is handed over at most once (by its identity: across updates, reconnects and
 *   the same record sent again).
 * - Only a moment that is new to this page AND playable now (live, recent: `isPlayable`) is acted
 *   out. Everything the page finds when it first learns the record — a window opened or reloaded
 *   mid-way, the replay at start — is history: never acted out, only its end state is drawn
 *   (`leavesEndState`: a request still open, a delivery's copy on the user's desk).
 * - A moment that is not playable when it arrives (made long after the fact) is the same: its
 *   end state, no walk.
 */
import { collabView, isBeatMoment, isPlayable, leavesEndState, type CollabMoment, type CollabState } from '@shared/collab';
import type { OfficeBeat, OfficeEngine } from '../engine/api';

/** a beat for the engine, and whether its moment leaves an end state when it is not acted out */
export interface FedBeat {
  beat: OfficeBeat;
  endState: boolean;
}

/** how many moment keys are remembered (the record keeps at most COLLAB_TIMING.maxMoments) */
const SEEN_MAX = 2000;

function keyOf(m: CollabMoment): string {
  return `${m.id}|${m.kind}|${m.agentId ?? ''}|${m.startAt}`;
}

export class BeatFeed {
  private readonly seen = new Set<string>();
  /** the page knows the record: what arrives from now on is news */
  private primed = false;

  /**
   * The beats to hand to the engine for the record as it is now (oldest first). Call it after the
   * engine got the agents of the same update (a beat needs the state it belongs to).
   */
  next(state: CollabState | null | undefined, now: number): FedBeat[] {
    if (!state) return [];
    const out: FedBeat[] = [];
    for (const m of collabView(state, now).history) {
      if (!isBeatMoment(m)) continue;
      const key = keyOf(m);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      const live = this.primed && isPlayable(m, now);
      const endState = leavesEndState(m);
      if (!live && !endState) continue;
      const beat: OfficeBeat = { kind: m.kind, agentId: m.agentId, live };
      if (m.reason) beat.reason = m.reason;
      if (m.kind === 'delivery') beat.at = m.startAt;
      out.push({ beat, endState });
    }
    this.primed = true;
    if (this.seen.size > SEEN_MAX) {
      // forget the oldest half (the record has dropped them long since)
      let n = this.seen.size - SEEN_MAX / 2;
      for (const k of this.seen) {
        if (n-- <= 0) break;
        this.seen.delete(k);
      }
    }
    return out;
  }
}

/**
 * Hand the record's new moments to an engine (after it got the agents of the same update). A live
 * beat the engine cannot act out (it does not fit what it shows right now) still leaves its end
 * state, like a moment that is not live.
 */
export function feedBeats(engine: Pick<OfficeEngine, 'beat'> | null | undefined, feed: BeatFeed, state: CollabState | null | undefined, now: number): void {
  if (!engine?.beat) return;
  for (const { beat, endState } of feed.next(state, now)) {
    const played = engine.beat(beat);
    if (!played && beat.live && endState) engine.beat({ ...beat, live: false });
  }
}
