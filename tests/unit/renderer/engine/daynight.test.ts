import { describe, expect, it } from 'vitest';
import { dayPhase, lightingAt } from '../../../../src/renderer/src/engine/core/daynight';
import { hexToRgb } from '../../../../src/renderer/src/engine/core/palette';

const lum = (hex: string): number => {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

describe('day / night', () => {
  it('maps hours to five periods (dawn 6–9, day 9–17, dusk 17–19, night 19–23, late 23–6)', () => {
    const cases: [number, string][] = [
      [0, 'late'],
      [5.99, 'late'],
      [6, 'dawn'],
      [8.99, 'dawn'],
      [9, 'day'],
      [10.5, 'day'],
      [16.99, 'day'],
      [17, 'dusk'],
      [18.99, 'dusk'],
      [19, 'night'],
      [22.99, 'night'],
      [23, 'late'],
      [24, 'late'],
      [-1, 'late'],
      [30.5, 'dawn']
    ];
    for (const [h, phase] of cases) expect(dayPhase(h), `hour ${h}`).toBe(phase);
  });

  it('day is untouched daylight; night is dark with lamps, a dim ceiling and stars', () => {
    const day = lightingAt(10.5);
    expect(day.darkness).toBe(0);
    expect(day.ambient).toBe('#ffffff');
    expect(day.lamps).toBe(0);
    expect(day.ceiling).toBe(0);
    expect(day.beams).toBe(0);
    const night = lightingAt(21);
    expect(night.darkness).toBeGreaterThan(0.7);
    expect(night.lamps).toBe(1);
    expect(night.ceiling).toBeGreaterThan(0.5);
    expect(night.city).toBe(1);
    expect(night.stars).toBe(1);
    expect(night.moon).toBe(true);
  });

  it('late night switches the ceiling off and is darker than the evening', () => {
    const night = lightingAt(21);
    const late = lightingAt(23.5);
    expect(late.phase).toBe('late');
    expect(late.ceiling).toBe(0);
    expect(late.lamps).toBe(1);
    expect(late.darkness).toBeGreaterThan(night.darkness);
    expect(lum(late.ambient)).toBeLessThan(lum(night.ambient));
  });

  it('10:30 and 23:00 are different worlds', () => {
    const a = lightingAt(10.5);
    const b = lightingAt(23);
    expect(lum(a.ambient) - lum(b.ambient)).toBeGreaterThan(150);
  });

  it('dawn has slanted sun beams, dusk ramps the ceiling lights up', () => {
    expect(lightingAt(6.5).beams).toBeGreaterThan(0.3);
    expect(lightingAt(7.5).beams).toBeGreaterThan(lightingAt(6.1).beams);
    expect(lightingAt(17.2).ceiling).toBeLessThan(lightingAt(18.5).ceiling);
    expect(lightingAt(18).ambient).not.toBe('#ffffff');
  });

  it('no jumps at the period borders', () => {
    for (const h of [6, 9, 17, 19, 23]) {
      const a = lightingAt(h - 0.01);
      const b = lightingAt(h + 0.01);
      expect(Math.abs(a.darkness - b.darkness), `darkness at ${h}`).toBeLessThan(0.06);
      expect(Math.abs(a.ceiling - b.ceiling), `ceiling at ${h}`).toBeLessThan(0.06);
      expect(Math.abs(lum(a.ambient) - lum(b.ambient)), `ambient at ${h}`).toBeLessThan(12);
    }
  });

  it('lit city windows never jump, minute by minute through the whole day (06:00 included)', () => {
    let prev = lightingAt(0).city;
    for (let m = 1; m <= 24 * 60; m++) {
      const c = lightingAt(m / 60).city;
      expect(Math.abs(c - prev), `city at ${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`).toBeLessThan(0.03);
      prev = c;
    }
    // the late share carries into dawn and fades from there
    expect(Math.abs(lightingAt(5.99).city - lightingAt(6.01).city)).toBeLessThan(0.02);
    expect(lightingAt(6.3).city).toBeLessThan(lightingAt(5.9).city);
  });

  it('dusk and dawn interpolate monotonically', () => {
    let prev = -1;
    for (let h = 17; h < 19; h += 0.25) {
      const d = lightingAt(h).darkness;
      expect(d).toBeGreaterThanOrEqual(prev);
      prev = d;
    }
    prev = 2;
    for (let h = 6; h < 9; h += 0.25) {
      const d = lightingAt(h).darkness;
      expect(d).toBeLessThanOrEqual(prev);
      prev = d;
    }
  });
});
