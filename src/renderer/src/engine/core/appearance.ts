/**
 * Deterministic character appearance from `avatarSeed` (pure, no DOM).
 * The same seed always yields the same look in the office, the widget and UI avatars.
 */
import type { AgentKind } from '../../../../shared/types';
import { PAL } from './palette';
import { mulberry32, pickIndex } from './rng';

export type HairStyle = 'short' | 'long' | 'bun' | 'curly' | 'spiky' | 'bob' | 'bald' | 'ponytail';
export type Accessory = 'none' | 'glasses' | 'headphones' | 'cap' | 'beanie' | 'bow' | 'shades';

export const HAIR_STYLES: readonly HairStyle[] = ['short', 'long', 'bun', 'curly', 'spiky', 'bob', 'bald', 'ponytail'];
export const ACCESSORIES: readonly Accessory[] = ['none', 'glasses', 'headphones', 'cap', 'beanie', 'bow', 'shades'];

/** [base, shade] */
export type Ramp = readonly [string, string];

export const SKIN_TONES: readonly Ramp[] = [
  ['#fde3cf', '#efbea4'],
  ['#f6cfaa', '#e0a682'],
  ['#e5ae7f', '#c8875b'],
  ['#c98f5e', '#a66e45'],
  ['#97623e', '#744629'],
  ['#6c4331', '#4f2f22']
];

export const HAIR_COLORS: readonly Ramp[] = [
  ['#43333f', '#2e2230'], // soft black
  ['#5e3a29', '#41271c'], // dark brown
  ['#8d5835', '#663d23'], // brown
  ['#b5552f', '#853923'], // auburn
  ['#e08a3c', '#b3612a'], // ginger
  ['#ecc86c', '#c69c47'], // blonde
  ['#ede2cb', '#c4b59c'], // platinum
  ['#a8a3b3', '#7c7889'], // grey
  ['#ec8aa2', '#bd5874'], // pink
  ['#45a8a0', '#2a7472'], // teal
  ['#9068b5', '#674590'], // purple
  ['#5578c4', '#36529c'] // blue
];

/** 16 shirt colours; RolePreset.colorHint (0..15) indexes this table. */
export const SHIRT_COLORS: readonly Ramp[] = [
  [PAL.teal2, PAL.teal1],
  [PAL.orange, PAL.orange0],
  [PAL.red, PAL.red0],
  [PAL.yellow, '#d0973a'],
  [PAL.plum2, PAL.plum1],
  [PAL.green2, PAL.green1],
  [PAL.blue, PAL.navy],
  [PAL.sky, PAL.blue],
  [PAL.pink, PAL.rose],
  [PAL.cream1, PAL.cream0],
  [PAL.white, PAL.grey3],
  [PAL.grey1, PAL.grey0],
  [PAL.teal3, PAL.teal2],
  [PAL.green3, PAL.green2],
  [PAL.wood3, PAL.wood2],
  ['#3c4c80', PAL.navy]
];

export const PANTS_COLORS: readonly Ramp[] = [
  ['#33416e', '#232d50'], // navy
  ['#4d4a5c', '#353342'], // charcoal
  ['#b8996a', '#94784f'], // khaki
  ['#6f4a33', '#4f3324'], // brown
  ['#4f6fa6', '#3a5382'], // denim
  ['#5a3d5c', '#402a43'] // plum
];

export const SHOE_COLORS: readonly Ramp[] = [
  ['#3b2a35', '#2b1d2b'],
  ['#6b4430', '#4a2e2b'],
  ['#f3ede0', '#c9c1b2'],
  ['#d4473d', '#9c2f3a']
];

/** accessory colours (caps, beanies, bows, headphones) */
export const ACCESSORY_COLORS: readonly Ramp[] = [
  [PAL.teal2, PAL.teal1],
  [PAL.orange, PAL.orange0],
  [PAL.red, PAL.red0],
  [PAL.yellow, '#d0973a'],
  [PAL.pink, PAL.rose],
  [PAL.blue, PAL.navy],
  [PAL.green2, PAL.green1],
  [PAL.grey1, PAL.grey0]
];

export interface Appearance {
  seed: number;
  kind: AgentKind;
  skin: number;
  hairStyle: HairStyle;
  hair: number;
  shirt: number;
  pants: number;
  shoes: number;
  accessory: Accessory;
  accColor: number;
  beard: boolean;
  /** interns (subagents) wear a lanyard badge + small backpack */
  intern: boolean;
}

function weighted<T>(rnd: () => number, items: readonly (readonly [T, number])[]): T {
  let total = 0;
  for (const [, w] of items) total += w;
  let r = rnd() * total;
  for (const [v, w] of items) {
    r -= w;
    if (r < 0) return v;
  }
  return items[items.length - 1]![0];
}

export function appearanceFromSeed(seed: number, kind: AgentKind = 'main', colorHint?: number): Appearance {
  const rnd = mulberry32(seed >>> 0);
  const skin = pickIndex(rnd, SKIN_TONES.length);
  const hairStyle = HAIR_STYLES[pickIndex(rnd, HAIR_STYLES.length)]!;
  const hair = pickIndex(rnd, HAIR_COLORS.length);
  const shirtRoll = pickIndex(rnd, SHIRT_COLORS.length);
  const shirt = colorHint !== undefined && Number.isFinite(colorHint) ? Math.abs(Math.floor(colorHint)) % SHIRT_COLORS.length : shirtRoll;
  const pants = pickIndex(rnd, PANTS_COLORS.length);
  const shoes = pickIndex(rnd, SHOE_COLORS.length);
  let accessory = weighted<Accessory>(rnd, [
    ['none', 4],
    ['glasses', 2.2],
    ['headphones', 1.4],
    ['cap', 1],
    ['beanie', 1],
    ['bow', 1],
    ['shades', 0.6]
  ]);
  const accColor = pickIndex(rnd, ACCESSORY_COLORS.length);
  const beardRoll = rnd();
  const beard = hairStyle === 'bald' || ((hairStyle === 'short' || hairStyle === 'spiky' || hairStyle === 'curly') && beardRoll < 0.22);
  // hats sit badly on top-knots: fall back to glasses
  if ((accessory === 'cap' || accessory === 'beanie') && (hairStyle === 'bun' || hairStyle === 'spiky')) accessory = 'glasses';
  if (accessory === 'bow' && hairStyle === 'bald') accessory = 'headphones';
  return { seed: seed >>> 0, kind, skin, hairStyle, hair, shirt, pants, shoes, accessory, accColor, beard, intern: kind === 'subagent' };
}

export function appearanceKey(a: Appearance): string {
  return [a.skin, a.hairStyle, a.hair, a.shirt, a.pants, a.shoes, a.accessory, a.accColor, a.beard ? 1 : 0, a.intern ? 1 : 0].join('.');
}
