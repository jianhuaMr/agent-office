import { describe, expect, it } from 'vitest';
import { dayPhase, lightingAt } from '../../../../src/renderer/src/engine/core/daynight';

describe('day / night', () => {
  it('maps hours to phases (dawn 5–7, day 7–17, dusk 17–19, night 19–5)', () => {
    const cases: [number, string][] = [
      [0, 'night'],
      [4.99, 'night'],
      [5, 'dawn'],
      [6.99, 'dawn'],
      [7, 'day'],
      [10.5, 'day'],
      [16.99, 'day'],
      [17, 'dusk'],
      [18.99, 'dusk'],
      [19, 'night'],
      [22, 'night'],
      [23.99, 'night'],
      [24, 'night'],
      [-1, 'night'],
      [29, 'dawn']
    ];
    for (const [h, phase] of cases) expect(dayPhase(h), `hour ${h}`).toBe(phase);
  });

  it('day is untouched daylight; night is dark with lamps and stars', () => {
    const day = lightingAt(10.5);
    expect(day.darkness).toBe(0);
    expect(day.ambient).toBe('#ffffff');
    expect(day.lamps).toBe(0);
    const night = lightingAt(22);
    expect(night.darkness).toBe(1);
    expect(night.lamps).toBe(1);
    expect(night.stars).toBe(1);
    expect(night.moon).toBe(true);
    expect(night.ambient).not.toBe('#ffffff');
  });

  it('dusk and dawn interpolate monotonically', () => {
    let prev = -1;
    for (let h = 17; h < 19; h += 0.25) {
      const d = lightingAt(h).darkness;
      expect(d).toBeGreaterThanOrEqual(prev);
      prev = d;
    }
    prev = 2;
    for (let h = 5; h < 7; h += 0.25) {
      const d = lightingAt(h).darkness;
      expect(d).toBeLessThanOrEqual(prev);
      prev = d;
    }
  });
});
