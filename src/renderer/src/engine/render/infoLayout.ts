/**
 * (WP11) Laying out the info screen's count line ("等你 N · 出错 N · 可能 N · 工作中 N")
 * so that it always fits the screen: the font shrinks down to a legible minimum, then the
 * segments wrap onto a second line, and only then the least important ones are left out.
 * A segment is never cut, so a count is never half shown. Pure: the caller measures text.
 */

import { LEGEND_COLOR } from '../../../../shared/legend';
import type { InfoView } from './frame';
import type { SpaceStrings } from './spaceText';

export interface InfoSeg {
  text: string;
  color: string;
  /** left out first when it cannot fit: higher goes first; 0 = never left out */
  drop: number;
}

export interface InfoItem {
  text: string;
  color: string;
  /** x from the line's left edge */
  dx: number;
  w: number;
}

export interface InfoLine {
  width: number;
  /** y of the line's middle from the top of the box */
  cy: number;
  /** segments, with the separators between them as items of their own */
  items: InfoItem[];
}

export interface InfoLayout {
  px: number;
  lines: InfoLine[];
  /** segments left out (0 normally) */
  dropped: number;
}

export type Measure = (text: string, px: number) => number;

/** one line is kept while its type is at least this share of the wrapped lines' type */
export const ONE_LINE_SHARE = 0.8;

/** the line pitch as a share of the font size */
export const INFO_LINE = 1.15;

/**
 * Greedy wrap of `segs` at `px` within `w`; null when a single segment is wider than `w` or it
 * takes more than `maxLines` lines.
 */
function wrap(segs: readonly InfoSeg[], px: number, w: number, maxLines: number, measure: Measure, sep: string, sepColor: string): Omit<InfoLine, 'cy'>[] | null {
  const sw = measure(sep, px);
  const lines: Omit<InfoLine, 'cy'>[] = [];
  let cur: InfoItem[] = [];
  let x = 0;
  for (const s of segs) {
    const tw = measure(s.text, px);
    if (tw > w) return null;
    if (cur.length > 0 && x + sw + tw <= w) {
      cur.push({ text: sep, color: sepColor, dx: x, w: sw });
      x += sw;
    } else if (cur.length > 0) {
      lines.push({ width: x, items: cur });
      if (lines.length >= maxLines) return null;
      cur = [];
      x = 0;
    }
    cur.push({ text: s.text, color: s.color, dx: x, w: tw });
    x += tw;
  }
  if (cur.length > 0) lines.push({ width: x, items: cur });
  return lines.length <= maxLines ? lines : null;
}

/**
 * Fit the segments into a w × h box, font sizes in whole pixels from `pxMax` down to `pxMin`
 * (fonts are cached by whole pixels): one line at the largest size that fits, unless wrapping
 * onto the lines the box holds allows clearly larger type; if neither fits even at `pxMin`,
 * leave out the segment with the highest `drop` and retry.
 */
export function layoutInfoCounts(segs: readonly InfoSeg[], box: { w: number; h: number }, pxMax: number, pxMin: number, measure: Measure, sep = ' · ', sepColor = '#6f6d84'): InfoLayout {
  const hi = Math.max(Math.round(pxMin), Math.round(pxMax));
  const lo = Math.round(pxMin);
  let kept = segs.slice();
  let dropped = 0;
  for (;;) {
    let one: { px: number; lines: Omit<InfoLine, 'cy'>[] } | null = null;
    for (let px = hi; px >= lo && !one; px--) {
      const l = wrap(kept, px, box.w, 1, measure, sep, sepColor);
      if (l) one = { px, lines: l };
    }
    let more: { px: number; lines: Omit<InfoLine, 'cy'>[] } | null = null;
    for (let px = hi; px >= lo && !more && !(one && one.px === hi); px--) {
      const maxLines = Math.max(1, Math.floor(box.h / (px * INFO_LINE)));
      if (maxLines < 2) continue;
      const l = wrap(kept, px, box.w, maxLines, measure, sep, sepColor);
      if (l) more = { px, lines: l };
    }
    // one line reads best, unless it needs much smaller type than two lines would
    const best = one && (!more || one.px >= ONE_LINE_SHARE * more.px) ? one : more;
    const droppable = kept.filter((s) => s.drop > 0);
    if (best || droppable.length === 0) {
      const px = best ? best.px : lo;
      const lines = best ? best.lines : (wrap(kept, lo, Infinity, 1, measure, sep, sepColor) ?? []);
      const pitch = px * INFO_LINE;
      const top = (box.h - pitch * lines.length) / 2;
      return { px, lines: lines.map((l, i) => ({ ...l, cy: top + pitch * (i + 0.5) })), dropped };
    }
    const worst = droppable.reduce((a, b) => (b.drop > a.drop ? b : a));
    kept = kept.filter((s) => s !== worst);
    dropped++;
  }
}

const GREY = '#c9c6d8';

/**
 * The count segments in reading order: 等你 (amber when > 0, never left out), 出错 (red, only
 * when > 0), 可能 (only when > 0), 工作中 (left out first). Only counts of right now: (v0.3.0)
 * the screen keeps no running total (no "delivered today").
 */
export function infoSegments(info: InfoView, S: SpaceStrings): InfoSeg[] {
  const segs: InfoSeg[] = [{ text: `${S.waiting} ${info.waiting}`, color: info.waiting > 0 ? LEGEND_COLOR.waiting : GREY, drop: 0 }];
  if (info.error > 0) segs.push({ text: `${S.error} ${info.error}`, color: LEGEND_COLOR.error, drop: 1 });
  if (info.maybe > 0) segs.push({ text: `${S.maybe} ${info.maybe}`, color: LEGEND_COLOR.maybeWaiting, drop: 2 });
  segs.push({ text: `${S.working} ${info.working}`, color: GREY, drop: 3 });
  return segs;
}
