/**
 * Character pixel art, authored as string pixel maps (16 px wide frames, 26 rows tall,
 * feet on row 25). Keys are recolourable slots resolved per appearance:
 *
 *   o outline   s/S skin/shade   h/H hair/shade   t/T shirt/shade   p/P pants/shade
 *   k/K shoes   e eyes  w white  m mouth  b blush  a/A accessory/shade  g lens glint
 *   l lanyard (project accent)  n badge  y/Y backpack  . transparent
 *
 * Every map is `[firstRow, rows]`; rows may be shorter than 16 chars (right side empty).
 * Side views face RIGHT (left is mirrored at bake time).
 */

export type PixMap = readonly [number, readonly string[]];

// ------------------------------------------------------------------ heads (front)

export const HEAD_FRONT: PixMap = [
  3,
  [
    '....oooooooo....',
    '...ossssssssso..',
    '..osssssssssso..',
    '..osssssssssSo..',
    '..osssssssssSo..',
    '..osssssssssSo..',
    '..osssssssssSo..',
    '..osssssssssSo..',
    '..osssssssssSo..',
    '...oSsssssSSo...',
    '....oooooooo....'
  ]
];

/** face overlays (front); eyes sit on rows 9-10 */
export const FACE_FRONT = {
  open: [9, ['.....e....e.....', '.....e....e.....', '....b..SS..b....']],
  blink: [9, ['................', '....ee....ee....', '....b..SS..b....']],
  happy: [9, ['.....e....e.....', '....e.e..e.e....', '....b..mm..b....']],
  lookL: [9, ['....e....e......', '....e....e......', '....b..SS..b....']],
  lookR: [9, ['......e....e....', '......e....e....', '....b..SS..b....']],
  lookDown: [9, ['................', '.....e....e.....', '....b..SS..b....']],
  talk: [9, ['.....e....e.....', '.....e....e.....', '....b..mm..b....', '.......mm.......']],
  worried: [8, ['....e......e....', '.....e....e.....', '.....e....e.....', '....b..mm..b....']],
  sleep: [9, ['................', '....ee....ee....', '....b.......b...']],
  up: [8, ['.....e....e.....', '.....e....e.....', '................', '....b..SS..b....']]
} satisfies Record<string, PixMap>;

export type FaceId = keyof typeof FACE_FRONT;

// ------------------------------------------------------------------ hair (front)

export const HAIR_FRONT = {
  short: [
    2,
    ['....oooooooo....', '...ohhhhhhhhho..', '..ohhhhhhhhhho..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhh.hhh.hHo..', '..oh........Ho..']
  ],
  long: [
    2,
    [
      '....oooooooo....',
      '...ohhhhhhhhho..',
      '..ohhhhhhhhhhho.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhh.hhHo.',
      '.ohhh......hHHo.',
      '.ohh.......hHHo.',
      '.ohh........HHo.',
      '.ohh........HHo.',
      '.ohh........HHo.',
      '.ohho......oHHo.',
      '.ohho......oHHo.',
      '..oho......ohHo.',
      '...o........oo..'
    ]
  ],
  bun: [
    0,
    [
      '......oooo......',
      '.....ohhhHo.....',
      '....ooohHooo....',
      '...ohhhhhhhho...',
      '..ohhhhhhhhhho..',
      '..ohhhhhhhhhHo..',
      '..ohhhhhhhhhHo..',
      '..oh.hh.hhh.Ho..',
      '..oh........Ho..'
    ]
  ],
  curly: [
    1,
    [
      '....oo.oo.oo....',
      '...ohhohhohho...',
      '..ohhhhhhhhhho..',
      '.ohhHhhhhhHhhHo.',
      '.ohhhhhHhhhhhHo.',
      '.ohHhhhhhhhHhHo.',
      '.ohhhh.hh.hhhHo.',
      '.ohho......ohHo.',
      '..oo........oo..'
    ]
  ],
  spiky: [
    0,
    [
      '.....o...o......',
      '..o.oho.oho.o...',
      '..ohohhohhhoho..',
      '..ohhhhhhhhhho..',
      '.ohhhhhhhhhhhHo.',
      '..ohhhhhhhhhHo..',
      '..ohhhhhhhhhHo..',
      '..oh.h.h.h.hHo..',
      '..oh........Ho..'
    ]
  ],
  bob: [
    2,
    [
      '....oooooooo....',
      '...ohhhhhhhhho..',
      '..ohhhhhhhhhhho.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhhhhhHo.',
      '.ohho......ohHo.',
      '.ohh........HHo.',
      '.ohh........HHo.',
      '.ohhh......hHHo.',
      '..ooo......ooo..'
    ]
  ],
  bald: [4, ['......LL........', '.....L..........']],
  ponytail: [
    2,
    [
      '....oooooooo....',
      '...ohhhhhhhhhoo.',
      '..ohhhhhhhhhhHho',
      '..ohhhhhhhhhHoHo',
      '..ohhhhhhhhhHoHo',
      '..ohh.hhhh.hHoHo',
      '..oh........HoHo',
      '..............oo'
    ]
  ]
} satisfies Record<string, PixMap>;

export const BEARD_FRONT: PixMap = [10, ['..oh........ho..', '..ohh.....hhho..', '..ohhh.mm.hhho..', '...ohhhhhhhho...', '....oooooooo....']];

// ------------------------------------------------------------------ accessories (front)

export const ACC_FRONT = {
  none: [0, []],
  glasses: [8, ['....aaa..aaa....', '....agaaaaga....', '....a.a..a.a....', '....aaa..aaa....']],
  shades: [9, ['...oAAAAAAAAo...', '....AgA..AgA....']],
  headphones: [1, ['....oooooooo....', '...oaAAAAAAao...', '..oa........ao..', '..o..........o..', '................', '................', '.oao........oao.', '.oaA........Aao.', '.oaA........Aao.', '.oao........oao.']],
  cap: [1, ['....oooooooo....', '...oaaaaaaaao...', '..oaaaagaaaaao..', '..oaaaaaaaaaAo..', '..oaaaaaaaaaAo..', '.oAAAAAAAAAAAAo.', '..oooooooooooo..']],
  beanie: [0, ['.......oo.......', '......oaao......', '....ooaaaaoo....', '...oaaaaaaaao...', '..oaaaaaaaaaAo..', '..oaaaaaaaaaAo..', '..oAAAAAAAAAAo..', '..oAAAAAAAAAAo..', '..oooooooooooo..']],
  bow: [1, ['..........o.o...', '.........oaoao..', '.........oaAao..', '..........o.o...']]
} satisfies Record<string, PixMap>;

// ------------------------------------------------------------------ torso / arms (front)

/** Front torso variants (rows 14..19 for standing; arms may reach anywhere). */
export const TORSO_FRONT = {
  down: [14, ['....otttttto....', '...otttttttto...', '..otTttttttTto..', '..otTttttttTto..', '..otTttttttTto..', '..osopppppposo..']],
  /** seated behind a desk, hands forward on the keyboard (two frames) */
  type0: [14, ['....otttttto....', '...otttttttto...', '..otttttttttto..', '..oTttttttttTo..', '...oTttttttTo...', '...osso..osso...', '....oo....oo....']],
  type1: [14, ['....otttttto....', '...otttttttto...', '..otttttttttto..', '..oTttttttttTo..', '...oTttttttTo...', '...osso..oSSo...', '....oo...ossso..']],
  type2: [14, ['....otttttto....', '...otttttttto...', '..otttttttttto..', '..oTttttttttTo..', '...oTttttttTo...', '..ossso..osso...', '..oSSo....oo....']],
  /** hands resting flat on the desk */
  rest: [14, ['....otttttto....', '...otttttttto...', '..otttttttttto..', '..oTttttttttTo..', '...oTttttttTo...', '...ossoooooso...', '....oo....oo....']],
  /** right hand on chin (thinking) */
  chin: [11, ['..........oso...', '..........oSso..', '..........otto..', '....ottttttto...', '...otttttttTo...', '..otttttttTto...', '..oTttttttTo....', '...oTttttto.....', '...osso..oo.....', '....oo..........']],
  raise0: [2, [
    '.............oo.',
    '............osso',
    '............osSo',
    '.............oto',
    '.............oto',
    '.............oto',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '....otttttttto..',
    '...ottttttttto..',
    '..otTttttttto...',
    '..otTttttttTo...',
    '..otTttttttTo...',
    '..osopppppppo...'
  ]],
  raise1: [2, [
    '............oo..',
    '...........osso.',
    '...........osSo.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '....otttttttto..',
    '...ottttttttto..',
    '..otTttttttto...',
    '..otTttttttTo...',
    '..otTttttttTo...',
    '..osopppppppo...'
  ]],
  /** seated raise (hand only reaches over the desk edge) */
  raiseSit0: [2, [
    '.............oo.',
    '............osso',
    '............osSo',
    '.............oto',
    '.............oto',
    '.............oto',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '....otttttttto..',
    '...ottttttttto..',
    '..otttttttttto..',
    '..oTttttttttTo..',
    '...oTttttttTo...',
    '...osso.........',
    '....oo..........'
  ]],
  raiseSit1: [2, [
    '............oo..',
    '...........osso.',
    '...........osSo.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '............oto.',
    '....otttttttto..',
    '...ottttttttto..',
    '..otttttttttto..',
    '..oTttttttttTo..',
    '...oTttttttTo...',
    '...osso.........',
    '....oo..........'
  ]],
  /** both arms up (celebrate / stretch) */
  cheer0: [6, [
    '.oso........oso.',
    '.oso........oso.',
    '.oto........oto.',
    '.oto........oto.',
    '.oto........oto.',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '...ootttttoo....',
    '...otttttttto...',
    '...otttttttto...',
    '...otTttttTto...',
    '...otTttttTto...',
    '...oopppppppo...'
  ]],
  cheer1: [4, [
    '..oso......oso..',
    '..oso......oso..',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '...ootttttoo....',
    '...otttttttto...',
    '...otttttttto...',
    '...otTttttTto...',
    '...otTttttTto...',
    '...oopppppppo...'
  ]],
  /** phone held at the right ear */
  phoneEar: [8, [
    '...........ooo..',
    '..........oaao..',
    '..........oAaso.',
    '..........oaaso.',
    '...........oSto.',
    '...........otto.',
    '....otttttttto..',
    '...otttttttTo...',
    '..otTttttttTo...',
    '..otTttttttTo...',
    '..otTttttttTo...',
    '..osopppppppo...'
  ]],
  phoneEarSit: [8, [
    '...........ooo..',
    '..........oaao..',
    '..........oAaso.',
    '..........oaaso.',
    '...........oSto.',
    '...........otto.',
    '....otttttttto..',
    '...otttttttTo...',
    '..otttttttttTo..',
    '..oTttttttttTo..',
    '...oTttttttTo...',
    '...osso.........',
    '....oo..........'
  ]],
  /** (WP8) seated small raise ("maybe waiting"): the hand only reaches ear height (two frames) */
  raiseHalf0: [8, [
    '.............oo.',
    '............osso',
    '............osSo',
    '.............oto',
    '............oto.',
    '............oto.',
    '....otttttttto..',
    '...ottttttttto..',
    '..otttttttttto..',
    '..oTttttttttTo..',
    '...oTttttttTo...',
    '...osso.........',
    '....oo..........'
  ]],
  raiseHalf1: [9, [
    '.............oo.',
    '............osso',
    '............osSo',
    '............oto.',
    '............oto.',
    '....otttttttto..',
    '...ottttttttto..',
    '..otttttttttto..',
    '..oTttttttttTo..',
    '...oTttttttTo...',
    '...osso.........',
    '....oo..........'
  ]],
  /** (WP8) standing small raise */
  raiseHalfStand0: [8, [
    '.............oo.',
    '............osso',
    '............osSo',
    '.............oto',
    '............oto.',
    '............oto.',
    '....otttttttto..',
    '...ottttttttto..',
    '..otTttttttto...',
    '..otTttttttTo...',
    '..otTttttttTo...',
    '..osopppppppo...'
  ]],
  raiseHalfStand1: [9, [
    '.............oo.',
    '............osso',
    '............osSo',
    '............oto.',
    '............oto.',
    '....otttttttto..',
    '...ottttttttto..',
    '..otTttttttto...',
    '..otTttttttTo...',
    '..otTttttttTo...',
    '..osopppppppo...'
  ]],
  /** (WP8) seated, both forearms up holding a document at chest height (PROP_FILE on top) */
  holdFileSit: [14, ['....otttttto....', '...otttttttto...', '..otttttttttto..', '..oTttttttttTo..', '..oTttttttttTo..', '...oTTTTTTTTo...', '....oooooooo....']],
  /** holding something with both hands in front of the chest */
  hold: [14, ['....otttttto....', '...otttttttto...', '..otTttttttTto..', '..otTossssoTto..', '..ottoSsssoTto..', '..oopppppppoo...']],
  /** mug in the right hand at chest height / at the mouth */
  mug: [14, ['....otttttto....', '...otttttttto...', '..otTttttttToo..', '..otTttttttoso..', '..otTttttttTSo..', '..osopppppppoo..']],
  sip: [10, [
    '.........occo...',
    '.........occCo..',
    '.........occCo..',
    '..........oso...',
    '....ottttttso...',
    '...otttttttTo...',
    '..otTttttttTo...',
    '..otTttttttTo...',
    '..otTttttttTo...',
    '..osopppppppo...'
  ]],
  /** both hands on the head (error / panic) */
  headHands: [5, [
    '................',
    '................',
    '.oso........oso.',
    '.oso........oso.',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '...ot......to...',
    '....otttttto....',
    '...otttttttto...',
    '..otttttttttto..',
    '..oTttttttttTo..',
    '...oTttttttTo...',
    '...osso..osso...',
    '....oo....oo....'
  ]],
  /** arms folded on the desk, head resting on them (sleep at desk) */
  sleepDesk: [16, ['....otttttto....', '...otttttttto...', '..otttttttttto..', '.oSssttttttsSso.', '.ooooooooooooo..']],
  /**
   * (WP10) stretching after a finished turn: both arms straight up, hands clasped above the head
   * (drawn in front of the head's sides); the torso leans back a little in the second frame
   */
  stretchUp: [0, [
    '......oooo......',
    '.....osssso.....',
    '....osSooSso....',
    '...oso....oso...',
    '...oso....oso...',
    '..oso......oso..',
    '..oso......oso..',
    '..oso......oso..',
    '..oso......oso..',
    '..oto......oto..',
    '..oto......oto..',
    '..oto......oto..',
    '..ott......tto..',
    '..ott......tto..',
    '...otttttttto...',
    '...otttttttto...',
    '...otttttttto...',
    '...otTttttTto...',
    '...otTttttTto...',
    '...oopppppppo...'
  ]],
  /** (WP10) seated put-down: forearms reach forward and down onto the desk */
  putDownSit: [14, ['....otttttto....', '...otttttttto...', '..otttttttttto..', '..oTttttttttTo..', '...oTttttttTo...', '....osssssso....', '....oSssssSo....']],
  /** talking with a hand gesture */
  gesture0: [14, ['....otttttto....', '...otttttttto...', '..otTttttttToo..', '..otTttttttToso.', '..otTttttttTo.o.', '..osopppppppo...']],
  gesture1: [13, ['............oo..', '....otttttto.oso', '...otttttttTooo.', '..otTttttttTo...', '..otTttttttTo...', '..otTttttttTo...', '..osopppppppo...']]
} satisfies Record<string, PixMap>;

export type TorsoFrontId = keyof typeof TORSO_FRONT;

// ------------------------------------------------------------------ legs (front)

export const LEGS_FRONT = {
  stand: [20, ['....oppppppo....', '....oppPPppo....', '....oppooppo....', '....oppooppo....', '...okkkookkko...', '...oooo..oooo...']],
  walkA: [20, ['....oppppppo....', '....oppPPppo....', '....oppooppo....', '...okkkooppo....', '...oooookkko....', '........oooo....']],
  walkC: [20, ['....oppppppo....', '....oppPPppo....', '....oppooppo....', '....oppookkko...', '....okkkoooo....', '....oooo........']],
  /** seated, legs towards the viewer (stool, sofa, beanbag) — body shifted down 4 */
  sit: [23, ['...oppppppppo...', '...opPppppPpo...', '...okkko.okkko..']]
} satisfies Record<string, PixMap>;

// ------------------------------------------------------------------ back view

/** back of the head: skin silhouette (hair is derived from the front silhouette) */
export const HEAD_BACK: PixMap = [
  3,
  [
    '....oooooooo....',
    '...ossssssssso..',
    '..osssssssssso..',
    '..osssssssssSo..',
    '..osssssssssSo..',
    '..osssssssssSo..',
    '.osssssssssssSo.',
    '.osssssssssssSo.',
    '..osssssssssSo..',
    '...oSsssssSSo...',
    '....oooooooo....'
  ]
];

/** hair from behind; '.' keeps skin (neck / ears) */
export const HAIR_BACK = {
  short: [2, ['....oooooooo....', '...ohhhhhhhhho..', '..ohhhhhhhhhho..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohHhhhhhhhHo..', '...ohHhhhhHHo...']],
  long: [
    2,
    [
      '....oooooooo....',
      '...ohhhhhhhhho..',
      '..ohhhhhhhhhhho.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhhhhhHo.',
      '.ohhhhhhhhhhHHo.',
      '.ohhhhhhhhhhHHo.',
      '.ohhhhhhhhhhHHo.',
      '..ohhhhhhhhHHo..',
      '..oohhhhhhHHoo..',
      '....oooooooo....'
    ]
  ],
  bun: [0, ['......oooo......', '.....ohhhHo.....', '....oohhhHoo....', '...ohhhhhhhho...', '..ohhhhhhhhhho..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohHhhhhhhhHo..', '...ohHhhhhHHo...']],
  curly: [1, ['....oo.oo.oo....', '...ohhohhohho...', '..ohhhhhhhhhho..', '.ohhHhhhhhHhhHo.', '.ohhhhhHhhhhhHo.', '.ohHhhhhhhhHhHo.', '.ohhhhHhhhhhhHo.', '.ohhHhhhhhHhhHo.', '.ohhhhhhHhhhhHo.', '..ohHhhhhhhHHo..', '...oohhhhhHoo...']],
  spiky: [0, ['.....o...o......', '..o.oho.oho.o...', '..ohohhohhhoho..', '..ohhhhhhhhhho..', '.ohhhhhhhhhhhHo.', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohHhhhhhhhHo..', '...ohHhhhhHHo...']],
  bob: [2, ['....oooooooo....', '...ohhhhhhhhho..', '..ohhhhhhhhhhho.', '.ohhhhhhhhhhhHo.', '.ohhhhhhhhhhhHo.', '.ohhhhhhhhhhhHo.', '.ohhhhhhhhhhhHo.', '.ohhhhhhhhhhhHo.', '.ohhhhhhhhhhhHo.', '.ohhhhhhhhhhHHo.', '..oooooooooooo..']],
  bald: [4, ['......LL........']],
  ponytail: [
    2,
    [
      '....oooooooo....',
      '...ohhhhhhhhho..',
      '..ohhhhhhhhhho..',
      '..ohhhhhhhhhHo..',
      '..ohhhhhhhhhHo..',
      '..ohhhhaahhhHo..',
      '..ohhhohhohhHo..',
      '..ohhhohhohhHo..',
      '..ohHhohhoHhHo..',
      '...ohhohhoHHo...',
      '......ohho......',
      '......ohHo......',
      '.......oo.......'
    ]
  ]
} satisfies Record<string, PixMap>;

export const TORSO_BACK = {
  down: [14, ['....otttttto....', '...otttttttto...', '..otTttttttTto..', '..otTttttttTto..', '..otTttttttTto..', '..osopppppposo..']],
  /** seated at a desk, elbows out, typing */
  type0: [14, ['....otttttto....', '...otttttttto...', '.ootttttttttoo..', 'oSttttttttttSto.', '.ootTttttttToo..', '...otTTTTTTto...']],
  type1: [14, ['....otttttto....', '...otttttttto...', '..otttttttttoo..', '.oStttttttttSto.', '..ootTtttttToo..', '...otTTTTTTto...']],
  type2: [14, ['....otttttto....', '...otttttttto...', '.ootttttttttto..', 'oSttttttttttSo..', '.ootTttttttTo...', '...otTTTTTTto...']],
  rest: [14, ['....otttttto....', '...otttttttto...', '..otttttttttto..', '.oStttttttttSo..', '..ootTttttToo...', '...otTTTTTTto...']],
  chin: [11, ['..........oso...', '..........oto...', '..........oto...', '....ottttttto...', '...otttttttto...', '..otttttttttto..', '.oStttttttttTo..', '..ootTttttTto...', '...otTTTTTTto...']],
  raise0: [5, ['............oso.', '............oso.', '............oto.', '............oto.', '............oto.', '............oto.', '............oto.', '............oto.', '............oto.', '....otttttttto..', '...ottttttttto..', '..otTttttttto...', '..otTttttttTo...', '..otTttttttTo...', '..osopppppppo...']],
  raise1: [5, ['.............oso', '.............oso', '............oto.', '............oto.', '............oto.', '............oto.', '............oto.', '............oto.', '............oto.', '....otttttttto..', '...ottttttttto..', '..otTttttttto...', '..otTttttttTo...', '..otTttttttTo...', '..osopppppppo...']],
  cheer0: TORSO_FRONT.cheer0,
  cheer1: TORSO_FRONT.cheer1,
  phoneEar: [8, ['................', '................', '...........osso.', '...........osso.', '...........oSto.', '...........otto.', '....otttttttto..', '...otttttttTo...', '..otTttttttTo...', '..otTttttttTo...', '..otTttttttTo...', '..osopppppppo...']],
  headHands: [5, ['................', '................', '.oso........oso.', '.oso........oso.', '..oto......oto..', '..oto......oto..', '..oto......oto..', '..oto......oto..', '...ot......to...', '....otttttto....', '...otttttttto...', '..otttttttttto..', '..oTttttttttTo..', '...oTttttttTo...', '...otTTTTTTto...']],
  sleepDesk: [17, ['....otttttto....', '...otttttttto...', '.oSttttttttttSo.', '.ooooooooooooooo']],
  sip: [10, ['................', '................', '................', '..........oso...', '....ottttttso...', '...otttttttTo...', '..otTttttttTo...', '..otTttttttTo...', '..otTttttttTo...', '..osopppppppo...']],
  hold: [14, ['....otttttto....', '...otttttttto...', '..otTttttttTto..', '..otTttttttTto..', '..otTttttttTto..', '..oopppppppoo...']],
  stretchUp: TORSO_FRONT.stretchUp
} satisfies Record<string, PixMap>;

export type TorsoBackId = keyof typeof TORSO_BACK;

// ------------------------------------------------------------------ side view (facing right)

export const HEAD_SIDE: PixMap = [
  3,
  [
    '....ooooooo.....',
    '...osssssssoo...',
    '..osssssssssso..',
    '..osssssssssso..',
    '..osssssssssso..',
    '..osssssssssso..',
    '..ossssssssssso.',
    '..osssssssssso..',
    '..osssssssssso..',
    '...oSsssssSso...',
    '....ooooooo.....'
  ]
];

export const FACE_SIDE = {
  open: [9, ['..........e.....', '..........e.....', '.........b..S...']],
  blink: [9, ['................', '.........ee.....', '.........b..S...']],
  happy: [9, ['..........e.....', '.........e.e....', '.........b.mm...']],
  talk: [9, ['..........e.....', '..........e.....', '.........b.mm...', '............m...']],
  sleep: [9, ['................', '.........ee.....', '.........b......']],
  worried: [8, ['.........e......', '..........e.....', '..........e.....', '.........b.mm...']],
  lookDown: [9, ['................', '..........e.....', '.........b..S...']],
  up: [8, ['..........e.....', '..........e.....', '................', '.........b..S...']],
  lookL: [9, ['..........e.....', '..........e.....', '.........b..S...']],
  lookR: [9, ['..........e.....', '..........e.....', '.........b..S...']]
} satisfies Record<FaceId, PixMap>;

export const HAIR_SIDE = {
  short: [2, ['....ooooooo.....', '...ohhhhhhhoo...', '..ohhhhhhhhhho..', '..ohhhhhhhhhhho.', '..ohhhhhhhhhh.o.', '..ohhhhhh.h....', '..ohhhhhs.......', '..ohhhhSs.......', '..ohhhho........', '...ohhho........']],
  long: [2, ['....ooooooo.....', '...ohhhhhhhoo...', '..ohhhhhhhhhho..', '.ohhhhhhhhhhhho.', '.ohhhhhhhhhh..o.', '.ohhhhhhh.h.....', '.ohhhhhhs.......', '.ohhhhhSs.......', '.ohhhhhho.......', '.ohhhhhho.......', '.ohhhhhho.......', '.ohHhhhho.......', '..ohHHHo........', '...oooo.........']],
  bun: [0, ['...oooo.........', '..ohhhHo........', '..ohhhHoooo.....', '...oohhhhhhoo...', '..ohhhhhhhhhho..', '..ohhhhhhhhhhho.', '..ohhhhhhhhhh.o.', '..ohhhhhh.h.....', '..ohhhhhs.......', '..ohhhhSs.......', '..ohhhho........', '...ohho.........']],
  curly: [1, ['....oo.oo.o.....', '...ohhohhohho...', '..ohhhhhhhhhho..', '.ohhHhhhhhHhhho.', '.ohhhhhHhhhhh.o.', '.ohHhhhhhh.h....', '.ohhhhhhs.......', '.ohhHhhSs.......', '.ohhhhho........', '..ohhho.........', '...ooo..........']],
  spiky: [0, ['....o...o.......', '...oho.oho.o....', '..ohhhohhhoho...', '..ohhhhhhhhhhoo.', '.ohhhhhhhhhhhho.', '..ohhhhhhhhhh.o.', '..ohhhhhh.h.....', '..ohhhhhs.......', '..ohhhhSs.......', '..ohhhho........', '...ohhho........']],
  bob: [2, ['....ooooooo.....', '...ohhhhhhhoo...', '..ohhhhhhhhhho..', '.ohhhhhhhhhhhho.', '.ohhhhhhhhhhh.o.', '.ohhhhhhhh......', '.ohhhhhhs.......', '.ohhhhhSs.......', '.ohhhhhho.......', '.ohhhhhho.......', '..oooooo........']],
  bald: [4, ['.....LL.........', '....L...........']],
  ponytail: [2, ['....ooooooo.....', '...ohhhhhhhoo...', '..ohhhhhhhhhho..', '.oohhhhhhhhhhho.', 'ohaohhhhhhhh.o..', 'ohHohhhhh.h.....', 'ohHohhhhs.......', 'ohHohhhSs.......', '.ohoohhho.......', '.oho.ohho.......', '..o.............']]
} satisfies Record<string, PixMap>;

export const BEARD_SIDE: PixMap = [10, ['........h.......', '.......hhh.hho..', '.......ohhhhho..', '........ooooo...']];

export const ACC_SIDE = {
  none: [0, []],
  glasses: [8, ['.........aaao...', '.....aaaa.ga....', '..........a.....']],
  shades: [9, ['.....aaaaAAAo...', '.........AgA....']],
  headphones: [2, ['....oooooo......', '...oaAAAAao.....', '..oa......o.....', '..o.............', '................', '................', '.....oaao.......', '.....oaAo.......', '.....oaAo.......', '.....oaao.......']],
  cap: [1, ['....ooooooo.....', '...oaaaaaaaoo...', '..oaaaaagaaaao..', '..oaaaaaaaaaaoo.', '..oaaaaaaaaaaaao', '..oAAAAAAAAAAAAo', '..oooooooooooooo']],
  beanie: [0, ['......oo........', '.....oaao.......', '...ooaaaaoo.....', '..oaaaaaaaaao...', '..oaaaaaaaaaao..', '..oaaaaaaaaaaao.', '..oAAAAAAAAAAAo.', '..oAAAAAAAAAAAo.', '..ooooooooooooo.']],
  bow: [1, ['..o.o...........', '.oaoao..........', '.oaAao..........', '..o.o...........']]
} satisfies Record<string, PixMap>;

export const TORSO_SIDE = {
  down: [14, ['.....otttto.....', '....otttttto....', '....ottTtto.....', '....ottTtto.....', '....ottsSto.....', '.....oppppo.....']],
  swingA: [14, ['.....otttto.....', '....otttttto....', '....otttTTo.....', '....otttTtTo....', '....otttosSo....', '.....oppppoo....']],
  swingB: [14, ['.....otttto.....', '....otttttto....', '...oTTtttto.....', '...oTtTtttto....', '...oSsotttto....', '....oopppppo....']],
  hold: [14, ['.....otttto.....', '....otttttto....', '....otttTTToo...', '....ottttTTsso..', '....otttttooo...', '.....oppppo.....']],
  reach: [14, ['.....otttto.....', '....otttttto....', '....otttTTTTTooo', '....ottttTTTTsso', '....otttttoooooo', '.....oppppo.....']],
  sip: [10, ['..........oooo..', '..........occo..', '..........oCco..', '...........oso..', '.....ottttoso...', '....otttttTo....', '....otttTTo.....', '....ottttto.....', '....ottttto.....', '.....oppppo.....']],
  gesture: [12, ['............oo..', '...........oso..', '.....otttto.oo..', '....ottttttTo...', '....otttttto....', '....ottttto.....', '....otttttto....', '.....oppppo.....']]
} satisfies Record<string, PixMap>;

export type TorsoSideId = keyof typeof TORSO_SIDE;

export const LEGS_SIDE = {
  stand: [20, ['.....oppppo.....', '.....oppPpo.....', '.....oppPpo.....', '.....oppPpo.....', '.....okkkkko....', '.....oooooo.....']],
  walkA: [20, ['.....oppppo.....', '....opppPPpo....', '...oppo.oPpo....', '...opo...oppo...', '..okkko..okkkko.', '..oooo...oooooo.']],
  walkB: [20, ['.....oppppo.....', '.....oppPpo.....', '.....oppPpo.....', '.....opPPpo.....', '.....okkkkko....', '.....oooooo.....']],
  walkC: [20, ['.....oppppo.....', '....oPpppppo....', '....oPpo.oppo...', '...okkko..oppo..', '...oooo..okkkko.', '.........oooooo.']]
} satisfies Record<string, PixMap>;

// ------------------------------------------------------------------ intern gear

export const INTERN_FRONT: PixMap = [14, ['....oyl..ly.....', '....y.l..l.y....', '....Y..ll..Y....', '.......nn.......', '.......nn.......']];
export const INTERN_BACK: PixMap = [14, ['....oyyyyyyo....', '...oyyyyyyyyo...', '...oyYYYYYYyo...', '...oyyyyyyyyo...', '...oYyyyyyyYo...', '....oooooooo....']];
export const INTERN_SIDE: PixMap = [14, ['..oyyo..........', '.oyyyyo.........', '.oyYYyo...l.....', '.oyyyyo...n.....', '.oYyyYo.........', '..oooo..........']];

// ------------------------------------------------------------------ hand-held props

export const PROP_PHONE_HOLD: PixMap = [16, ['......oooo......', '......oDDo......', '......oDDo......']];
export const PROP_PAPER_FRONT: PixMap = [15, ['.....owwwwo.....', '.....owXXwo.....', '.....owwwwo.....', '.....owXXwo.....', '.....oooooo.....']];
export const PROP_PAPER_SIDE: PixMap = [12, ['............ooo.', '...........owwwo', '...........owXwo', '...........owwwo', '...........owXwo', '...........ooooo']];
export const PROP_MUG_SIDE: PixMap = [16, ['..........occo..', '..........oCco..', '...........oo...']];
/** (WP12) a paperback on a break, held up to read: we see its wine-red cover and cream label */
export const PROP_NOVEL: PixMap = [15, ['....oooooooo....', '....ommmmmmo....', '....omccccmo....', '....ommmmmmo....', '....oooooooo....']];
export const PROP_BOOK_FRONT: PixMap = [15, ['....oaaaaaao....', '....oawwwwAo....', '....oawXXwAo....', '....oaaaaaao....']];
/**
 * (WP12) a tablet held at chest height, screen to the character: we see its grey back with the
 * teal camera dot — work, not the white pages of a book or the red cover of a novel
 */
export const PROP_TABLET: PixMap = [15, ['...oooooooooo...', '...ovvvvvvvvo...', '...ovvvvvvDvo...', '...ovvvvvvvvo...', '...oVVVVVVVVo...', '...oooooooooo...']];
/** laptop on the lap, lid facing the character (we see its back) */
export const PROP_LAPTOP_LAP: PixMap = [20, ['....oooooooo....', '....ovvvvvvo....', '....ovvlvvVo....', '...oooooooooo...', '...oVVVVVVVVo...', '....oooooooo....']];
/**
 * (WP8) a finished piece of work ("delivery"): a white sheet in a teal folder, held with both
 * hands in front of the chest (hands = the skin pixels at the sides).
 */
export const PROP_FILE: PixMap = [13, ['.....oooooo.....', '....owwwwwwo....', '....owXXXXwo....', '....owwwwwwo....', '...ooffffffoo...', '..osoffFFffoso..', '..oSoffffffoSo..', '...oooooooooo...']];
