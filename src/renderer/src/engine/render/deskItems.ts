/**
 * (WP10/WP11/WP12) What lies on a desk (docs/OFFICE.md §1.5, §2.3): a person's own things
 * (`deskItemsOf`: signature item, tenure items, the pile of finished work) and the deliverable
 * waiting for the user. Small baked pixel sprites + the fixed places they take on a desk.
 *
 * Rules:
 *  - personal things are quiet (soft outline, muted colours); a deliverable is crisper (ink
 *    outline, its legend colour) and has a faint, still blue glint (not seen yet);
 *  - the sticky note is off-white with a blue pin — never yellow: amber only means "waiting";
 *  - every item has its own place on the desk, so nothing overlaps (`deskSlots`).
 */
import type { DeliveryKind } from '../../../../shared/delivery';
import type { DeskItem } from '../../../../shared/staff';
import { mixHex, PAL } from '../core/palette';
import { bake, type Painter } from './paint';

/** soft outline for personal things (lower contrast than people) */
const Q = '#5b4a5c';
/** crisp outline for deliverables */
const O = PAL.ink;

/** desk-object colours (WP10 §2.3); the slides orange is a muted coral, apart from the waiting amber */
export const DELIVERY_COLORS: Readonly<Record<DeliveryKind, readonly [string, string, string]>> = {
  sheet: ['#5fae6e', '#3f8150', '#a6dcae'],
  doc: ['#5f8fd6', '#3d68a8', '#b9d2f6'],
  slides: ['#e08a5e', '#b0603d', '#f4c1a1'],
  image: ['#a98a6a', '#7c6249', '#d9c8b2'],
  code: ['#8a7fa8', '#635a80', '#c4bcd9'],
  note: ['#f3ecdd', '#d6ccb6', '#ffffff']
};

type Bake = (p: Painter) => void;

interface Sp {
  c: HTMLCanvasElement;
  w: number;
  h: number;
}

const cache = new Map<string, Sp>();

function sprite(key: string, w: number, h: number, fn: Bake): Sp {
  return sized(key, w, h, fn);
}

function sized(key: string, w: number, h: number, fn: Bake): Sp {
  let s = cache.get(key);
  if (!s) {
    s = { c: bake(w, h, fn), w, h };
    cache.set(key, s);
  }
  return s;
}

// ------------------------------------------------------------------ deliverables

/**
 * The deliverable on an office desk: the biggest thing on it (about twice a personal item), a
 * distinct silhouette per kind, crisp ink outline, anchored bottom-centre.
 */
export const BIG_DELIVERY_SIZE: Readonly<Record<DeliveryKind, readonly [number, number]>> = {
  sheet: [14, 12],
  code: [14, 12],
  doc: [12, 13],
  slides: [14, 11],
  image: [14, 11],
  note: [12, 13]
};

export function bigDeliverySprite(kind: DeliveryKind): Sp {
  const [w, h] = BIG_DELIVERY_SIZE[kind];
  const W = '#ffffff';
  switch (kind) {
    case 'sheet':
    case 'code':
      return sprite(`D:${kind}`, w, h, (p) => {
        const [c, d, l] = DELIVERY_COLORS[kind];
        // a folder: tab, a white sheet sticking out, the front flap with the kind's mark
        p.r(1, 0, 6, 3, O).r(2, 1, 4, 2, l);
        p.r(0, 2, 14, 10, O).r(1, 3, 12, 3, d);
        p.r(2, 2, 10, 4, O).r(3, 3, 8, 3, W).hl(4, 4, 6, '#d9dde6');
        p.r(0, 5, 14, 7, O).r(1, 6, 12, 5, c).hl(1, 6, 12, l).hl(1, 10, 12, d);
        if (kind === 'sheet') {
          // a little white grid
          p.r(4, 7, 6, 3, W).vl(6, 7, 3, c).vl(8, 7, 3, c).hl(4, 8, 6, mixHex(c, W, 0.35));
        } else {
          // "</>"
          p.px(4, 8, W).px(5, 7, W).px(5, 9, W);
          p.px(7, 7, l).px(7, 8, l).px(6, 9, l);
          p.px(9, 8, W).px(8, 7, W).px(8, 9, W);
        }
      });
    case 'doc':
      return sprite('D:doc', w, h, (p) => {
        const [c, d, l] = DELIVERY_COLORS.doc;
        // an upright document with a folded corner and lines of text
        p.r(1, 0, 8, 13, O).r(9, 2, 2, 11, O).px(9, 1, O);
        p.r(2, 1, 7, 11, c).r(9, 3, 1, 9, c);
        p.px(8, 1, l).px(8, 2, l).px(9, 2, O);
        p.hl(3, 4, 6, W).hl(3, 6, 5, W).hl(3, 8, 6, W).hl(3, 10, 4, l);
        p.hl(2, 11, 8, d);
      });
    case 'slides':
      return sprite('D:slides', w, h, (p) => {
        const [c, d, l] = DELIVERY_COLORS.slides;
        // a coral deck: a slide with a bar chart on the cover
        p.r(0, 0, 14, 11, O).r(1, 1, 12, 9, c).hl(1, 1, 12, l).hl(1, 9, 12, d);
        p.r(3, 3, 8, 5, W);
        p.vl(4, 6, 1, d).vl(6, 5, 2, d).vl(8, 4, 3, d).hl(4, 7, 6, mixHex(d, W, 0.4));
      });
    case 'image':
      return sprite('D:image', w, h, (p) => {
        const [c, d] = DELIVERY_COLORS.image;
        // a framed picture: sky, sun, hills
        p.r(0, 0, 14, 11, O).r(1, 1, 12, 9, c).hl(1, 9, 12, d);
        p.r(2, 2, 10, 7, '#bcdcf2');
        p.r(9, 3, 2, 2, '#fbf3dc');
        p.r(2, 6, 10, 3, '#86b97f').r(4, 5, 3, 1, '#86b97f').r(8, 5, 3, 1, '#9cc896').hl(2, 8, 10, '#6c9e66');
      });
    case 'note':
    default:
      return sprite('D:note', w, h, (p) => {
        const [c, d] = DELIVERY_COLORS.note;
        // an off-white note with a blue pin and a folded corner (never yellow)
        p.r(0, 2, 12, 11, O).r(1, 3, 10, 9, c);
        p.px(10, 11, d).px(9, 11, d).px(10, 10, d);
        p.hl(2, 6, 7, '#a89e8a').hl(2, 8, 6, '#a89e8a').hl(2, 10, 4, '#a89e8a');
        p.r(5, 0, 3, 3, O).r(6, 1, 1, 2, '#3e64a8').px(5, 0, '#7fb0f0').px(6, 0, '#5b8ad6');
      });
  }
}

/** the soft blue "tray of light" under an unviewed deliverable (still, never blinking) */
export function trayGlow(w: number): Sp {
  const W2 = w + 12;
  return sprite(`tray:${W2}`, W2, 8, (p) => {
    const g = p.g;
    const rx = W2 / 2;
    const ry = 4;
    g.fillStyle = '#9fc6ff';
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < W2; x++) {
        const q = Math.sqrt(((x + 0.5 - rx) / rx) ** 2 + ((y + 0.5 - ry) / ry) ** 2);
        if (q > 1) continue;
        g.globalAlpha = q < 0.55 ? 0.7 : q < 0.8 ? 0.48 : 0.24;
        g.fillRect(x, y, 1, 1);
      }
    }
    g.globalAlpha = 1;
  });
}

/** the small deliverable (9 × 8 px box, anchored bottom-centre): widget island, beside a sitter */
export function deliverySprite(kind: DeliveryKind): Sp {
  return sprite(`d:${kind}`, 9, 8, (p) => {
    const [c, d, l] = DELIVERY_COLORS[kind];
    switch (kind) {
      case 'sheet':
      case 'code': {
        // a folder: tab on top, sheet peeking out, front flap
        p.r(1, 1, 4, 2, O).r(2, 1, 2, 1, l);
        p.r(0, 2, 9, 6, O).r(1, 3, 7, 4, c).hl(1, 3, 7, l);
        p.r(2, 2, 6, 1, PAL.white);
        p.hl(1, 6, 7, d);
        if (kind === 'sheet') p.px(3, 4, PAL.white).px(5, 4, PAL.white).px(3, 5, mixHex(c, PAL.white, 0.5)).px(5, 5, mixHex(c, PAL.white, 0.5));
        else p.px(3, 4, l).px(4, 5, l).px(5, 4, l);
        return;
      }
      case 'doc': {
        // a blue document: folded corner, text lines
        p.r(1, 0, 7, 8, O).r(2, 1, 5, 6, c).px(6, 1, O).px(7, 1, O);
        p.px(5, 1, l).hl(3, 3, 3, l).hl(3, 5, 2, l);
        p.hl(2, 6, 5, d);
        return;
      }
      case 'slides': {
        // a coral binder with a slide on the cover
        p.r(0, 1, 9, 7, O).r(1, 2, 7, 5, c).hl(1, 2, 7, l).hl(1, 6, 7, d);
        p.r(3, 3, 4, 2, PAL.white).px(4, 4, d).px(5, 3, d);
        p.vl(1, 2, 5, d);
        return;
      }
      case 'image': {
        // a little picture frame: sky, hill, sun
        p.r(0, 0, 9, 8, O).r(1, 1, 7, 6, c);
        p.r(2, 2, 5, 4, '#bcdcf2').r(2, 4, 5, 2, '#86b97f').px(5, 2, '#f4f0e2');
        p.hl(1, 7, 7, O);
        return;
      }
      case 'note':
      default: {
        // an off-white sticky note with a blue pin and a folded corner (never yellow)
        p.r(1, 1, 8, 7, Q).r(2, 2, 6, 5, c).px(7, 6, d).px(8, 7, 'rgba(0,0,0,0)');
        p.hl(3, 4, 4, '#b5ab98').hl(3, 5, 3, '#b5ab98');
        p.r(4, 0, 2, 2, '#3e64a8').px(4, 0, '#7fb0f0');
        return;
      }
    }
  });
}

/** "×N" corner badge (N ≤ 9, "9+" beyond): an ink pill with white 4 × 6 digits, legible at 1× */
/** the "×N" badge's size [w, h] for a count */
export function badgeSize(n: number): [number, number] {
  return [n > 9 ? 14 : 10, 8];
}

export function countBadge(n: number): Sp {
  const k = n > 9 ? 10 : n;
  const w = badgeSize(k)[0];
  return sprite(`n:${k}`, w, 8, (p) => {
    const W = '#ffffff';
    p.r(1, 0, w - 2, 8, O).r(0, 1, w, 6, O);
    // a small "×" (3 × 3), then the digit
    const x = '#c9d6ec';
    p.px(1, 3, x).px(3, 3, x).px(2, 4, x).px(1, 5, x).px(3, 5, x);
    const g = DIGITS[Math.min(9, Math.max(0, k))]!;
    for (let i = 0; i < 24; i++) if (g[i] === '1') p.px(5 + (i % 4), 1 + Math.floor(i / 4), W);
    if (k > 9) p.px(11, 3, W).px(10, 4, W).px(11, 4, W).px(12, 4, W).px(11, 5, W);
  });
}

/** 4 × 6 digits, row by row */
const DIGITS = [
  '011010011001100110010110',
  '010011000100010001001110',
  '011010010010010010001111',
  '111000010110000100011110',
  '100110011111000100010001',
  '111110001110000100011110',
  '011010001110100110010110',
  '111100010010010001000100',
  '011010010110100110010110',
  '011010011001011100010110'
];

/** the faint, still blue glint of an unseen deliverable (3 × 3) */
export function glintSprite(): Sp {
  return sprite('glint', 3, 3, (p) => {
    p.px(1, 0, 'rgba(160,200,255,0.75)').px(0, 1, 'rgba(160,200,255,0.75)').px(2, 1, 'rgba(160,200,255,0.75)').px(1, 2, 'rgba(160,200,255,0.75)');
    p.px(1, 1, 'rgba(235,245,255,0.9)');
  });
}

// ------------------------------------------------------------------ personal things

/** personal item sprite sizes [w, h] (the slot boxes below are built from these) */
export const ITEM_SIZE: Readonly<Record<string, readonly [number, number]>> = {
  mug: [5, 5],
  plant: [5, 6],
  succulent: [5, 6],
  photo: [5, 6],
  figurine: [4, 6],
  headphones: [6, 4],
  notebook: [6, 3],
  snack: [5, 5],
  stickyWall: [6, 5],
  deskToy: [6, 5],
  postcard: [6, 5],
  bigPlant: [7, 8],
  trophy: [5, 7],
  bonsai: [7, 7],
  pile1: [8, 3],
  pile2: [8, 5],
  pile3: [8, 9]
};

/** a personal desk item (anchored bottom-centre); `null` for ids without art */
export function itemSprite(item: DeskItem): Sp | null {
  const id = item.kind === 'pile' ? `pile${item.size}` : item.id;
  const size = ITEM_SIZE[id];
  if (!size) return null;
  switch (id) {
    case 'mug':
      return sized(id, size[0], size[1], (p) => p.r(0, 0, 4, 5, Q).r(1, 1, 2, 3, '#d8d2c8').hl(1, 1, 2, '#7a5a48').px(4, 1, Q).px(4, 2, Q));
    case 'plant':
    case 'succulent':
      return sized(id, size[0], size[1], (p) => {
        p.r(1, 0, 3, 3, '#5d8a5a').px(0, 1, '#5d8a5a').px(4, 1, '#5d8a5a').px(2, 0, '#8fb886');
        p.r(1, 3, 3, 3, Q).r(1, 3, 3, 2, id === 'plant' ? '#b07e66' : '#a8a2b4');
      });
    case 'photo':
      return sized(id, size[0], size[1], (p) => p.r(0, 0, 5, 6, Q).r(1, 1, 3, 3, '#c8d8e4').px(2, 2, '#c29a86').hl(1, 4, 3, '#b8a58e'));
    case 'figurine':
      return sized(id, size[0], size[1], (p) => {
        p.r(1, 0, 2, 2, '#e2c6b0').hl(1, 0, 2, '#6b5a78');
        p.r(0, 2, 4, 3, '#8c88b8').px(0, 2, Q).px(3, 2, Q);
        p.hl(0, 5, 4, Q);
      });
    case 'headphones':
      return sized(id, size[0], size[1], (p) => p.hl(1, 0, 4, Q).px(0, 1, Q).px(5, 1, Q).r(0, 2, 2, 2, '#6f6a80').r(4, 2, 2, 2, '#6f6a80'));
    case 'notebook':
      return sized(id, size[0], size[1], (p) => p.r(0, 0, 6, 3, Q).r(1, 0, 5, 2, '#7d8fb0').vl(1, 0, 2, '#d8d2c8'));
    case 'snack':
      return sized(id, size[0], size[1], (p) => p.r(0, 0, 5, 5, Q).r(1, 1, 3, 3, '#c98f84').hl(1, 1, 3, '#e8d2c8').px(2, 3, '#f4ead8'));
    case 'stickyWall':
      // a little cluster of sticky notes (pastel pink / blue / mint — never yellow)
      return sized(id, size[0], size[1], (p) => p.r(0, 0, 3, 3, '#e8b8c4').r(3, 1, 3, 3, '#b8cfe8').r(1, 2, 3, 3, '#bfe0cc'));
    case 'deskToy':
      // a tiny Newton's cradle
      return sized(id, size[0], size[1], (p) => p.hl(0, 0, 6, Q).vl(0, 0, 5, Q).vl(5, 0, 5, Q).px(1, 3, '#a8a6b8').px(2, 3, '#a8a6b8').px(3, 3, '#a8a6b8').px(4, 2, '#a8a6b8').hl(0, 4, 6, Q));
    case 'postcard':
      return sized(id, size[0], size[1], (p) => p.r(0, 0, 6, 5, Q).r(1, 1, 4, 3, '#e6dccb').px(4, 1, '#c98f84').hl(1, 3, 2, '#9fb8d0'));
    case 'bigPlant':
      return sized(id, size[0], size[1], (p) => {
        p.r(1, 0, 5, 4, '#4f7d55').px(0, 2, '#4f7d55').px(6, 2, '#4f7d55').px(2, 1, '#83b07c').px(4, 0, '#83b07c');
        p.vl(3, 4, 1, '#3c5e42');
        p.r(1, 5, 5, 3, Q).r(2, 5, 3, 2, '#a7836c');
      });
    case 'trophy':
      // a pewter cup: a keepsake, not a gold flash (amber is for "waiting")
      return sized(id, size[0], size[1], (p) => p.r(0, 0, 5, 3, '#9a98aa').px(0, 0, Q).px(4, 0, Q).hl(1, 0, 3, '#d4d2de').vl(2, 3, 2, '#7d7a90').hl(1, 5, 3, '#7d7a90').hl(0, 6, 5, Q));
    case 'bonsai':
      return sized(id, size[0], size[1], (p) => {
        p.r(0, 0, 4, 2, '#5b7f5a').r(3, 1, 4, 2, '#5b7f5a').px(1, 0, '#86ad7e');
        p.vl(3, 3, 2, '#6b5444');
        p.r(1, 5, 5, 2, Q).hl(2, 5, 3, '#8a7f9c');
      });
    case 'pile1':
      return sized(id, size[0], size[1], (p) => p.hl(1, 0, 6, '#f6f2ea').hl(0, 1, 7, '#e3dccd').hl(0, 2, 8, '#b9b0a0'));
    case 'pile2':
      return sized(id, size[0], size[1], (p) => {
        for (let y = 0; y < 5; y++) p.hl(y % 2, y, 7, y === 4 ? '#b9b0a0' : y % 2 ? '#e3dccd' : '#f6f2ea');
      });
    case 'pile3':
      // a tall pile on its archive box
      return sized(id, size[0], size[1], (p) => {
        for (let y = 0; y < 4; y++) p.hl(y % 2, y, 7, y % 2 ? '#e3dccd' : '#f6f2ea');
        p.r(0, 4, 8, 5, Q).r(1, 4, 6, 4, '#b49a7c').hl(1, 4, 6, '#c9b293').r(3, 5, 2, 1, '#ece2d2');
      });
    default:
      return null;
  }
}

/** desk lamp (6 × 7): a cone shade over an arm and a base — off (grey) / on (warm) */
export function lampSprite(on: boolean): Sp {
  return sprite(on ? 'lamp1' : 'lamp0', 6, 7, (p) => {
    p.r(2, 0, 2, 1, Q).r(1, 1, 4, 1, Q).r(0, 2, 6, 1, on ? '#fff3d6' : '#8c8698');
    p.r(2, 1, 2, 1, on ? '#f3e6c4' : '#a7a2b2');
    p.px(3, 3, Q).px(2, 4, Q).px(2, 5, Q);
    p.r(1, 6, 4, 1, Q);
  });
}

/**
 * A monitor light bar for the pod desks (their side columns are full): `top` desks show only its
 * thin back along the monitor's top edge (12 × 1); the others the bar with its lit underside
 * (12 × 2) — off (grey) / on (warm).
 */
export function screenBarSprite(on: boolean, top: boolean): Sp {
  return sprite(`bar${top ? 't' : 'b'}${on ? 1 : 0}`, 12, top ? 1 : 2, (p) => {
    p.hl(0, 0, 12, Q);
    if (!top) p.hl(1, 1, 10, on ? '#fff3d6' : '#8c8698');
  });
}

// ------------------------------------------------------------------ places on a desk

/**
 * Where things go on one desk (world px, bottom-centre anchors). `top`: the sitter is behind the
 * desk (facing the viewer, monitor back at the near edge); else the sitter has their back to the
 * viewer (monitor front at the far edge). `outerLeft`: the desk's outer corner is on the left.
 */
export interface DeskSlots {
  /** the monitor light bar (bottom-centre) and where its light falls */
  lamp: [number, number];
  lampLight: [number, number];
  /** front-centre: the deliverable owns it */
  delivery: [number, number];
  signature: [number, number];
  tenure3: [number, number];
  tenure10: [number, number];
  tenure30: [number, number];
  pile: [number, number];
}

/** the biggest sprite each slot takes [w, h] (personal items from ITEM_SIZE; see the slot test) */
export const SLOT_MAX = {
  signature: [6, 6],
  tenure3: [6, 6],
  tenure10: [7, 8],
  tenure30: [7, 7],
  pile: [8, 9]
} as const;

/** the office deliverable with its badge and glint: one box of 14 × 17 above its anchor */
export const DELIVERY_SLOT = { w: 14, h: 17 } as const;

/**
 * Every item has a place of its own (docs/OFFICE.md §1.5): the deliverable takes the
 * front-centre column over the keyboard (the monitor's 14 px); the owner's things stand in two
 * 8 px columns beside it, each column a stack from the far edge to the near edge. The first
 * thing of a top desk's column may stand up past the far edge (behind it is floor); a bottom
 * desk's stacks fit between the top desk's and its own near edge, so even the two desks of a
 * pod never overlap (tests/unit/renderer/engine/deskSlots.test.ts).
 */
export function deskSlots(x: number, y: number, top: boolean, outerLeft: boolean): DeskSlots {
  const ox = outerLeft ? x + 5 : x + 27;
  const ix = outerLeft ? x + 27 : x + 5;
  if (top) {
    // surface y+1..y+15; the sitter is above; the monitor's back faces the viewer from y + 6
    return {
      lamp: [x + 16, y + 7],
      lampLight: [x + 16, y + 2],
      delivery: [x + 16, y + 6],
      // outer: the pile at the far corner (it may rise behind the desk), then tenure 30
      pile: [ox, y + 2],
      tenure30: [ox, y + 9],
      // inner: tenure 10 at the far corner, the signature, tenure 3
      tenure10: [ix, y + 2],
      signature: [ix, y + 8],
      tenure3: [ix, y + 14]
    };
  }
  // surface y+1..y+15 behind the sitter's back; the monitor stands at the far edge; the
  // deliverable overhangs the near edge, towards the viewer
  return {
    lamp: [x + 16, y - 6],
    lampLight: [x + 16, y + 5],
    delivery: [x + 16, y + 19],
    pile: [ox, y + 4],
    signature: [ox, y + 10],
    tenure3: [ox, y + 16],
    tenure10: [ix, y + 9],
    tenure30: [ix, y + 16]
  };
}

export function slotOf(item: DeskItem, s: DeskSlots): [number, number] {
  switch (item.kind) {
    case 'signature':
      return s.signature;
    case 'tenure3':
      return s.tenure3;
    case 'tenure10':
      return s.tenure10;
    case 'tenure30':
      return s.tenure30;
    default:
      return s.pile;
  }
}

/** [x0, y0, x1, y1) of a w × h sprite drawn at a bottom-centre anchor (as drawAt rounds it) */
export function anchoredRect(anchor: readonly [number, number], w: number, h: number): [number, number, number, number] {
  const x = Math.round(anchor[0] - w / 2);
  return [x, anchor[1] - h, x + w, anchor[1]];
}

/** draw a sprite anchored at its bottom-centre */
export function drawAt(g: CanvasRenderingContext2D, sp: Sp, anchor: readonly [number, number]): void {
  g.drawImage(sp.c, Math.round(anchor[0] - sp.w / 2), anchor[1] - sp.h);
}

/**
 * A deliverable's click box around its bottom-centre anchor (world px): the sprite itself and no
 * more, since a top-row deliverable lies just in front of its sitter (clicks on them select them).
 */
export const DELIVERY_BOX = { halfW: 7, up: 13, down: 1 } as const;

export interface DeliveryLook {
  /** the office desk size (front-centre, with its tray of light); else the small widget one */
  big?: boolean;
  /** the "×N" badge on the left (towards the desk's own middle) */
  badgeLeft?: boolean;
}

/** the tray of light alone (a desk whose owner sits in front of their deliverable) */
export function drawTray(g: CanvasRenderingContext2D, anchor: readonly [number, number]): void {
  const t = trayGlow(14);
  g.drawImage(t.c, Math.round(anchor[0] - t.w / 2), anchor[1] - 4);
}

type Rect = [number, number, number, number];

/** where the big deliverable's sprite, "×N" badge (count > 1) and glint go: [x0, y0, x1, y1) */
export function bigDeliveryParts(kind: DeliveryKind, count: number, anchor: readonly [number, number]): { sprite: Rect; badge: Rect | null; glint: Rect } {
  const [w, h] = BIG_DELIVERY_SIZE[kind];
  const x = Math.round(anchor[0] - w / 2);
  const y = anchor[1] - h;
  let badge: Rect | null = null;
  if (count > 1) {
    // right-aligned to the column, over the sprite's top edge
    const [bw, bh] = badgeSize(count);
    const bx = Math.round(anchor[0] + DELIVERY_SLOT.w / 2 - bw);
    badge = [bx, y - 4, bx + bw, y - 4 + bh];
  }
  return { sprite: [x, y, x + w, anchor[1]], badge, glint: [x, y - 1, x + 3, y + 2] };
}

/**
 * A deliverable with its tray of light (big), "×N" badge and the still glint. The big one keeps
 * all three inside its 14 px column (DELIVERY_SLOT), clear of the owner's things.
 */
export function drawDelivery(g: CanvasRenderingContext2D, kind: DeliveryKind, count: number, anchor: readonly [number, number], look: DeliveryLook = {}): void {
  if (look.big) {
    const t = trayGlow(BIG_DELIVERY_SIZE[kind][0]);
    g.drawImage(t.c, Math.round(anchor[0] - t.w / 2), anchor[1] - 4);
    const parts = bigDeliveryParts(kind, count, anchor);
    g.drawImage(bigDeliverySprite(kind).c, parts.sprite[0], parts.sprite[1]);
    if (parts.badge) g.drawImage(countBadge(count).c, parts.badge[0], parts.badge[1]);
    g.drawImage(glintSprite().c, parts.glint[0], parts.glint[1]);
    return;
  }
  const sp = deliverySprite(kind);
  const x = Math.round(anchor[0] - sp.w / 2);
  const y = anchor[1] - sp.h;
  g.drawImage(sp.c, x, y);
  if (count > 1) {
    const b = countBadge(count);
    g.drawImage(b.c, look.badgeLeft ? x - b.w + 4 : x + sp.w - 4, y - 4);
  }
  g.drawImage(glintSprite().c, x - 2, y - 2);
}
