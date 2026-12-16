/**
 * Day / night cycle from local wall-clock time (pure). (WP11, docs/OFFICE.md §3.5) Five periods
 * that feel like different worlds, all with the people readable:
 *
 *   dawn  6–9    cool blue-pink room, slanted sun beams through the windows
 *   day   9–17   neutral: nothing tinted
 *   dusk  17–19  golden, the ceiling lights ramp up
 *   night 19–23  warm, dim ceiling lights; deep-blue windows with city lights; working desks' lamps
 *   late  23–6   ceiling off: only working desks' lamp pools, monitors, elevator and exit lights
 *
 * Blends: night → late over 22:30–23:00, late → dawn over 5:30–6:00 (no jumps).
 */
import { mixHex } from './palette';

export type DayPhase = 'dawn' | 'day' | 'dusk' | 'night' | 'late';

export function dayPhase(hour: number): DayPhase {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 6 && h < 9) return 'dawn';
  if (h >= 9 && h < 17) return 'day';
  if (h >= 17 && h < 19) return 'dusk';
  if (h >= 19 && h < 23) return 'night';
  return 'late';
}

export function localHour(epochMs: number): number {
  const d = new Date(epochMs);
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
}

export interface Lighting {
  phase: DayPhase;
  /** 0 = full daylight, 1 = deepest night */
  darkness: number;
  /** multiply colour for the interior (white = untouched) */
  ambient: string;
  skyTop: string;
  skyBottom: string;
  /** 0..1 star visibility */
  stars: number;
  /** 0..1 how much desk lamps and monitors glow */
  lamps: number;
  /** 0..1 ceiling lights (ramp up at dusk, warm and dim at night, off late) */
  ceiling: number;
  /** 0..1 slanted sun beams on the floor (dawn; low golden sun at dusk) */
  beams: number;
  beamColor: string;
  /** 0..1 lit windows of the city outside */
  city: number;
  /** sun/moon disc colour in windows */
  orb: string;
  /** 0..1 vertical position of the orb in the window (0 = top) */
  orbY: number;
  moon: boolean;
}

const LATE_AMBIENT = '#34375f';
const NIGHT_AMBIENT = '#57527f';
const DUSK_AMBIENT = '#efc69a';
const DAWN_AMBIENT = '#b9b2d4';

const SKY = {
  day: ['#5fa8e8', '#bfe3f7'],
  dawn: ['#6f7fc4', '#f6b38a'],
  dusk: ['#5a4d9a', '#f39a62'],
  night: ['#101634', '#24306a']
} as const;

function smooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** the share of lit city windows after 23:00; dawn starts from it so 06:00 does not jump */
const LATE_CITY = 0.55;

function night(phase: DayPhase, late: number): Lighting {
  // late: 0 = evening (19–22:30), 1 = after 23:00
  return {
    phase,
    darkness: 0.85 + 0.15 * late,
    ambient: mixHex(NIGHT_AMBIENT, LATE_AMBIENT, late),
    skyTop: SKY.night[0],
    skyBottom: SKY.night[1],
    stars: 1,
    lamps: 1,
    ceiling: 0.85 * (1 - late),
    beams: 0,
    beamColor: '#ffd9a0',
    city: 1 - (1 - LATE_CITY) * late,
    orb: '#f2eccc',
    orbY: 0.25,
    moon: true
  };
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
        ceiling: 0,
        beams: 0,
        beamColor: '#fff4d8',
        city: 0,
        orb: '#fff6c8',
        orbY: 0.15 + 0.2 * Math.abs((h - 13) / 4),
        moon: false
      };
    case 'dawn': {
      const t = (h - 6) / 3; // 0 -> 1 brighter
      const amb = t < 0.5 ? mixHex(LATE_AMBIENT, DAWN_AMBIENT, smooth(t * 2)) : mixHex(DAWN_AMBIENT, '#ffffff', smooth((t - 0.5) * 2));
      return {
        phase,
        darkness: Math.max(0, 1 - smooth(t) * 1.05),
        ambient: amb,
        skyTop: mixHex(SKY.night[0], SKY.dawn[0], Math.min(1, t * 2.2)),
        skyBottom: mixHex(SKY.night[1], SKY.dawn[1], Math.min(1, t * 2.2)),
        stars: Math.max(0, 1 - t * 3),
        lamps: Math.max(0, 1 - t * 1.6),
        ceiling: 0,
        // the sun clears the skyline soon after 6 and climbs out of the windows by 9
        beams: Math.sin(Math.PI * Math.min(1, Math.max(0, (h - 6.05) / 2.95))) * 0.95,
        beamColor: mixHex('#ffc9a8', '#fff0cc', t),
        city: LATE_CITY * Math.max(0, 1 - t * 2.5),
        orb: '#ffd08a',
        orbY: 0.85 - t * 0.5,
        moon: false
      };
    }
    case 'dusk': {
      const t = (h - 17) / 2; // 0 -> 1 darker
      const amb = t < 0.55 ? mixHex('#ffffff', DUSK_AMBIENT, smooth(t / 0.55)) : mixHex(DUSK_AMBIENT, NIGHT_AMBIENT, smooth((t - 0.55) / 0.45));
      return {
        phase,
        darkness: 0.85 * smooth(t),
        ambient: amb,
        skyTop: mixHex(SKY.dusk[0], SKY.night[0], Math.max(0, t - 0.4) / 0.6),
        skyBottom: mixHex(SKY.dusk[1], SKY.night[1], Math.max(0, t - 0.4) / 0.6),
        stars: Math.max(0, (t - 0.6) / 0.4),
        lamps: Math.min(1, t * 1.5),
        ceiling: 0.85 * smooth(t * 1.4),
        beams: 0.7 * Math.sin(Math.PI * Math.min(1, t * 1.25)),
        beamColor: '#ffc27a',
        city: smooth((t - 0.35) / 0.65),
        orb: '#ff9a5a',
        orbY: 0.5 + t * 0.45,
        moon: false
      };
    }
    case 'night':
      return night(phase, h >= 22.5 ? smooth((h - 22.5) * 2) : 0);
    default: {
      const L = night(phase, 1);
      if (h >= 5.5 && h < 6) {
        // the first light: blend into dawn's start
        const k = smooth((h - 5.5) * 2);
        const D = lightingAt(6);
        L.ambient = mixHex(L.ambient, D.ambient, k);
        L.skyTop = mixHex(L.skyTop, D.skyTop, k);
        L.skyBottom = mixHex(L.skyBottom, D.skyBottom, k);
      }
      return L;
    }
  }
}
