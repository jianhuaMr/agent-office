/** Day / night cycle from local wall-clock time (pure). */
import { mixHex } from './palette';

export type DayPhase = 'dawn' | 'day' | 'dusk' | 'night';

/** dawn 5–7, day 7–17, dusk 17–19, night 19–5 (hour = local hours, fractional) */
export function dayPhase(hour: number): DayPhase {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 5 && h < 7) return 'dawn';
  if (h >= 7 && h < 17) return 'day';
  if (h >= 17 && h < 19) return 'dusk';
  return 'night';
}

export function localHour(epochMs: number): number {
  const d = new Date(epochMs);
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
}

export interface Lighting {
  phase: DayPhase;
  /** 0 = full daylight, 1 = deep night */
  darkness: number;
  /** multiply colour for the interior (white = untouched) */
  ambient: string;
  skyTop: string;
  skyBottom: string;
  /** 0..1 star visibility */
  stars: number;
  /** 0..1 how much artificial lights (ceiling, lamps, monitors) glow */
  lamps: number;
  /** sun/moon disc colour in windows */
  orb: string;
  /** 0..1 vertical position of the orb in the window (0 = top) */
  orbY: number;
  moon: boolean;
}

const NIGHT_AMBIENT = '#4a4a82';
const DUSK_AMBIENT = '#e0a58c';
const DAWN_AMBIENT = '#c9b0c8';

const SKY = {
  day: ['#5fa8e8', '#bfe3f7'],
  dawn: ['#6f7fc4', '#f6b38a'],
  dusk: ['#5a4d9a', '#f39a62'],
  night: ['#141a3a', '#2c3566']
} as const;

function smooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function lightingAt(hour: number): Lighting {
  const h = ((hour % 24) + 24) % 24;
  const phase = dayPhase(h);
  switch (phase) {
    case 'day':
      return {
        phase,
        darkness: 0,
        ambient: '#ffffff',
        skyTop: SKY.day[0],
        skyBottom: SKY.day[1],
        stars: 0,
        lamps: 0,
        orb: '#fff6c8',
        orbY: 0.15 + 0.2 * Math.abs((h - 12) / 5),
        moon: false
      };
    case 'dawn': {
      const t = smooth((h - 5) / 2); // 0 -> 1 brighter
      const amb = t < 0.5 ? mixHex(NIGHT_AMBIENT, DAWN_AMBIENT, t * 2) : mixHex(DAWN_AMBIENT, '#ffffff', (t - 0.5) * 2);
      return {
        phase,
        darkness: 1 - t,
        ambient: amb,
        skyTop: mixHex(SKY.night[0], SKY.dawn[0], Math.min(1, t * 1.6)),
        skyBottom: mixHex(SKY.night[1], SKY.dawn[1], Math.min(1, t * 1.6)),
        stars: Math.max(0, 1 - t * 2),
        lamps: Math.max(0, 1 - t * 1.2),
        orb: '#ffd08a',
        orbY: 0.85 - t * 0.35,
        moon: false
      };
    }
    case 'dusk': {
      const t = smooth((h - 17) / 2); // 0 -> 1 darker
      const amb = t < 0.5 ? mixHex('#ffffff', DUSK_AMBIENT, t * 2) : mixHex(DUSK_AMBIENT, NIGHT_AMBIENT, (t - 0.5) * 2);
      return {
        phase,
        darkness: t,
        ambient: amb,
        skyTop: mixHex(SKY.dusk[0], SKY.night[0], Math.max(0, t - 0.4) / 0.6),
        skyBottom: mixHex(SKY.dusk[1], SKY.night[1], Math.max(0, t - 0.4) / 0.6),
        stars: Math.max(0, (t - 0.6) / 0.4),
        lamps: Math.min(1, t * 1.4),
        orb: '#ff9a5a',
        orbY: 0.5 + t * 0.45,
        moon: false
      };
    }
    default:
      return {
        phase,
        darkness: 1,
        ambient: NIGHT_AMBIENT,
        skyTop: SKY.night[0],
        skyBottom: SKY.night[1],
        stars: 1,
        lamps: 1,
        orb: '#f2eccc',
        orbY: 0.25,
        moon: true
      };
  }
}
