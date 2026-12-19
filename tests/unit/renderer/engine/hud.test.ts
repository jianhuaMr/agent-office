import { describe, expect, it } from 'vitest';
import { CAPTION_ROTATE_MS, CaptionRotator, MAX_TEXT_BUBBLES, pickBubbles, type BubbleCandidate } from '../../../../src/renderer/src/engine/sim/hud';

const b = (id: string, level: BubbleCandidate['level'], since: number, liveAt?: number, order = 0): BubbleCandidate => ({ id, level, since, liveAt, order });

describe('pickBubbles (at most 2 text bubbles)', () => {
  it('never returns more than two', () => {
    const cands = Array.from({ length: 10 }, (_, i) => b(`w${i}`, 'working', i, 1000 + i, i));
    expect(MAX_TEXT_BUBBLES).toBe(2);
    expect(pickBubbles(cands)).toHaveLength(2);
  });

  it('needs-me first (most urgent level, then waiting longest), then the latest live text', () => {
    const cands = [
      b('working-new', 'working', 0, 9000, 0),
      b('maybe', 'maybeWaiting', 100, undefined, 1),
      b('waiting-late', 'waiting', 500, undefined, 2),
      b('waiting-early', 'waiting', 200, undefined, 3)
    ];
    expect(pickBubbles(cands)).toEqual(['waiting-early', 'waiting-late']);
    expect(pickBubbles(cands, 3)).toEqual(['waiting-early', 'waiting-late', 'maybe']);
  });

  it('fills up with the working agents whose live text changed most recently', () => {
    const cands = [b('old', 'working', 0, 1000, 0), b('fresh', 'working', 0, 5000, 1), b('none', 'working', 0, undefined, 2), b('err', 'error', 10, undefined, 3)];
    expect(pickBubbles(cands)).toEqual(['err', 'fresh']);
  });

  it('calm and delivered agents keep their icon only', () => {
    expect(pickBubbles([b('d', 'delivered', 0), b('c', 'calm', 0)])).toEqual([]);
  });
});

describe('CaptionRotator', () => {
  const work = [
    { id: 'a', level: 'working' as const },
    { id: 'b', level: 'working' as const },
    { id: 'c', level: 'working' as const }
  ];

  it('rotates through working agents every 5 s', () => {
    const r = new CaptionRotator();
    const seen: (string | null)[] = [];
    for (let t = 0; t <= 4 * CAPTION_ROTATE_MS; t += 1000) seen.push(r.pick(work, t));
    expect(seen.slice(0, 5)).toEqual(['a', 'a', 'a', 'a', 'a']);
    expect(seen[5]).toBe('b');
    expect(seen[10]).toBe('c');
    expect(seen[15]).toBe('a');
  });

  it('pins the most urgent agent while somebody needs me, then rotates again', () => {
    const r = new CaptionRotator();
    r.pick(work, 0);
    const urgent = [{ id: 'w', level: 'waiting' as const }, ...work];
    for (let t = 1000; t < 60_000; t += 1000) expect(r.pick(urgent, t)).toBe('w');
    expect(r.pick(work, 60_000)).toBe('a');
    expect(r.pick(work, 60_000 + CAPTION_ROTATE_MS)).toBe('b');
  });

  it('(v0.3.0) declares when the next subject takes the strip (none while pinned or alone)', () => {
    const r = new CaptionRotator();
    r.pick(work, 0);
    expect(r.nextAt).toBe(CAPTION_ROTATE_MS);
    r.pick(work, CAPTION_ROTATE_MS + 10);
    expect(r.nextAt).toBe(2 * CAPTION_ROTATE_MS + 10);
    r.pick([{ id: 'w', level: 'waiting' }, ...work], 20_000);
    expect(r.nextAt).toBe(Infinity);
    r.pick([{ id: 'a', level: 'working' }], 21_000);
    expect(r.nextAt).toBe(Infinity);
    r.pick([{ id: 'z', level: 'calm' }], 22_000);
    expect(r.nextAt).toBe(Infinity);
  });

  it('shows deliveries when nobody works, and nothing when everyone rests', () => {
    const r = new CaptionRotator();
    expect(r.pick([{ id: 'd', level: 'delivered' }, { id: 'z', level: 'calm' }], 0)).toBe('d');
    expect(r.pick([{ id: 'z', level: 'calm' }], 1000)).toBeNull();
  });

  it('(WP9) an agent whose state cannot be confirmed is named, never summed up as "everyone rests"', () => {
    const r = new CaptionRotator();
    expect(r.pick([{ id: 'u', level: 'unconfirmed' }], 0)).toBe('u');
    expect(r.pick([{ id: 'u', level: 'unconfirmed' }, { id: 'z', level: 'calm' }], 1000)).toBe('u');
    // it takes its turn with the working agents (roster order: working before unconfirmed)
    const r2 = new CaptionRotator();
    const mixed = [{ id: 'a', level: 'working' as const }, { id: 'u', level: 'unconfirmed' as const }];
    expect(r2.pick(mixed, 0)).toBe('a');
    expect(r2.pick(mixed, CAPTION_ROTATE_MS)).toBe('u');
  });
});
