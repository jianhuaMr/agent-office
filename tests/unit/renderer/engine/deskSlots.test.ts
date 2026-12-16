import { describe, expect, it } from 'vitest';
import {
  anchoredRect,
  BIG_DELIVERY_SIZE,
  bigDeliveryParts,
  DELIVERY_SLOT,
  deskSlots,
  ITEM_SIZE,
  SLOT_MAX
} from '../../../../src/renderer/src/engine/render/deskItems';
import { deskItemsOf, traitsOf, type DeskItem } from '../../../../src/shared/staff';
import type { DeliveryKind } from '../../../../src/shared/delivery';

type Rect = [number, number, number, number];
const hit = (a: Rect, b: Rect): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

const KINDS = ['signature', 'tenure3', 'tenure10', 'tenure30', 'pile'] as const;

/** one pod as furniture.ts builds it: desks 0, 1 face the viewer (top row), 2, 3 show their backs */
function podDesks(X0: number, Y0: number): { i: number; x: number; y: number; top: boolean; outerLeft: boolean }[] {
  return [0, 1, 2, 3].map((i) => {
    const top = i < 2;
    return { i, x: X0 + (i % 2) * 32, y: top ? Y0 - 8 : Y0 + 8, top, outerLeft: i % 2 === 0 };
  });
}

/** every thing on one desk at its biggest: the owner's five things, the light bar, the deliverable ×9+ */
function deskRects(x: number, y: number, top: boolean, outerLeft: boolean): [string, Rect][] {
  const sl = deskSlots(x, y, top, outerLeft);
  const out: [string, Rect][] = KINDS.map((k) => [k, anchoredRect(sl[k], SLOT_MAX[k][0], SLOT_MAX[k][1])]);
  out.push(['lamp', anchoredRect(sl.lamp, 12, top ? 1 : 2)]);
  out.push(['delivery', [sl.delivery[0] - DELIVERY_SLOT.w / 2, sl.delivery[1] - DELIVERY_SLOT.h, sl.delivery[0] + DELIVERY_SLOT.w / 2, sl.delivery[1]]]);
  return out;
}

/** the monitor and keyboard (drawn by furniture.ts) */
function fixtures(x: number, y: number, top: boolean): Rect[] {
  return top
    ? [[x + 9, y + 6, x + 23, y + 18], [x + 11, y + 1, x + 22, y + 4]]
    : [[x + 9, y - 6, x + 23, y + 6], [x + 11, y + 11, x + 22, y + 14]];
}

describe('desk slots', () => {
  for (const top of [true, false]) {
    for (const outerLeft of [true, false]) {
      it(`${top ? 'front-facing (top row)' : 'back-facing (bottom row)'} desk, outer corner ${outerLeft ? 'left' : 'right'}: no two things overlap`, () => {
        const x = 64;
        const y = top ? 56 : 72;
        const rs = deskRects(x, y, top, outerLeft);
        for (let a = 0; a < rs.length; a++) {
          for (let b = a + 1; b < rs.length; b++) expect(hit(rs[a]![1], rs[b]![1]), `${rs[a]![0]} × ${rs[b]![0]}`).toBe(false);
        }
        for (const [k, r] of rs) {
          if (k === 'delivery' || k === 'lamp') continue;
          // on this desk, between its edges, standing on its surface, off the monitor and keyboard
          expect(r[0], k).toBeGreaterThanOrEqual(x + 1);
          expect(r[2], k).toBeLessThanOrEqual(x + 31);
          expect(r[3], k).toBeGreaterThanOrEqual(y + 2);
          expect(r[3], k).toBeLessThanOrEqual(y + 16);
          for (const fx of fixtures(x, y, top)) expect(hit(r, fx), `${k} × monitor/keyboard`).toBe(false);
        }
        // the deliverable owns the front-centre
        const d = rs.find(([k]) => k === 'delivery')![1];
        expect((d[0] + d[2]) / 2).toBe(x + 16);
      });
    }
  }

  it('the four desks of a pod never overlap one another either', () => {
    const all: [string, Rect][] = [];
    for (const d of podDesks(64, 64)) for (const [k, r] of deskRects(d.x, d.y, d.top, d.outerLeft)) all.push([`desk ${d.i} ${k}`, r]);
    for (let a = 0; a < all.length; a++) {
      for (let b = a + 1; b < all.length; b++) expect(hit(all[a]![1], all[b]![1]), `${all[a]![0]} × ${all[b]![0]}`).toBe(false);
    }
  });

  it('the deliverable, its "×N" badge and glint stay inside the deliverable slot', () => {
    const a: [number, number] = [80, 70];
    const slot: Rect = [a[0] - DELIVERY_SLOT.w / 2, a[1] - DELIVERY_SLOT.h, a[0] + DELIVERY_SLOT.w / 2, a[1]];
    const inside = (r: Rect): boolean => r[0] >= slot[0] && r[1] >= slot[1] && r[2] <= slot[2] && r[3] <= slot[3];
    for (const kind of Object.keys(BIG_DELIVERY_SIZE) as DeliveryKind[]) {
      for (const n of [1, 2, 9, 10, 40]) {
        const p = bigDeliveryParts(kind, n, a);
        expect(inside(p.sprite), `${kind} sprite`).toBe(true);
        expect(inside(p.glint), `${kind} glint`).toBe(true);
        if (n > 1) expect(inside(p.badge!), `${kind} ×${n} badge`).toBe(true);
        else expect(p.badge).toBeNull();
      }
    }
  });

  it('every personal item fits the slot of its kind', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed < 400; seed++) {
      const items: DeskItem[] = deskItemsOf({ kind: 'staff', seed, traits: traitsOf(seed), workDays: 40, tasksDone: [60, 20, 5][seed % 3]! });
      for (const it of items) {
        const id = it.kind === 'pile' ? `pile${it.size}` : it.id;
        seen.add(id);
        const size = ITEM_SIZE[id];
        expect(size, id).toBeDefined();
        const max = SLOT_MAX[it.kind];
        expect(size![0], `${id} width`).toBeLessThanOrEqual(max[0]);
        expect(size![1], `${id} height`).toBeLessThanOrEqual(max[1]);
      }
    }
    // the draw covered every kind of thing a desk can hold
    expect(seen.size).toBe(Object.keys(ITEM_SIZE).length);
  });
});
