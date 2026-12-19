import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodePng, diffImages, encodePng } from '../../../scripts/lib/png.mjs';

/* (v0.3.0) scripts/visual-baseline.mjs: its PNG codec and pixel diff */

function image(w: number, h: number, fill: (x: number, y: number) => [number, number, number, number]): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(fill(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
}

/** a hand-made RGB PNG whose rows use the given filters (the codec must undo every one) */
function rgbPng(w: number, h: number, rows: number[][], filters: number[]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer): number => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, body: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(tb));
    return Buffer.concat([len, tb, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = w * 3;
  const raw: number[] = [];
  for (let y = 0; y < h; y++) {
    const f = filters[y]!;
    raw.push(f);
    for (let x = 0; x < stride; x++) {
      const cur = rows[y]![x]!;
      const a = x >= 3 ? rows[y]![x - 3]! : 0;
      const b = y > 0 ? rows[y - 1]![x]! : 0;
      const c = x >= 3 && y > 0 ? rows[y - 1]![x - 3]! : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      raw.push((cur - pred) & 0xff);
    }
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))]);
}

describe('png codec', () => {
  it('encode → decode gives the same pixels', () => {
    const img = image(7, 5, (x, y) => [x * 30, y * 50, (x * y) % 256, x === 3 ? 128 : 255]);
    const back = decodePng(encodePng(img));
    expect(back.width).toBe(7);
    expect(back.height).toBe(5);
    expect(Buffer.from(back.data).equals(Buffer.from(img.data))).toBe(true);
  });

  it('decodes RGB rows written with each of the five filters', () => {
    const w = 3;
    const rows = [
      [10, 20, 30, 40, 50, 60, 70, 80, 90],
      [200, 10, 5, 0, 255, 128, 1, 2, 3],
      [9, 9, 9, 250, 240, 230, 100, 110, 120],
      [0, 0, 0, 255, 255, 255, 17, 34, 51],
      [5, 6, 7, 8, 9, 10, 11, 12, 13]
    ];
    const img = decodePng(rgbPng(w, rows.length, rows, [0, 1, 2, 3, 4]));
    for (let y = 0; y < rows.length; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        expect([...img.data.subarray(o, o + 4)]).toEqual([rows[y]![x * 3], rows[y]![x * 3 + 1], rows[y]![x * 3 + 2], 255]);
      }
    }
  });

  it('refuses what it cannot read', () => {
    expect(() => decodePng(Buffer.from('not a png'))).toThrow(/not a PNG/);
  });
});

describe('diffImages', () => {
  const base = image(4, 3, () => [100, 100, 100, 255]);

  it('identical pictures: nothing differs, no box', () => {
    const d = diffImages(base, image(4, 3, () => [100, 100, 100, 255]));
    expect(d).toMatchObject({ differing: 0, total: 12, box: null, sizeMismatch: false });
  });

  it('counts the changed pixels, boxes them and marks them red in the diff', () => {
    const changed = image(4, 3, (x, y) => (x >= 1 && x <= 2 && y === 2 ? [100, 101, 100, 255] : [100, 100, 100, 255]));
    const d = diffImages(base, changed);
    expect(d.differing).toBe(2);
    expect(d.box).toEqual([1, 2, 2, 1]);
    const o = (2 * 4 + 1) * 4;
    expect([...d.diff!.data.subarray(o, o + 4)]).toEqual([255, 0, 0, 255]);
    // a tolerance lets a 1-level change pass
    expect(diffImages(base, changed, 1).differing).toBe(0);
  });

  it('a different size is a change of every pixel', () => {
    const d = diffImages(base, image(5, 3, () => [100, 100, 100, 255]));
    expect(d).toMatchObject({ differing: 15, sizeMismatch: true, diff: null });
  });
});
