/** 3×5 pixel font for in-world text (TV, clock, signs). Drawn with fillRect at native px. */

const GLYPHS: Record<string, string> = {
  '0': '111101101101111',
  '1': '010110010010111',
  '2': '111001111100111',
  '3': '111001111001111',
  '4': '101101111001001',
  '5': '111100111001111',
  '6': '111100111101111',
  '7': '111001010010010',
  '8': '111101111101111',
  '9': '111101111001111',
  A: '010101111101101',
  B: '110101110101110',
  C: '011100100100011',
  D: '110101101101110',
  E: '111100110100111',
  F: '111100110100100',
  G: '011100101101011',
  H: '101101111101101',
  I: '111010010010111',
  J: '001001001101010',
  K: '101101110101101',
  L: '100100100100111',
  M: '101111111101101',
  N: '110101101101101',
  O: '010101101101010',
  P: '110101110100100',
  Q: '010101101110011',
  R: '110101110101101',
  S: '011100010001110',
  T: '111010010010010',
  U: '101101101101111',
  V: '101101101101010',
  W: '101101111111101',
  X: '101101010101101',
  Y: '101101010010010',
  Z: '111001010100111',
  '.': '000000000000010',
  ':': '000010000010000',
  '/': '001001010100100',
  '-': '000000111000000',
  '+': '000010111010000',
  '%': '101001010100101',
  '!': '010010010000010',
  '?': '111001010000010',
  ' ': '000000000000000',
  '×': '000101010101000',
  '#': '101111101111101'
};

export const FONT_H = 5;

export function textWidth(s: string): number {
  return s.length === 0 ? 0 : s.length * 4 - 1;
}

/** draw `s` (upper-cased) at native px with top-left (x, y) */
export function drawPixelText(g: CanvasRenderingContext2D, s: string, x: number, y: number, color: string): void {
  g.fillStyle = color;
  let cx = Math.round(x);
  const cy = Math.round(y);
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const glyph = GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS['?']!;
    for (let p = 0; p < 15; p++) {
      if (glyph.charCodeAt(p) === 49) g.fillRect(cx + (p % 3), cy + Math.floor(p / 3), 1, 1);
    }
    cx += 4;
  }
}

/** compact number: 1234 → "1.2K", 1_200_000 → "1.2M" */
export function compactNumber(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n < 1000) return String(Math.round(n));
  const units: [number, string][] = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K']
  ];
  for (const [v, u] of units) {
    if (n >= v) {
      const x = n / v;
      return (x >= 100 ? Math.round(x).toString() : x >= 10 ? x.toFixed(0) : x.toFixed(1)).replace(/\.0$/, '') + u;
    }
  }
  return String(n);
}
