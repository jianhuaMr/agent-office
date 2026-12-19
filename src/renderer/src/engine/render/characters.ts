/**
 * Character sprite composition: appearance + posture + facing + pose → animated frames.
 * Frames are composed from the string maps in ./art/characterArt.ts and baked once per
 * appearance (cached); drawing then is a single drawImage.
 */
import {
  ACCESSORY_COLORS,
  HAIR_COLORS,
  PANTS_COLORS,
  SHIRT_COLORS,
  SHOE_COLORS,
  SKIN_TONES,
  appearanceKey,
  type Appearance
} from '../core/appearance';
import { ACCENTS, PAL, mixHex } from '../core/palette';
import type { Pose } from '../sim/director';
import type { Facing, SeatKind } from '../world/types';
import {
  ACC_FRONT,
  ACC_SIDE,
  BEARD_FRONT,
  BEARD_SIDE,
  FACE_FRONT,
  FACE_SIDE,
  HAIR_BACK,
  HAIR_FRONT,
  HAIR_SIDE,
  HEAD_BACK,
  HEAD_FRONT,
  HEAD_SIDE,
  INTERN_BACK,
  INTERN_FRONT,
  INTERN_SIDE,
  LEGS_FRONT,
  LEGS_SIDE,
  PROP_BOOK_FRONT,
  PROP_FILE,
  PROP_LAPTOP_LAP,
  PROP_MUG_SIDE,
  PROP_PAPER_FRONT,
  PROP_NOVEL,
  PROP_PAPER_SIDE,
  PROP_PHONE_HOLD,
  PROP_TABLET,
  TORSO_BACK,
  TORSO_FRONT,
  TORSO_SIDE,
  type FaceId,
  type PixMap
} from './art/characterArt';
import { PixBuf, packColor } from './pixbuf';

export const CHAR_W = 16;
export const CHAR_H = 26;
/** anchor (feet / seat contact) inside the frame */
export const CHAR_AX = 8;
export const CHAR_AY = 25;

export type View = 'front' | 'back' | 'side';
export type Posture = 'stand' | 'deskBehind' | 'deskFront' | 'lap' | 'sofa';

interface FrameDef {
  view: View;
  torso: PixMap;
  legs: PixMap | null;
  face: FaceId;
  /** head offset */
  hx: number;
  hy: number;
  /** torso + legs offset */
  by: number;
  /** torso-only offset (seated: torso sinks, legs stay) */
  ty: number;
  props: readonly (readonly [PixMap, number, number])[];
  /** clear every row >= clip (seated behind a desk) */
  clip: number;
}

export interface AnimDef {
  frames: readonly FrameDef[];
  durations: readonly number[];
  total: number;
}

type FD = Partial<FrameDef> & Pick<FrameDef, 'torso'>;

function anim(view: View, defaults: Partial<FrameDef>, frames: readonly (readonly [FD, number])[]): AnimDef {
  const fs: FrameDef[] = [];
  const ds: number[] = [];
  for (const [f, d] of frames) {
    fs.push({ view, legs: null, face: 'open', hx: 0, hy: 0, by: 0, ty: 0, props: [], clip: 99, ...defaults, ...f });
    ds.push(d);
  }
  return { frames: fs, durations: ds, total: ds.reduce((a, b) => a + b, 0) };
}

const TF = TORSO_FRONT;
const TB = TORSO_BACK;
const TS = TORSO_SIDE;
const LF = LEGS_FRONT;
const LS = LEGS_SIDE;
/** (WP8) the delivered document, held in front of the chest */
const FILE: readonly [PixMap, number, number] = [PROP_FILE, 0, 0];

/**
 * (WP12) A walk cycle in one of the four walking styles (docs/OFFICE.md §1.4): the frame time
 * sets the cadence, `bob` how far the body rises on the passing frames and `dip` how far the
 * head sinks on the contact frames — brisk is quick, bouncy springs (2 px), leisurely ambles.
 */
function walkCycle(view: View, torso: readonly [PixMap, PixMap, PixMap, PixMap], legs: readonly [PixMap, PixMap, PixMap, PixMap], ms: number, bob: number, dip = 0): AnimDef {
  return anim(view, {}, [
    [{ torso: torso[0], legs: legs[0], hy: dip }, ms],
    [{ torso: torso[1], legs: legs[1], by: -bob, hy: -bob }, ms],
    [{ torso: torso[2], legs: legs[2], hy: dip }, ms],
    [{ torso: torso[3], legs: legs[3], by: -bob, hy: -bob }, ms]
  ]);
}

type WalkPoses = Pick<PoseTable, 'walk' | 'walkBrisk' | 'walkBouncy' | 'walkSlow'>;

function walkStyles(view: View, torso: readonly [PixMap, PixMap, PixMap, PixMap], legs: readonly [PixMap, PixMap, PixMap, PixMap]): WalkPoses {
  return {
    walk: walkCycle(view, torso, legs, 125, 1),
    walkBrisk: walkCycle(view, torso, legs, 92, 1),
    walkBouncy: walkCycle(view, torso, legs, 135, 2, 0),
    walkSlow: walkCycle(view, torso, legs, 185, 0, 1)
  };
}

/** (WP10) the stretch: hands up and clasped, eyes shut, then leaning back a pixel */
function stretchAnim(view: View, base: Partial<FrameDef>, face: FaceId = 'blink'): AnimDef {
  return anim(view, { ...base, face }, [
    [{ torso: TORSO_FRONT.stretchUp }, 520],
    [{ torso: TORSO_FRONT.stretchUp, hy: (base.hy ?? 0) - 1, by: (base.by ?? 0) - 1, face: 'happy' }, 680]
  ]);
}

// ------------------------------------------------------------------ animation table

type PoseTable = Partial<Record<Pose, AnimDef>>;

/** typing standing up (the hands on the laptop of a standing desk) */
function standTyping(ms: number): readonly (readonly [FD, number])[] {
  return [
    [{ torso: TF.type0 }, ms],
    [{ torso: TF.type1 }, ms],
    [{ torso: TF.type0 }, ms],
    [{ torso: TF.type2 }, ms],
    [{ torso: TF.type0 }, ms],
    [{ torso: TF.type1, face: 'open' }, ms]
  ];
}

const STAND_FRONT: PoseTable = {
  idle: anim('front', { legs: LF.stand }, [
    [{ torso: TF.down }, 900],
    [{ torso: TF.down, hy: 1 }, 900],
    [{ torso: TF.down }, 1100],
    [{ torso: TF.down, face: 'blink' }, 130],
    [{ torso: TF.down, hy: 1 }, 700]
  ]),
  ...walkStyles('front', [TF.down, TF.down, TF.down, TF.down], [LF.walkA, LF.stand, LF.walkC, LF.stand]),
  stretch: stretchAnim('front', { legs: LF.stand }),
  putDown: anim('front', { legs: LF.stand, face: 'lookDown' }, [
    [{ torso: TF.hold, props: [[PROP_PAPER_FRONT, 0, 1]] }, 350],
    [{ torso: TF.hold, props: [[PROP_PAPER_FRONT, 0, 3]], hy: 1 }, 350]
  ]),
  celebrate: anim('front', { legs: LF.stand, face: 'happy' }, [
    [{ torso: TF.cheer0 }, 320],
    [{ torso: TF.cheer1, by: -1, hy: -1 }, 320]
  ]),
  raiseHand: anim('front', { legs: LF.stand }, [
    [{ torso: TF.raise0 }, 360],
    [{ torso: TF.raise1, face: 'talk' }, 360]
  ]),
  raiseHalf: anim('front', { legs: LF.stand }, [
    [{ torso: TF.raiseHalfStand0 }, 520],
    [{ torso: TF.raiseHalfStand1 }, 520]
  ]),
  holdFile: anim('front', { legs: LF.stand, face: 'happy' }, [
    [{ torso: TF.hold, props: [FILE] }, 1300],
    [{ torso: TF.hold, props: [[PROP_FILE, 0, -1]], hy: -1, by: -1 }, 500]
  ]),
  drink: anim('front', { legs: LF.stand }, [
    [{ torso: TF.mug }, 1500],
    [{ torso: TF.sip, face: 'blink' }, 900]
  ]),
  phone: anim('front', { legs: LF.stand, face: 'lookDown' }, [
    [{ torso: TF.hold, props: [[PROP_PHONE_HOLD, 0, 0]] }, 1300],
    [{ torso: TF.hold, props: [[PROP_PHONE_HOLD, 0, 0]], hy: 1 }, 1300]
  ]),
  look: anim('front', { legs: LF.stand }, [
    [{ torso: TF.down, face: 'lookL' }, 1500],
    [{ torso: TF.down, face: 'open' }, 600],
    [{ torso: TF.down, face: 'lookR' }, 1500]
  ]),
  chat: anim('front', { legs: LF.stand }, [
    [{ torso: TF.gesture0, face: 'talk' }, 380],
    [{ torso: TF.gesture1, face: 'open' }, 380]
  ]),
  handOver: anim('front', { legs: LF.stand, face: 'happy' }, [[{ torso: TF.hold, props: [[PROP_PAPER_FRONT, 0, 0]] }, 600]]),
  error: anim('front', { legs: LF.stand, face: 'worried' }, [
    [{ torso: TF.headHands }, 380],
    [{ torso: TF.headHands, hy: 1 }, 380]
  ]),
  read: anim('front', { legs: LF.stand, face: 'lookDown' }, [[{ torso: TF.hold, props: [[PROP_BOOK_FRONT, 0, 0]] }, 1000]]),
  // (WP12) working at a standing desk: typing on the laptop, thinking, on a call (the desk is drawn in front)
  type: anim('front', { legs: LF.stand, face: 'lookDown' }, standTyping(150)),
  typeFast: anim('front', { legs: LF.stand, face: 'lookDown' }, standTyping(85)),
  think: anim('front', { legs: LF.stand, face: 'up' }, [
    [{ torso: TF.chin }, 1400],
    [{ torso: TF.chin, hy: 1 }, 1200],
    [{ torso: TF.chin, face: 'blink' }, 140]
  ]),
  phoneCall: anim('front', { legs: LF.stand, face: 'talk' }, [
    [{ torso: TF.phoneEar }, 300],
    [{ torso: TF.phoneEar, face: 'open' }, 300],
    [{ torso: TF.phoneEar }, 300],
    [{ torso: TF.phoneEar, face: 'happy' }, 600]
  ]),
  // (WP12) working standing away from a desk (no laptop to type on): on a tablet, tapping now and then
  tablet: anim('front', { legs: LF.stand, face: 'lookDown' }, [
    [{ torso: TF.hold, props: [[PROP_TABLET, 0, 0]] }, 1100],
    [{ torso: TF.hold, props: [[PROP_TABLET, 0, 0]], face: 'blink' }, 140],
    [{ torso: TF.hold, props: [[PROP_TABLET, 0, 1]], hy: 1 }, 700],
    [{ torso: TF.hold, props: [[PROP_TABLET, 0, 0]] }, 900]
  ]),
  // (WP12) a book on a break: turns a page now and then
  book: anim('front', { legs: LF.stand, face: 'lookDown' }, [
    [{ torso: TF.hold, props: [[PROP_NOVEL, 0, 0]] }, 2400],
    [{ torso: TF.hold, props: [[PROP_NOVEL, 0, 0]], face: 'blink' }, 140],
    [{ torso: TF.hold, props: [[PROP_NOVEL, 0, 1]], hy: 1 }, 1600]
  ])
};

const STAND_BACK: PoseTable = {
  idle: anim('back', { legs: LF.stand }, [
    [{ torso: TB.down }, 1200],
    [{ torso: TB.down, hy: 1 }, 1200]
  ]),
  ...walkStyles('back', [TB.down, TB.down, TB.down, TB.down], [LF.walkA, LF.stand, LF.walkC, LF.stand]),
  stretch: stretchAnim('back', { legs: LF.stand }),
  celebrate: anim('back', { legs: LF.stand }, [
    [{ torso: TB.cheer0 }, 320],
    [{ torso: TB.cheer1, by: -1, hy: -1 }, 320]
  ]),
  raiseHand: anim('back', { legs: LF.stand }, [
    [{ torso: TB.raise0 }, 360],
    [{ torso: TB.raise1 }, 360]
  ]),
  drink: anim('back', { legs: LF.stand }, [
    [{ torso: TB.down }, 1500],
    [{ torso: TB.sip }, 900]
  ]),
  look: anim('back', { legs: LF.stand }, [
    [{ torso: TB.down }, 1700],
    [{ torso: TB.down, hx: -1 }, 900],
    [{ torso: TB.down }, 1300],
    [{ torso: TB.down, hx: 1 }, 900]
  ]),
  phone: anim('back', { legs: LF.stand }, [[{ torso: TB.hold, hy: 1 }, 1000]]),
  error: anim('back', { legs: LF.stand }, [
    [{ torso: TB.headHands }, 380],
    [{ torso: TB.headHands, hy: 1 }, 380]
  ])
};

const STAND_SIDE: PoseTable = {
  idle: anim('side', { legs: LS.stand }, [
    [{ torso: TS.down }, 1000],
    [{ torso: TS.down, hy: 1 }, 1000],
    [{ torso: TS.down, face: 'blink' }, 130]
  ]),
  ...walkStyles('side', [TS.swingA, TS.down, TS.swingB, TS.down], [LS.walkA, LS.walkB, LS.walkC, LS.walkB]),
  drink: anim('side', { legs: LS.stand }, [
    [{ torso: TS.hold, props: [[PROP_MUG_SIDE, 0, 0]] }, 1500],
    [{ torso: TS.sip, face: 'blink' }, 900]
  ]),
  phone: anim('side', { legs: LS.stand, face: 'lookDown' }, [[{ torso: TS.hold }, 1000]]),
  chat: anim('side', { legs: LS.stand }, [
    [{ torso: TS.gesture, face: 'talk' }, 400],
    [{ torso: TS.down, face: 'open' }, 400],
    [{ torso: TS.down, face: 'talk' }, 300],
    [{ torso: TS.down, face: 'happy' }, 700]
  ]),
  handOver: anim('side', { legs: LS.stand }, [
    [{ torso: TS.reach, props: [[PROP_PAPER_SIDE, 0, 0]] }, 500],
    [{ torso: TS.reach, props: [[PROP_PAPER_SIDE, 0, -1]], face: 'happy' }, 500]
  ])
};

const BEHIND: PoseTable = (() => {
  const d: Partial<FrameDef> = { clip: 21, face: 'lookDown' };
  const typeFrames = (ms: number): readonly (readonly [FD, number])[] => [
    [{ torso: TF.type0 }, ms],
    [{ torso: TF.type1 }, ms],
    [{ torso: TF.type0 }, ms],
    [{ torso: TF.type2 }, ms],
    [{ torso: TF.type0 }, ms],
    [{ torso: TF.type1, face: 'open' }, ms]
  ];
  return {
    type: anim('front', d, typeFrames(150)),
    typeFast: anim('front', d, typeFrames(85)),
    read: anim('front', d, [
      [{ torso: TF.rest }, 1100],
      [{ torso: TF.rest, hy: 1 }, 500],
      [{ torso: TF.rest }, 900],
      [{ torso: TF.rest, face: 'blink' }, 130]
    ]),
    think: anim('front', { ...d, face: 'up' }, [
      [{ torso: TF.chin }, 1400],
      [{ torso: TF.chin, hx: 0, hy: 1 }, 1200],
      [{ torso: TF.chin, face: 'blink' }, 140]
    ]),
    raiseHand: anim('front', { ...d, face: 'open' }, [
      [{ torso: TF.raiseSit0 }, 340],
      [{ torso: TF.raiseSit1, face: 'talk' }, 340]
    ]),
    raiseHalf: anim('front', { ...d, face: 'open' }, [
      [{ torso: TF.raiseHalf0 }, 520],
      [{ torso: TF.raiseHalf1 }, 520]
    ]),
    holdFile: anim('front', { ...d, face: 'happy' }, [
      [{ torso: TF.holdFileSit, props: [FILE] }, 1300],
      [{ torso: TF.holdFileSit, props: [[PROP_FILE, 0, -1]], hy: -1 }, 500]
    ]),
    stretch: stretchAnim('front', d),
    // the finished work goes down onto the desk (the desk shows it once this ends)
    putDown: anim('front', { ...d, face: 'lookDown' }, [
      [{ torso: TF.holdFileSit, props: [[PROP_PAPER_FRONT, 0, 2]] }, 350],
      [{ torso: TF.putDownSit, props: [[PROP_PAPER_FRONT, 0, 4]], hy: 1 }, 350]
    ]),
    phoneCall: anim('front', { ...d, face: 'talk' }, [
      [{ torso: TF.phoneEarSit }, 300],
      [{ torso: TF.phoneEarSit, face: 'open' }, 300],
      [{ torso: TF.phoneEarSit }, 300],
      [{ torso: TF.phoneEarSit, face: 'happy' }, 600]
    ]),
    idle: anim('front', { ...d, face: 'open' }, [
      [{ torso: TF.rest }, 1500],
      [{ torso: TF.rest, hy: 1 }, 1500],
      [{ torso: TF.rest, face: 'blink' }, 140]
    ]),
    sleep: anim('front', { ...d, face: 'sleep' }, [
      [{ torso: TF.sleepDesk, hy: 5 }, 1400],
      [{ torso: TF.sleepDesk, hy: 6 }, 1400]
    ]),
    error: anim('front', { ...d, face: 'worried' }, [
      [{ torso: TF.headHands }, 380],
      [{ torso: TF.headHands, hx: 1 }, 380]
    ]),
    celebrate: anim('front', { clip: 19, face: 'happy', legs: LF.stand }, [
      [{ torso: TF.cheer0, by: -3, hy: -3 }, 320],
      [{ torso: TF.cheer1, by: -4, hy: -4 }, 320]
    ])
  };
})();

const FRONT_DESK: PoseTable = (() => {
  const d: Partial<FrameDef> = { clip: 24 };
  const typeFrames = (ms: number): readonly (readonly [FD, number])[] => [
    [{ torso: TB.type0 }, ms],
    [{ torso: TB.type1 }, ms],
    [{ torso: TB.type0 }, ms],
    [{ torso: TB.type2 }, ms]
  ];
  return {
    type: anim('back', d, typeFrames(150)),
    typeFast: anim('back', d, typeFrames(85)),
    read: anim('back', d, [
      [{ torso: TB.rest }, 1100],
      [{ torso: TB.rest, hy: 1 }, 500]
    ]),
    think: anim('back', d, [
      [{ torso: TB.chin }, 1400],
      [{ torso: TB.chin, hx: 1 }, 1200]
    ]),
    raiseHand: anim('back', d, [
      [{ torso: TB.raise0 }, 340],
      [{ torso: TB.raise1 }, 340]
    ]),
    holdFile: anim('back', d, [
      [{ torso: TB.hold }, 1300],
      [{ torso: TB.hold, hy: 1 }, 500]
    ]),
    stretch: stretchAnim('back', d),
    putDown: anim('back', d, [
      [{ torso: TB.hold, hy: 1 }, 350],
      [{ torso: TB.rest, hy: 1 }, 350]
    ]),
    phoneCall: anim('back', d, [
      [{ torso: TB.phoneEar }, 400],
      [{ torso: TB.phoneEar, hy: 1 }, 400]
    ]),
    idle: anim('back', d, [
      [{ torso: TB.rest }, 1500],
      [{ torso: TB.rest, hy: 1 }, 1500]
    ]),
    sleep: anim('back', d, [
      [{ torso: TB.sleepDesk, hy: 3 }, 1400],
      [{ torso: TB.sleepDesk, hy: 4 }, 1400]
    ]),
    error: anim('back', d, [
      [{ torso: TB.headHands }, 380],
      [{ torso: TB.headHands, hx: 1 }, 380]
    ]),
    celebrate: anim('back', { legs: LF.stand }, [
      [{ torso: TB.cheer0, by: -3, hy: -3 }, 320],
      [{ torso: TB.cheer1, by: -4, hy: -4 }, 320]
    ])
  };
})();

const LAP: PoseTable = (() => {
  const lap: readonly [PixMap, number, number] = [PROP_LAPTOP_LAP, 0, 0];
  const d: Partial<FrameDef> = { legs: LF.sit, ty: 4, hy: 4, props: [lap], face: 'lookDown' };
  const typeFrames = (ms: number): readonly (readonly [FD, number])[] => [
    [{ torso: TF.type0 }, ms],
    [{ torso: TF.type1 }, ms],
    [{ torso: TF.type0 }, ms],
    [{ torso: TF.type2 }, ms]
  ];
  return {
    type: anim('front', d, typeFrames(160)),
    typeFast: anim('front', d, typeFrames(95)),
    read: anim('front', d, [
      [{ torso: TF.rest }, 1100],
      [{ torso: TF.rest, hy: 5 }, 500]
    ]),
    think: anim('front', { ...d, face: 'up' }, [
      [{ torso: TF.chin }, 1400],
      [{ torso: TF.chin, hy: 5 }, 1200]
    ]),
    raiseHand: anim('front', { ...d, face: 'open' }, [
      [{ torso: TF.raiseSit0 }, 340],
      [{ torso: TF.raiseSit1, face: 'talk' }, 340]
    ]),
    raiseHalf: anim('front', { ...d, face: 'open' }, [
      [{ torso: TF.raiseHalf0 }, 520],
      [{ torso: TF.raiseHalf1 }, 520]
    ]),
    holdFile: anim('front', { ...d, face: 'happy', props: [] }, [
      [{ torso: TF.holdFileSit, props: [[PROP_FILE, 0, 4]] }, 1300],
      [{ torso: TF.holdFileSit, props: [[PROP_FILE, 0, 3]], hy: 3 }, 500]
    ]),
    phoneCall: anim('front', { ...d, face: 'talk' }, [
      [{ torso: TF.phoneEarSit }, 300],
      [{ torso: TF.phoneEarSit, face: 'open' }, 300]
    ]),
    idle: anim('front', { ...d, face: 'open' }, [
      [{ torso: TF.rest }, 1500],
      [{ torso: TF.rest, hy: 5 }, 1500]
    ]),
    sleep: anim('front', { ...d, face: 'sleep' }, [
      [{ torso: TF.rest, hy: 5, hx: 1 }, 1400],
      [{ torso: TF.rest, hy: 6, hx: 1 }, 1400]
    ]),
    error: anim('front', { ...d, face: 'worried' }, [
      [{ torso: TF.headHands }, 380],
      [{ torso: TF.headHands, hx: 1 }, 380]
    ])
  };
})();

/**
 * Sofa / beanbag (and the widget loveseat's lap seats when calm): sitting back, legs forward.
 * (WP12) Break habits have their own small loops here — a sip of coffee, a book, the phone, a
 * stretch, a nap — two or three frames each.
 */
const SOFA: PoseTable = (() => {
  const d: Partial<FrameDef> = { legs: LF.sit, ty: 4, hy: 4 };
  return {
    holdFile: anim('front', { ...d, face: 'happy' }, [
      [{ torso: TF.holdFileSit, props: [[PROP_FILE, 0, 4]] }, 1300],
      [{ torso: TF.holdFileSit, props: [[PROP_FILE, 0, 3]], hy: 3 }, 500]
    ]),
    idle: anim('front', d, [
      [{ torso: TF.down }, 1500],
      [{ torso: TF.down, hy: 5 }, 1500],
      [{ torso: TF.down, face: 'blink' }, 140]
    ]),
    drink: anim('front', d, [
      [{ torso: TF.mug }, 1600],
      [{ torso: TF.sip, face: 'blink' }, 900],
      [{ torso: TF.mug, hy: 5 }, 1200]
    ]),
    book: anim('front', { ...d, face: 'lookDown' }, [
      [{ torso: TF.hold, props: [[PROP_NOVEL, 0, 4]] }, 2600],
      [{ torso: TF.hold, props: [[PROP_NOVEL, 0, 4]], face: 'blink' }, 140],
      [{ torso: TF.hold, props: [[PROP_NOVEL, 0, 5]], hy: 5 }, 1800]
    ]),
    phone: anim('front', { ...d, face: 'lookDown' }, [
      [{ torso: TF.hold, props: [[PROP_PHONE_HOLD, 0, 4]] }, 1400],
      [{ torso: TF.hold, props: [[PROP_PHONE_HOLD, 0, 4]], hx: 1 }, 900],
      [{ torso: TF.hold, props: [[PROP_PHONE_HOLD, 0, 4]], face: 'happy' }, 500]
    ]),
    stretch: stretchAnim('front', d),
    sleep: anim('front', { ...d, face: 'sleep' }, [
      [{ torso: TF.down, hy: 5, hx: 1 }, 1500],
      [{ torso: TF.down, hy: 6, hx: 1 }, 1500]
    ])
  };
})();

// (WP12) calm on a lap seat (beanbag / loveseat): no laptop — an idle person is not shown working.
// Working poses keep the laptop (LAP above).
LAP.idle = SOFA.idle;
LAP.sleep = SOFA.sleep;
LAP.drink = SOFA.drink;
LAP.book = SOFA.book;
LAP.phone = SOFA.phone;
LAP.stretch = SOFA.stretch;

const TABLE: Record<Posture, Partial<Record<'down' | 'up' | 'side', PoseTable>>> = {
  stand: { down: STAND_FRONT, up: STAND_BACK, side: STAND_SIDE },
  deskBehind: { down: BEHIND },
  deskFront: { up: FRONT_DESK },
  lap: { down: LAP },
  sofa: { down: SOFA }
};

export function postureOf(seat: SeatKind, seated: boolean): Posture {
  if (!seated) return 'stand';
  switch (seat) {
    case 'deskBehind':
      return 'deskBehind';
    case 'deskFront':
      return 'deskFront';
    case 'stool':
    case 'beanbag':
      return 'lap';
    case 'sofa':
      return 'sofa';
    default:
      return 'stand';
  }
}

/** Resolve the animation for posture/facing/pose with sensible fallbacks. Allocation free. */
export function animFor(posture: Posture, facing: Facing, pose: Pose): AnimDef {
  // (WP9) unconfirmed: the idle look, frozen on its first frame
  if (pose === 'still') return frozen(animFor(posture, facing, 'idle'));
  const dir = facing === 'left' || facing === 'right' ? 'side' : facing;
  const byPosture = TABLE[posture];
  const table = byPosture[dir] ?? byPosture.down ?? byPosture.up;
  if (table) {
    const a = table[pose];
    if (a) return a;
    // standing-only poses performed while seated
    if (posture !== 'stand' && pose === 'celebrate') return (dir === 'up' ? STAND_BACK : STAND_FRONT).celebrate!;
    // (WP8) a smaller raise falls back to the full one where a view has no art for it
    if (pose === 'raiseHalf' && table.raiseHand) return table.raiseHand;
    const fallback = table.idle;
    if (fallback) return fallback;
  }
  const st = TABLE.stand[dir] ?? STAND_FRONT;
  return st[pose] ?? st.idle ?? STAND_FRONT.idle!;
}

const stills = new Map<AnimDef, AnimDef>();

/** (WP9) the first frame of an animation, held (cached per source) */
export function frozen(src: AnimDef): AnimDef {
  let a = stills.get(src);
  if (!a) {
    const frames = src.frames.slice(0, 1);
    a = { frames, durations: [1000], total: 1000 };
    stills.set(src, a);
  }
  return a;
}

const calmTyping = new Map<AnimDef, AnimDef>();
const slowTyping = new Map<AnimDef, AnimDef>();

/**
 * (WP8) The widget's "light 2-frame typing" (WIDGET.md §3) and focus mode's slower one: the
 * first two frames of a typing animation at 320 ms (calm) or 750 ms (slow). Cached per source.
 */
export function quietTyping(src: AnimDef, slow: boolean): AnimDef {
  const cache = slow ? slowTyping : calmTyping;
  let a = cache.get(src);
  if (!a) {
    const ms = slow ? 750 : 320;
    const frames = src.frames.slice(0, Math.min(2, src.frames.length));
    a = { frames, durations: frames.map(() => ms), total: frames.length * ms };
    cache.set(src, a);
  }
  return a;
}

export function frameIndex(a: AnimDef, t: number): number {
  if (a.frames.length === 1) return 0;
  let m = t % a.total;
  for (let i = 0; i < a.durations.length; i++) {
    m -= a.durations[i]!;
    if (m < 0) return i;
  }
  return 0;
}

/**
 * (v0.3.0) ms from animation time `t` until `frameIndex(a, t)` changes (Infinity for a single
 * frame): the next moment this sprite needs a new frame painted (loop/scheduler.ts).
 */
export function frameRemaining(a: AnimDef, t: number): number {
  if (a.frames.length <= 1 || !(a.total > 0)) return Infinity;
  let m = ((t % a.total) + a.total) % a.total;
  for (let i = 0; i < a.durations.length; i++) {
    m -= a.durations[i]!;
    if (m < 0) return -m;
  }
  return a.total - (((t % a.total) + a.total) % a.total);
}

// ------------------------------------------------------------------ colours + baking

export function characterColors(app: Appearance, accent: number): Record<string, number> {
  const skin = SKIN_TONES[app.skin] ?? SKIN_TONES[0]!;
  const hair = HAIR_COLORS[app.hair] ?? HAIR_COLORS[0]!;
  const shirt = SHIRT_COLORS[app.shirt] ?? SHIRT_COLORS[0]!;
  const pants = PANTS_COLORS[app.pants] ?? PANTS_COLORS[0]!;
  const shoes = SHOE_COLORS[app.shoes] ?? SHOE_COLORS[0]!;
  const acc = ACCESSORY_COLORS[app.accColor] ?? ACCESSORY_COLORS[0]!;
  const ac = ACCENTS[accent % ACCENTS.length] ?? ACCENTS[0]!;
  let a: string = acc[0];
  let A: string = acc[1];
  let g = '#e8f6ff';
  if (app.accessory === 'glasses') {
    a = '#4a2f43';
    A = '#4a2f43';
    g = '#d8f0ff';
  } else if (app.accessory === 'shades') {
    a = '#2a2232';
    A = '#2a2232';
    g = '#8296bb';
  }
  const hex: Record<string, string> = {
    o: PAL.ink,
    s: skin[0],
    S: skin[1],
    L: mixHex(skin[0], '#ffffff', 0.45),
    h: hair[0],
    H: hair[1],
    t: shirt[0],
    T: shirt[1],
    p: pants[0],
    P: pants[1],
    k: shoes[0],
    K: shoes[1],
    e: '#22161f',
    w: PAL.white,
    X: PAL.grey2,
    m: '#a2465a',
    b: mixHex(skin[0], PAL.pink, 0.5),
    a,
    A,
    g,
    l: ac[0],
    n: PAL.white,
    y: acc[0],
    Y: acc[1],
    c: PAL.cream2,
    C: PAL.wood2,
    d: PAL.grey0,
    D: PAL.teal3,
    f: PAL.teal2,
    F: PAL.teal1,
    v: PAL.grey3,
    V: PAL.grey2
  };
  const out: Record<string, number> = {};
  for (const k of Object.keys(hex)) out[k] = packColor(hex[k]!);
  return out;
}

function stampHead(buf: PixBuf, app: Appearance, view: View, face: FaceId, dx: number, dy: number, flip: boolean, col: Record<string, number>): void {
  if (view === 'front') {
    buf.stamp(HEAD_FRONT, col, dx, dy, flip);
    buf.stamp(FACE_FRONT[face], col, dx, dy, flip);
    buf.stamp(HAIR_FRONT[app.hairStyle], col, dx, dy, flip);
    if (app.beard) buf.stamp(BEARD_FRONT, col, dx, dy, flip);
    buf.stamp(ACC_FRONT[app.accessory], col, dx, dy, flip);
  } else if (view === 'back') {
    buf.stamp(HEAD_BACK, col, dx, dy, flip);
    buf.stamp(HAIR_BACK[app.hairStyle], col, dx, dy, flip);
    if (app.accessory === 'cap' || app.accessory === 'beanie') buf.stamp(ACC_FRONT[app.accessory], col, dx, dy, flip);
    else if (app.accessory === 'headphones') buf.stamp(ACC_FRONT.headphones, col, dx, dy, flip);
    else if (app.accessory === 'bow') buf.stamp(ACC_FRONT.bow, col, dx, dy, !flip);
  } else {
    buf.stamp(HEAD_SIDE, col, dx, dy, flip);
    buf.stamp(FACE_SIDE[face], col, dx, dy, flip);
    buf.stamp(HAIR_SIDE[app.hairStyle], col, dx, dy, flip);
    if (app.beard) buf.stamp(BEARD_SIDE, col, dx, dy, flip);
    buf.stamp(ACC_SIDE[app.accessory], col, dx, dy, flip);
  }
}

const aboveShoulders = (row: number): boolean => row < 14;

/** compose one frame into a fresh pixel buffer (pure) */
export function composeFrame(app: Appearance, f: FrameDef, flip: boolean, col: Record<string, number>): PixBuf {
  const buf = new PixBuf(CHAR_W, CHAR_H);
  if (f.legs) buf.stamp(f.legs, col, 0, f.by, flip);
  if (app.intern && f.view === 'front') buf.stamp(INTERN_BACK_STRAPS, col, 0, f.by + f.ty, flip);
  buf.stamp(f.torso, col, 0, f.by + f.ty, flip);
  if (app.intern) {
    if (f.view === 'front') buf.stamp(INTERN_FRONT, col, 0, f.by + f.ty, flip);
    else if (f.view === 'back') buf.stamp(INTERN_BACK, col, 0, f.by + f.ty, flip);
    else buf.stamp(INTERN_SIDE, col, 0, f.by + f.ty, flip);
  }
  stampHead(buf, app, f.view, f.face, f.hx * (flip ? -1 : 1), f.hy, flip, col);
  // arms raised above the shoulders go in front of the head
  buf.stamp(f.torso, col, 0, f.by + f.ty, flip, CHAR_W, aboveShoulders);
  for (const [m, dx, dy] of f.props) buf.stamp(m, col, dx, dy, flip);
  if (f.clip < CHAR_H) buf.clearRows(f.clip);
  return buf;
}

/** nothing extra behind the body for now (straps are part of INTERN_FRONT) */
const INTERN_BACK_STRAPS: PixMap = [0, []];

export class CharacterSprites {
  private readonly col: Record<string, number>;
  private readonly cache = new Map<AnimDef, (CanvasImageSource | undefined)[]>();
  private readonly cacheFlip = new Map<AnimDef, (CanvasImageSource | undefined)[]>();

  constructor(
    readonly app: Appearance,
    accent: number
  ) {
    this.col = characterColors(app, accent);
  }

  frame(a: AnimDef, i: number, flip: boolean): CanvasImageSource {
    const map = flip ? this.cacheFlip : this.cache;
    let arr = map.get(a);
    if (!arr) {
      arr = new Array<CanvasImageSource | undefined>(a.frames.length);
      map.set(a, arr);
    }
    let c = arr[i];
    if (!c) {
      c = composeFrame(this.app, a.frames[i]!, flip, this.col).toBitmap();
      arr[i] = c;
    }
    return c;
  }

  private readonly framedCache = new Map<AnimDef, (CanvasImageSource | undefined)[]>();
  private readonly framedFlip = new Map<AnimDef, (CanvasImageSource | undefined)[]>();

  /**
   * (WP11, docs/OFFICE.md §3.1) The frame with a 1px selective dark outline around the
   * silhouette — firm on the sides and below, light on top, none along a desk cut — so people
   * separate from the room. FRAMED_W × FRAMED_H, the character at (1, 1).
   */
  framed(a: AnimDef, i: number, flip: boolean): CanvasImageSource {
    const map = flip ? this.framedFlip : this.framedCache;
    let arr = map.get(a);
    if (!arr) {
      arr = new Array<CanvasImageSource | undefined>(a.frames.length);
      map.set(a, arr);
    }
    let c = arr[i];
    if (!c) {
      const f = a.frames[i]!;
      c = outlined(composeFrame(this.app, f, flip, this.col), Math.min(f.clip, CHAR_H)).toBitmap();
      arr[i] = c;
    }
    return c;
  }
}

export const FRAMED_W = CHAR_W + 2;
export const FRAMED_H = CHAR_H + 2;
const OUTLINE_SIDE = packColor('#2b1d2b', 190);
const OUTLINE_TOP = packColor('#2b1d2b', 95);

/** selective outline (pure): sides / bottom firm, top light, nothing at or below the clip row */
export function outlined(src: PixBuf, clip: number): PixBuf {
  const out = new PixBuf(FRAMED_W, FRAMED_H);
  for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
    const c = src.get(x, y);
    if (c !== 0) out.set(x + 1, y + 1, c);
  }
  for (let y = -1; y <= src.h; y++) {
    if (y >= clip) break;
    for (let x = -1; x <= src.w; x++) {
      if (src.get(x, y) !== 0) continue;
      const below = src.get(x, y + 1) !== 0;
      const side = src.get(x - 1, y) !== 0 || src.get(x + 1, y) !== 0;
      const above = src.get(x, y - 1) !== 0;
      if (side || above) out.set(x + 1, y + 1, OUTLINE_SIDE);
      else if (below) out.set(x + 1, y + 1, OUTLINE_TOP);
    }
  }
  return out;
}

/**
 * (v0.3.0) Sprite sets of the looks drawn most recently, least recently drawn first. A set's frames
 * are baked lazily, so its memory grows with the poses it was drawn in. People come and go all day
 * (every session and subagent has its own look), so the cache is bounded by recent use: more than
 * the office can ever show at once (73 places), and a look that left is dropped once this many
 * others were drawn after it. Drawing a dropped look again just bakes its frames anew.
 */
export const SPRITE_SETS_MAX = 128;
const spriteCache = new Map<string, CharacterSprites>();

export function spritesFor(app: Appearance, accent: number): CharacterSprites {
  const key = `${appearanceKey(app)}|${accent}`;
  let s = spriteCache.get(key);
  if (s) {
    // most recently drawn last (a Map keeps insertion order)
    spriteCache.delete(key);
    spriteCache.set(key, s);
    return s;
  }
  s = new CharacterSprites(app, accent);
  spriteCache.set(key, s);
  while (spriteCache.size > SPRITE_SETS_MAX) {
    const first = spriteCache.keys().next().value;
    if (first === undefined) break;
    spriteCache.delete(first);
  }
  return s;
}

/** (v0.3.0) number of cached sprite sets (tests, diagnostics) */
export function spriteSetCount(): number {
  return spriteCache.size;
}

/** head-and-shoulders portrait (front, idle) into a pixel buffer — used by avatars */
export function composePortrait(app: Appearance, accent: number): PixBuf {
  const col = characterColors(app, accent);
  const f: FrameDef = { view: 'front', torso: TF.down, legs: null, face: 'open', hx: 0, hy: 0, by: 0, ty: 0, props: [], clip: 20 };
  return composeFrame(app, f, false, col);
}
