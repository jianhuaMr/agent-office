/**
 * (v0.3.0) The wall screen's second line (render/wallLine.ts): away summary > working with me >
 * just finished > nothing. Never a running total, never "nothing delivered yet".
 */
import { describe, expect, it } from 'vitest';
import { awayDigestIds, collabView, type CollabKind, type CollabMoment, type CollabState } from '@shared/collab';
import { LEGEND_COLOR } from '@shared/legend';
import { spaceStrings } from '../../../../src/renderer/src/engine/render/spaceText';
import { WALL_TIMING, wallLine, wallLineChangesAt, WITH_ME_COLOR, type WallDelivery } from '../../../../src/renderer/src/engine/render/wallLine';
import { buildWidgetPreset } from '../../../../src/renderer/src/mock/widgetPresets';
import { awayDigest } from '../../../../src/renderer/src/ui/widget/model';

const NOW = 1_800_000_000_000;
const M = 60_000;
const ZH = spaceStrings('zh-CN');
const EN = spaceStrings('en');
const NAMES: Record<string, string> = { a1: '花花', a2: '豆豆', a3: '小周' };
const nameOf = (id: string): string | null => NAMES[id] ?? null;

let n = 1;
function moment(kind: CollabKind, agentId: string | null, startAt: number, extra: Partial<CollabMoment> = {}): CollabMoment {
  return { id: `collab-${n++}`, kind, agentId, startAt, certainty: 'certain', evidence: [{ signal: 'exchange', at: startAt }], live: true, ...extra };
}

function view(moments: CollabMoment[], now = NOW) {
  const s: CollabState = { seq: 1, me: { presence: 'present' }, moments };
  return collabView(s, now);
}

const away = (finished: number, waiting: number, returnedAt = NOW): CollabMoment =>
  moment('awaySummary', null, returnedAt - 30 * M, {
    endAt: returnedAt,
    away: {
      since: returnedAt - 30 * M,
      finished: Array.from({ length: finished }, (_, i) => `f${i}`),
      waiting: Array.from({ length: waiting }, (_, i) => `w${i}`),
      maybe: ['m0'],
      errors: [],
      working: ['k0', 'k1']
    }
  });

const delivered: WallDelivery = { name: '花花', file: '12月对账表.xlsx', at: NOW - 5 * M };

describe('wall screen line', () => {
  it('says nothing when nothing applies (never "nothing delivered yet", never a count)', () => {
    expect(wallLine(view([]), nameOf, null, NOW, ZH)).toBeNull();
    expect(wallLine(view([]), nameOf, null, NOW, EN)).toBeNull();
  });

  it('a delivery with files in the last hour: "刚完成：name · file"', () => {
    expect(wallLine(view([]), nameOf, delivered, NOW, ZH)).toEqual({ kind: 'delivered', color: LEGEND_COLOR.delivered, text: '刚完成：花花 · 12月对账表.xlsx' });
    expect(wallLine(view([]), nameOf, delivered, NOW, EN)?.text).toBe('Just done: 花花 · 12月对账表.xlsx');
    // an hour later it is no longer "just"
    const old = { ...delivered, at: NOW - WALL_TIMING.deliveredMs - 1 };
    expect(wallLine(view([]), nameOf, old, NOW, ZH)).toBeNull();
    expect(wallLine(view([]), nameOf, { ...delivered, at: NOW - WALL_TIMING.deliveredMs }, NOW, ZH)?.kind).toBe('delivered');
  });

  it('working with a colleague: "我 ↔ name", several: the most recent and "+N"', () => {
    const one = view([moment('workingWith', 'a1', NOW - 3 * M)]);
    expect(wallLine(one, nameOf, delivered, NOW, ZH)).toEqual({ kind: 'withMe', color: WITH_ME_COLOR, text: '我 ↔ 花花' });
    expect(wallLine(one, nameOf, null, NOW, EN)?.text).toBe('Me ↔ 花花');
    const a1 = moment('workingWith', 'a1', NOW - 8 * M);
    a1.evidence.push({ signal: 'exchange', at: NOW - 6 * M });
    const a2 = moment('workingWith', 'a2', NOW - 7 * M);
    a2.evidence.push({ signal: 'exchange', at: NOW - 1 * M });
    const a3 = moment('workingWith', 'a3', NOW - 5 * M);
    expect(wallLine(view([a1, a2, a3]), nameOf, null, NOW, ZH)?.text).toBe('我 ↔ 豆豆 +2');
    // an ended one is no longer "with me"; one the office does not show is left out
    const ended = moment('workingWith', 'a2', NOW - 20 * M, { endAt: NOW - 2 * M });
    expect(wallLine(view([ended, moment('workingWith', 'a1', NOW - M)]), nameOf, null, NOW, ZH)?.text).toBe('我 ↔ 花花');
    expect(wallLine(view([moment('workingWith', 'gone', NOW - M)]), nameOf, delivered, NOW, ZH)?.kind).toBe('delivered');
  });

  it('back from an absence: "你不在时：完成 N · 等你 M" for about 20 s, ahead of everything else', () => {
    const ms = [away(2, 1), moment('workingWith', 'a1', NOW - M)];
    expect(wallLine(view(ms), nameOf, delivered, NOW + 1_000, ZH)).toMatchObject({ kind: 'away', text: '你不在时：完成 2 · 等你 1' });
    expect(wallLine(view(ms), nameOf, delivered, NOW + 1_000, EN)?.text).toBe('While you were away: 2 done · 1 waiting');
    expect(wallLine(view(ms, NOW + WALL_TIMING.awayMs), nameOf, delivered, NOW + WALL_TIMING.awayMs, ZH)?.kind).toBe('away');
    // then the line goes back to what is true now
    const later = NOW + WALL_TIMING.awayMs + 1;
    expect(wallLine(view(ms, later), nameOf, delivered, later, ZH)?.text).toBe('我 ↔ 花花');
    // a summary rebuilt from history is never shown
    const replayed = { ...away(2, 1), live: false };
    expect(wallLine(view([replayed]), nameOf, null, NOW + 1_000, ZH)).toBeNull();
  });

  it('the away numbers are the widget digest\'s: one function makes both', () => {
    const agents = buildWidgetPreset('w20', NOW);
    const since = NOW - 32 * M;
    const ids = awayDigestIds(agents, since)!;
    const summary = moment('awaySummary', null, since, { endAt: NOW, away: ids });
    const line = wallLine(view([summary]), nameOf, null, NOW + 1_000, ZH)!;
    const widget = awayDigest(agents, since, 32 * M, NOW)!;
    expect(line.text).toBe(`你不在时：完成 ${widget.delivered.length} · 等你 ${widget.waiting.length}`);
    expect(widget.delivered.map((e) => e.agent.id)).toEqual(ids.finished);
    expect(widget.waiting.map((e) => e.agent.id)).toEqual(ids.waiting);
    expect(widget.maybe.map((e) => e.agent.id)).toEqual(ids.maybe);
  });

  it('is never amber: working together and the away summary are no call for attention', () => {
    const lines = [
      wallLine(view([away(1, 3)]), nameOf, null, NOW + 1_000, ZH),
      wallLine(view([moment('workingWith', 'a1', NOW)]), nameOf, null, NOW, ZH),
      wallLine(view([]), nameOf, delivered, NOW, ZH)
    ];
    for (const l of lines) {
      expect(l).not.toBeNull();
      expect([LEGEND_COLOR.waiting, LEGEND_COLOR.maybeWaiting]).not.toContain(l!.color);
      expect(l!.text).not.toMatch(/今日|今天|today/i);
    }
  });

  it('knows when it changes by itself (the summary and the delivery run out)', () => {
    expect(wallLineChangesAt(view([]), null, NOW)).toBe(Infinity);
    expect(wallLineChangesAt(view([]), delivered, NOW)).toBe(delivered.at + WALL_TIMING.deliveredMs + 1);
    expect(wallLineChangesAt(view([away(1, 1)]), delivered, NOW + 1_000)).toBe(NOW + WALL_TIMING.awayMs + 1);
    expect(wallLineChangesAt(view([]), { ...delivered, at: NOW - 2 * WALL_TIMING.deliveredMs }, NOW)).toBe(Infinity);
  });
});
