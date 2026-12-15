import { describe, expect, it } from 'vitest';
import { appearanceFromSeed, appearanceKey, HAIR_COLORS, PANTS_COLORS, SHIRT_COLORS, SKIN_TONES } from '../../../../src/renderer/src/engine/core/appearance';
import { hashString, mulberry32 } from '../../../../src/renderer/src/engine/core/rng';

const SEEDS = Array.from({ length: 600 }, (_, i) => hashString(`agent-${i}`));

describe('appearance', () => {
  it('is deterministic for a seed', () => {
    for (const s of SEEDS.slice(0, 100)) {
      expect(appearanceFromSeed(s)).toEqual(appearanceFromSeed(s));
      expect(appearanceFromSeed(s, 'subagent')).toEqual(appearanceFromSeed(s, 'subagent'));
    }
  });

  it('mulberry32 is deterministic and in [0, 1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 100; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('has enough variety across seeds', () => {
    const all = SEEDS.map((s) => appearanceFromSeed(s));
    const distinct = <T>(f: (a: (typeof all)[number]) => T): number => new Set(all.map(f)).size;
    // indices into the palettes: palettes are large enough and actually used
    expect(SKIN_TONES.length).toBeGreaterThanOrEqual(5);
    expect(HAIR_COLORS.length).toBeGreaterThanOrEqual(8);
    expect(SHIRT_COLORS.length).toBeGreaterThanOrEqual(12);
    expect(PANTS_COLORS.length).toBeGreaterThanOrEqual(4);
    expect(distinct((a) => a.skin)).toBe(SKIN_TONES.length);
    expect(distinct((a) => a.hairStyle)).toBeGreaterThanOrEqual(6);
    expect(distinct((a) => a.hair)).toBe(HAIR_COLORS.length);
    expect(distinct((a) => a.shirt)).toBe(SHIRT_COLORS.length);
    expect(distinct((a) => a.pants)).toBe(PANTS_COLORS.length);
    expect(distinct((a) => a.accessory)).toBeGreaterThanOrEqual(5);
    // nearly every agent looks different
    expect(new Set(all.map(appearanceKey)).size).toBeGreaterThan(SEEDS.length * 0.9);
  });

  it('marks subagents as interns (badge + backpack) and only them', () => {
    for (const s of SEEDS.slice(0, 50)) {
      expect(appearanceFromSeed(s, 'subagent').intern).toBe(true);
      expect(appearanceFromSeed(s, 'main').intern).toBe(false);
    }
  });

  it('bald characters always have a beard; colorHint picks the shirt', () => {
    for (const s of SEEDS) {
      const a = appearanceFromSeed(s);
      if (a.hairStyle === 'bald') expect(a.beard).toBe(true);
    }
    expect(appearanceFromSeed(SEEDS[0]!, 'main', 3).shirt).toBe(3);
    expect(appearanceFromSeed(SEEDS[0]!, 'main', SHIRT_COLORS.length + 3).shirt).toBe(3);
  });
});
