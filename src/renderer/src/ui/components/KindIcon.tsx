/**
 * (WP10) The deliverable's type icon (docs/OFFICE.md §2.3), shared by the main window and the
 * widget: the same object as on the desk, in the same colours — sheet a green folder, document a
 * blue page, slides an orange board, image a picture frame, code a grey-purple folder, a text
 * answer an off-white sticky note with a blue pin. The note is never yellow: amber only means
 * "waiting for you".
 *
 * Pixel art on a 12 × 12 grid as an SVG (crisp at any size); colours mirror the engine's desk
 * objects (engine/render/deskItems.ts `DELIVERY_COLORS`). No stylesheet needed.
 */
import { memo } from 'react';
import type { DeliveryKind } from '@shared/delivery';

/** [main, dark, light] — keep in step with the desk objects */
export const KIND_COLORS: Readonly<Record<DeliveryKind, readonly [string, string, string]>> = {
  sheet: ['#5fae6e', '#3f8150', '#a6dcae'],
  doc: ['#5f8fd6', '#3d68a8', '#b9d2f6'],
  slides: ['#e08a5e', '#b0603d', '#f4c1a1'],
  image: ['#a98a6a', '#7c6249', '#d9c8b2'],
  code: ['#8a7fa8', '#635a80', '#c4bcd9'],
  note: ['#f3ecdd', '#d6ccb6', '#ffffff']
};

const INK = '#2a2230';
const PAPER = '#fbf8f1';
const PIN = '#6ea8ff';
const PIN_DARK = '#3d68a8';
const SKY = '#b9d2f6';
const HILL = '#5fae6e';
const HILL_DARK = '#3f8150';
const SUN = '#fff3d6';

const FOLDER = [
  '............',
  '.oooo.......',
  'odddooooooo.',
  'odwwwwwwwwdo',
  'odwgwgwgwwdo',
  'ommmmmmmmmmo',
  'omllmmmmmmmo',
  'ommmmmmmmmmo',
  'ommmmmmmmmmo',
  'ommmmmmmmmmo',
  'oooooooooooo',
  '............'
];

const CODE_FOLDER = FOLDER.map((r, i) => (i === 4 ? 'odwwwwwwwwdo' : r));

const GRIDS: Record<DeliveryKind, readonly string[]> = {
  sheet: FOLDER,
  code: CODE_FOLDER,
  doc: [
    '.ooooooo....',
    '.ommmmmoo...',
    '.ommmmmolo..',
    '.ommmmmoooo.',
    '.ommmmmmmmo.',
    '.omllllllmo.',
    '.ommmmmmmmo.',
    '.omllllllmo.',
    '.ommmmmmmmo.',
    '.omllllmmmo.',
    '.ommmmmmmmo.',
    '.oooooooooo.'
  ],
  slides: [
    '............',
    'oooooooooooo',
    'ommmmmmmmmmo',
    'omwwwwwwwwmo',
    'omwwwwwwdwmo',
    'omwwwwdwdwmo',
    'omwwdwdwdwmo',
    'omwwwwwwwwmo',
    'ommmmmmmmmmo',
    'oooooooooooo',
    '.....od.....',
    '....oooo....'
  ],
  image: [
    '............',
    'oooooooooooo',
    'ommmmmmmmmmo',
    'omsssssssumo',
    'omssssssssmo',
    'omssssgsssmo',
    'omsssgggssmo',
    'omsgggggggmo',
    'omgggggGGgmo',
    'ommmmmmmmmmo',
    'oooooooooooo',
    '............'
  ],
  note: [
    '.....pp.....',
    '....pPPp....',
    '.ooooppoooo.',
    '.ommmmmmmmo.',
    '.omddddddmo.',
    '.ommmmmmmmo.',
    '.omdddddmmo.',
    '.ommmmmmmmo.',
    '.omddddmmmo.',
    '.ommmmmmmdo.',
    '.ommmmmmddo.',
    '.oooooooooo.'
  ]
};

function colorOf(kind: DeliveryKind, ch: string): string | null {
  const [m, d, l] = KIND_COLORS[kind];
  switch (ch) {
    case 'o':
      return INK;
    case 'm':
      return m;
    case 'd':
      return d;
    case 'l':
      return l;
    case 'w':
      return PAPER;
    case 'g':
      return kind === 'image' ? HILL : d;
    case 'G':
      return HILL_DARK;
    case 's':
      return SKY;
    case 'u':
      return SUN;
    case 'p':
      return PIN;
    case 'P':
      return PIN_DARK;
    default:
      return null;
  }
}

/** run-length rects per row: few DOM nodes, crisp edges */
function rectsOf(kind: DeliveryKind): { x: number; y: number; w: number; fill: string }[] {
  const out: { x: number; y: number; w: number; fill: string }[] = [];
  GRIDS[kind].forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const fill = colorOf(kind, row[x] ?? '.');
      let w = 1;
      while (x + w < row.length && colorOf(kind, row[x + w] ?? '.') === fill) w++;
      if (fill) out.push({ x, y, w, fill });
      x += w;
    }
  });
  return out;
}

const RECTS: Record<DeliveryKind, { x: number; y: number; w: number; fill: string }[]> = {
  sheet: rectsOf('sheet'),
  doc: rectsOf('doc'),
  slides: rectsOf('slides'),
  image: rectsOf('image'),
  code: rectsOf('code'),
  note: rectsOf('note')
};

export interface KindIconProps {
  kind: DeliveryKind;
  /** CSS px (a multiple of 12 is pixel-perfect) */
  size?: number;
  /** accessible name; omitted = decorative */
  label?: string;
  /** files in the delivery: "×3" next to the icon when > 1 */
  count?: number;
  className?: string;
}

export const KindIcon = memo(function KindIcon({ kind, size = 24, label, count, className }: KindIconProps): React.JSX.Element {
  const svg = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      shapeRendering="crispEdges"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ display: 'block', flex: 'none' }}
    >
      {RECTS[kind].map((r) => (
        <rect key={`${r.x}.${r.y}`} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />
      ))}
    </svg>
  );
  return (
    <span
      className={`ao-kind-icon kind-${kind}${className ? ` ${className}` : ''}`}
      data-kind={kind}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'flex-end', flex: 'none', lineHeight: 1 }}
    >
      {svg}
      {count !== undefined && count > 1 ? (
        <span
          className="ao-kind-count"
          style={{
            marginLeft: 1,
            font: `700 ${Math.max(9, Math.round(size * 0.42))}px/1 var(--font-ui, system-ui)`,
            color: 'inherit',
            letterSpacing: 0
          }}
        >
          ×{count}
        </span>
      ) : null}
    </span>
  );
});
