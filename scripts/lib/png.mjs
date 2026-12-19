/**
 * Minimal PNG codec + pixel diff for the visual baseline (scripts/visual-baseline.mjs), with no
 * dependency beyond node:zlib. Decodes what browsers write for screenshots: 8-bit greyscale,
 * RGB, RGBA (with or without alpha), non-interlaced, every filter type. Encodes RGBA, filter 0.
 */
import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** @param {Buffer} buf */
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * @typedef {{ width: number; height: number; data: Uint8Array }} Image  RGBA, 4 bytes per pixel
 */

/** @param {Buffer} png @returns {Image} */
export function decodePng(png) {
  if (png.length < 8 || !png.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let color = 0;
  let interlace = 0;
  /** @type {Buffer[]} */
  const idat = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('latin1', off + 4, off + 8);
    const body = png.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8] ?? 0;
      color = body[9] ?? 0;
      interlace = body[12] ?? 0;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
  }
  const channels = color === 0 ? 1 : color === 2 ? 3 : color === 4 ? 2 : color === 6 ? 4 : undefined;
  if (depth !== 8 || channels === undefined || interlace !== 0) {
    throw new Error(`unsupported PNG (bit depth ${depth}, colour type ${color}, interlace ${interlace})`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? (rows[dst + x - channels] ?? 0) : 0;
      const b = y > 0 ? (rows[dst - stride + x] ?? 0) : 0;
      const c = x >= channels && y > 0 ? (rows[dst - stride + x - channels] ?? 0) : 0;
      let v = raw[src + x] ?? 0;
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`bad PNG filter ${filter}`);
      rows[dst + x] = v & 0xff;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    const o = i * 4;
    if (channels === 1 || channels === 2) {
      data[o] = data[o + 1] = data[o + 2] = rows[j] ?? 0;
      data[o + 3] = channels === 2 ? (rows[j + 1] ?? 0) : 255;
    } else {
      data[o] = rows[j] ?? 0;
      data[o + 1] = rows[j + 1] ?? 0;
      data[o + 2] = rows[j + 2] ?? 0;
      data[o + 3] = channels === 4 ? (rows[j + 3] ?? 0) : 255;
    }
  }
  return { width, height, data };
}

/** @param {string} type @param {Buffer} body */
function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** @param {Image} img @returns {Buffer} */
export function encodePng(img) {
  const { width, height, data } = img;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Compare two images pixel by pixel. A pixel differs when any channel differs by more than
 * `tolerance` (0 = exact). Returns the count, the bounding box of the differences and a diff
 * picture: the expected image faded to grey, differing pixels in red. Different sizes: every
 * pixel counts as different and the diff is null.
 * @param {Image} expected @param {Image} actual @param {number} [tolerance]
 * @returns {{ differing: number; total: number; box: [number, number, number, number] | null; sizeMismatch: boolean; diff: Image | null }}
 */
export function diffImages(expected, actual, tolerance = 0) {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    const total = Math.max(expected.width * expected.height, actual.width * actual.height);
    return { differing: total, total, box: null, sizeMismatch: true, diff: null };
  }
  const { width, height } = expected;
  const out = new Uint8Array(width * height * 4);
  let differing = 0;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let d = 0;
      for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs((expected.data[o + k] ?? 0) - (actual.data[o + k] ?? 0)));
      if (d > tolerance) {
        differing++;
        out[o] = 255;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 255;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      } else {
        const e = expected.data;
        const g = Math.round(0.3 * (e[o] ?? 0) + 0.59 * (e[o + 1] ?? 0) + 0.11 * (e[o + 2] ?? 0));
        const v = 160 + Math.round(g * 0.37);
        out[o] = out[o + 1] = out[o + 2] = v;
        out[o + 3] = 255;
      }
    }
  }
  return {
    differing,
    total: width * height,
    box: differing ? [x0, y0, x1 - x0 + 1, y1 - y0 + 1] : null,
    sizeMismatch: false,
    diff: { width, height, data: out }
  };
}
