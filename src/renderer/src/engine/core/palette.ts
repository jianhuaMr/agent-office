/**
 * The Agent Office palette (original, ~32 core colours): warm woods, cream & plum walls,
 * teal / orange accents, soft greens. Every sprite, prop and recolour slot draws from it
 * (plus the skin ramps in appearance.ts).
 */
export const PAL = {
  // darks / outlines (plum-brown, never pure black)
  ink: '#2b1d2b',
  plum0: '#432b45',
  plum1: '#644063',
  plum2: '#8e6283',
  plum3: '#b98ea6',
  // woods
  wood0: '#4a2e2b',
  wood1: '#77492f',
  wood2: '#a66a3f',
  wood3: '#cc8f55',
  wood4: '#e8b87a',
  // creams
  cream0: '#c7b293',
  cream1: '#e8d6b4',
  cream2: '#fbf0d9',
  white: '#fffaf0',
  // teals
  teal0: '#173f47',
  teal1: '#236a72',
  teal2: '#36a09a',
  teal3: '#78d3bf',
  // warm accents
  red0: '#9c2f3a',
  red: '#d4473d',
  orange0: '#d8652b',
  orange: '#f29340',
  yellow: '#f7c95c',
  yellow1: '#fff0a6',
  // greens
  green0: '#244a32',
  green1: '#3b7a40',
  green2: '#69a94b',
  green3: '#a9d46b',
  // blues
  navy: '#26325a',
  blue: '#3e64a8',
  sky: '#76abe0',
  sky1: '#c2e2f5',
  // greys
  grey0: '#363443',
  grey1: '#5f5d72',
  grey2: '#9c99ae',
  grey3: '#d4d2de',
  // pinks
  pink: '#ea8296',
  rose: '#b44d6c'
} as const;

export type PalKey = keyof typeof PAL;

/** '#rrggbb' -> [r,g,b] */
export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function mixHex(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

/** Accent ramps used for project tints (pod plates, mugs, intern lanyards). [base, shade] */
export const ACCENTS: readonly (readonly [string, string])[] = [
  [PAL.teal2, PAL.teal1],
  [PAL.orange, PAL.orange0],
  [PAL.pink, PAL.rose],
  [PAL.sky, PAL.blue],
  [PAL.green2, PAL.green1],
  [PAL.yellow, PAL.orange0],
  [PAL.plum3, PAL.plum1],
  [PAL.red, PAL.red0]
];
