/**
 * (WP9) The status legend shared by every surface (docs/TRUST.md §2.6): the widget (cards,
 * pill, badges, hover / quick cards), the office (list dots, detail, top bar, feed), the
 * engine's island badges and the tray marker. One colour per attention level; CSS mirrors these
 * values as `--lg-*` custom properties (a unit test keeps them equal).
 *
 *   working       green, low saturation   types, looks at the screen
 *   waiting       amber                   raises a hand, "!"
 *   maybeWaiting  light amber             a small raise, "?"
 *   delivered     blue                    a file on the desk (was teal in WP8)
 *   error         red                     "×", sweat
 *   unconfirmed   grey                    sits still, grey "?"
 *   calm          light purple            drinks, strolls, naps
 */
import type { AttentionLevel } from './attention';

export type LegendKey = Exclude<AttentionLevel, 'offline'>;

export const LEGEND_COLOR: Readonly<Record<LegendKey, string>> = {
  working: '#86bf94',
  waiting: '#ffc531',
  maybeWaiting: '#f4e2a8',
  delivered: '#6ea8ff',
  error: '#e5484d',
  unconfirmed: '#9c99ae',
  calm: '#b9a7e6'
};

/** dark text that reads on each legend colour used as a fill */
export const LEGEND_INK: Readonly<Record<LegendKey, string>> = {
  working: '#13281a',
  waiting: '#2b1d00',
  maybeWaiting: '#3d2f08',
  delivered: '#0d1f3d',
  error: '#ffffff',
  unconfirmed: '#1f1d26',
  calm: '#241a3a'
};

/** CSS custom property that carries a legend colour */
export function legendVar(key: LegendKey): string {
  return `--lg-${key}`;
}
