import { describe, expect, it } from 'vitest';
import type { AttentionLevel } from '@shared/attention';
import { decide, driverOf, fits, mayStart, PRIORITY, SCRIPTS, type Claim } from '../../../../src/renderer/src/engine/sim/scripts';

/* (v0.3.0) action scripts and the priority table (docs/OFFICE.md §8.3), pure */

const CLAIMS: readonly Claim[] = ['idleBehaviour', 'beat', 'work', 'wait'];

describe('the priority table', () => {
  it('ranks: a certain wait > real work > a beat > idle behaviour', () => {
    expect(PRIORITY.wait).toBeGreaterThan(PRIORITY.work);
    expect(PRIORITY.work).toBeGreaterThan(PRIORITY.beat);
    expect(PRIORITY.beat).toBeGreaterThan(PRIORITY.idleBehaviour);
  });

  // held (row) × wants (column) → what holds the person afterwards, for a beat that was NOT
  // written for the person's current state
  const TABLE: Record<Claim, Record<Claim, Claim>> = {
    idleBehaviour: { idleBehaviour: 'idleBehaviour', beat: 'beat', work: 'work', wait: 'wait' },
    beat: { idleBehaviour: 'beat', beat: 'beat', work: 'work', wait: 'wait' },
    // a new state replaces the old one: the snapshot says what is true now
    work: { idleBehaviour: 'work', beat: 'work', work: 'work', wait: 'wait' },
    wait: { idleBehaviour: 'wait', beat: 'wait', work: 'work', wait: 'wait' }
  };

  for (const held of CLAIMS) {
    for (const wants of CLAIMS) {
      it(`${held} held, ${wants} asks → ${TABLE[held][wants]}`, () => {
        expect(decide(held, wants)).toBe(TABLE[held][wants]);
      });
    }
  }

  it('real work always beats idle behaviour, whichever came first', () => {
    expect(decide('idleBehaviour', 'work')).toBe('work');
    expect(decide('work', 'idleBehaviour')).toBe('work');
  });

  it('a certain wait beats everything that is not a state change', () => {
    for (const c of ['idleBehaviour', 'beat'] as const) {
      expect(decide(c, 'wait')).toBe('wait');
      expect(decide('wait', c)).toBe('wait');
    }
  });

  it("a beat written for the current state is that state's picture: it holds (asksMe under the wait, the ✓ carried back while working)", () => {
    expect(decide('wait', 'beat', true)).toBe('beat');
    expect(decide('work', 'beat', true)).toBe('beat');
    expect(decide('beat', 'work', true)).toBe('beat');
    expect(decide('beat', 'wait', true)).toBe('beat');
    expect(decide('idleBehaviour', 'beat', true)).toBe('beat');
  });

  it("a state change cuts a beat that was not written for it", () => {
    expect(decide('beat', 'work', false)).toBe('work');
    expect(decide('beat', 'wait', false)).toBe('wait');
  });
});

describe('state drivers', () => {
  const cases: [AttentionLevel, 'idle' | 'work' | 'wait'][] = [
    ['waiting', 'wait'],
    ['working', 'work'],
    ['error', 'work'],
    ['maybeWaiting', 'work'],
    ['unconfirmed', 'work'],
    ['calm', 'idle'],
    ['delivered', 'idle'],
    ['offline', 'idle']
  ];
  it.each(cases)('%s drives %s', (level, driver) => {
    expect(driverOf(level)).toBe(driver);
  });

  it('a guessed wait is never acted out as a certain one: asksMe runs only under the certain wait', () => {
    expect(fits(SCRIPTS.asksMe, 'waiting')).toBe(true);
    expect(fits(SCRIPTS.asksMe, 'maybeWaiting')).toBe(false);
    expect(fits(SCRIPTS.asksMe, 'unconfirmed')).toBe(false);
    expect(fits(SCRIPTS.asksMe, 'working')).toBe(false);
  });
});

describe('mayStart', () => {
  const base = { live: true, level: 'waiting' as AttentionLevel, meThere: true, atMeSide: false };

  it('a moment that is not live (history, a replay) never starts a beat', () => {
    for (const def of Object.values(SCRIPTS)) {
      for (const level of ['waiting', 'working', 'calm', 'delivered'] as AttentionLevel[]) {
        expect(mayStart(def, { live: false, level, meThere: true, atMeSide: true })).toBe(false);
      }
    }
  });

  it('only under the states the beat was written for', () => {
    expect(mayStart(SCRIPTS.asksMe, base)).toBe(true);
    expect(mayStart(SCRIPTS.asksMe, { ...base, level: 'maybeWaiting' })).toBe(false);
    expect(mayStart(SCRIPTS.delivery, { ...base, level: 'delivered' })).toBe(true);
    expect(mayStart(SCRIPTS.delivery, { ...base, level: 'working' })).toBe(false);
  });

  it("the continuations of a wait (✓, not run, gone) start only at the user's desk", () => {
    for (const def of [SCRIPTS.approved, SCRIPTS.notApproved, SCRIPTS.requestGone]) {
      expect(mayStart(def, { ...base, level: 'working' })).toBe(false);
      expect(mayStart(def, { ...base, level: 'working', atMeSide: true })).toBe(true);
      expect(mayStart(def, { ...base, level: 'calm', atMeSide: true })).toBe(true);
      // a new certain wait: the state applies, no walk back
      expect(mayStart(def, { ...base, level: 'waiting', atMeSide: true })).toBe(false);
    }
  });

  it("nothing goes to the user's desk without the user's figure in the office", () => {
    expect(mayStart(SCRIPTS.asksMe, { ...base, meThere: false })).toBe(false);
    expect(mayStart(SCRIPTS.delivery, { ...base, level: 'delivered', meThere: false })).toBe(false);
    expect(mayStart(SCRIPTS.handover, { ...base, level: 'calm', meThere: false })).toBe(false);
  });
});

describe('the scripts', () => {
  it('are declarative step lists: walk to a place, carry something, hold, come back', () => {
    for (const def of Object.values(SCRIPTS)) {
      expect(def.steps.length).toBeGreaterThan(0);
      for (const st of def.steps) expect('walk' in st || 'hold' in st || 'drop' in st).toBe(true);
    }
    // every beat but the open-ended wait ends at home
    for (const def of Object.values(SCRIPTS)) {
      if (def.kind === 'asksMe') {
        expect(def.steps.at(-1)).toMatchObject({ hold: 'state' });
        continue;
      }
      expect(def.steps.at(-1)).toMatchObject({ walk: 'home' });
    }
  });
});
