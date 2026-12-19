#!/usr/bin/env node
/**
 * `npm run icons` — regenerate the app + tray icons (original pixel art, pure Node:
 * hand-written PNG encoder over node:zlib, no native deps).
 *
 *   resources/icon.png                 512x512  (32x32 art upscaled x16, nearest neighbour):
 *                                      window / notification icon, Windows .ico, Linux (512 is
 *                                      the largest hicolor theme size)
 *   resources/icon-1024.png            1024x1024 (x32): macOS only (electron-builder.yml
 *                                      mac.icon), so the .icns gets a sharp 512@2x (ic10)
 *   resources/tray/trayTemplate.png    16x16    macOS template (black on transparent)
 *   resources/tray/trayTemplate@2x.png 32x32
 *   resources/tray/tray.png            16x16    coloured (Windows / Linux)
 *   resources/tray/tray@2x.png         32x32
 *
 * Motif: a small office building at night with one glowing window and a teal roof beacon.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/* --------------------------------- PNG encoder --------------------------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** @param {Uint8Array} buf */
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {string} type @param {Uint8Array} data */
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** RGBA8 image -> PNG bytes. @param {Image} img */
function encodePng(img) {
  const { width, height, data } = img;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0))
  ]);
}

/* ------------------------------------ image ------------------------------------ */

class Image {
  /** @param {number} width @param {number} height */
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
  }
  /** @param {number} x @param {number} y @param {string | null} color '#rrggbb' | '#rrggbbaa' | null (clear) */
  set(x, y, color) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    if (color === null) {
      this.data.fill(0, i, i + 4);
      return;
    }
    const v = parseInt(color.slice(1), 16);
    const hasAlpha = color.length === 9;
    this.data[i] = (hasAlpha ? v >>> 24 : v >>> 16) & 0xff;
    this.data[i + 1] = (hasAlpha ? v >>> 16 : v >>> 8) & 0xff;
    this.data[i + 2] = (hasAlpha ? v >>> 8 : v) & 0xff;
    this.data[i + 3] = hasAlpha ? v & 0xff : 0xff;
  }
  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {string | null} color */
  rect(x, y, w, h, color) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.set(i, j, color);
  }
  /** nearest-neighbour upscale @param {number} k */
  scaled(k) {
    const out = new Image(this.width * k, this.height * k);
    for (let y = 0; y < out.height; y++) {
      for (let x = 0; x < out.width; x++) {
        const s = (Math.floor(y / k) * this.width + Math.floor(x / k)) * 4;
        out.data.set(this.data.subarray(s, s + 4), (y * out.width + x) * 4);
      }
    }
    return out;
  }
}

/* ----------------------------------- palette ----------------------------------- */

const C = {
  ink: '#1b1820',
  sky0: '#211b33',
  sky1: '#2a2241',
  sky2: '#352a4f',
  star: '#f2e9dc',
  starDim: '#8f86a8',
  moon: '#f6eedd',
  ground: '#3b2e2a',
  groundTop: '#5a4236',
  facade: '#c8744a',
  facadeShade: '#a35d3b',
  facadeLight: '#df8d5c',
  cornice: '#ecb07a',
  glass: '#2b3550',
  glassHi: '#3f4d73',
  glow: '#ffd23f',
  glowCore: '#fff4b8',
  glowHalo: '#f0a35f',
  teal: '#4ad6c4',
  tealDark: '#2a8f84',
  black: '#000000'
};

/* ---------------------------------- app icon ---------------------------------- */

function drawAppIcon() {
  const img = new Image(32, 32);
  // rounded-square night sky, 1px ink border, corner radius 3
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const dx = Math.max(0, 4 - x, x - 27);
      const dy = Math.max(0, 4 - y, y - 27);
      const d = Math.hypot(dx, dy);
      if (d > 3.6) continue;
      img.set(x, y, d > 2.6 || x === 0 || y === 0 || x === 31 || y === 31 ? C.ink : y < 9 ? C.sky0 : y < 17 ? C.sky1 : C.sky2);
    }
  }
  // stars + moon
  for (const [x, y, c] of /** @type {[number, number, string][]} */ ([
    [5, 5, C.star],
    [11, 3, C.starDim],
    [4, 13, C.starDim],
    [27, 12, C.star],
    [15, 4, C.star],
    [28, 18, C.starDim]
  ]))
    img.set(x, y, c);
  img.rect(24, 3, 3, 4, C.moon);
  img.rect(23, 4, 1, 2, C.moon);
  img.rect(25, 4, 2, 2, C.sky0); // crescent cut-out
  // ground
  img.rect(2, 27, 28, 3, C.ground);
  img.rect(2, 27, 28, 1, C.groundTop);
  img.rect(3, 30, 26, 1, C.ground);
  // roof beacon (antenna)
  img.rect(19, 4, 1, 4, C.ink);
  img.set(19, 3, C.teal);
  img.set(18, 3, C.tealDark);
  img.set(20, 3, C.tealDark);
  // building body with ink outline
  img.rect(7, 8, 18, 20, C.ink);
  img.rect(8, 9, 16, 18, C.facade);
  img.rect(22, 11, 2, 16, C.facadeShade);
  img.rect(8, 9, 16, 2, C.cornice);
  img.rect(8, 11, 16, 1, C.facadeShade);
  // windows: 3 columns x 3 rows
  const cols = [10, 14, 18];
  const rows = [13, 17, 21];
  for (const wy of rows) {
    for (const wx of cols) {
      img.rect(wx, wy, 3, 3, C.glass);
      img.set(wx, wy, C.glassHi);
    }
  }
  // the glowing window (middle row, right) with warm halo on the facade
  const gx = 18;
  const gy = 17;
  img.rect(gx - 1, gy - 1, 5, 5, C.glowHalo);
  img.rect(gx, gy, 3, 3, C.glow);
  img.set(gx + 1, gy + 1, C.glowCore);
  img.set(gx, gy, C.glowCore);
  // door
  img.rect(14, 24, 4, 3, C.ink);
  img.rect(15, 24, 2, 3, C.teal);
  img.set(16, 25, C.tealDark);
  return img;
}

/* ---------------------------------- tray icons ---------------------------------- */

/** @param {boolean} mono macOS template (black on transparent) */
function drawTray(mono) {
  const img = new Image(16, 16);
  const fill = mono ? C.black : C.facade;
  const edge = mono ? C.black : C.ink;
  // antenna + beacon
  img.rect(10, 1, 1, 2, edge);
  img.set(10, 0, mono ? C.black : C.teal);
  // body
  img.rect(3, 3, 10, 13, edge);
  img.rect(4, 4, 8, 11, fill);
  if (!mono) img.rect(4, 4, 8, 1, C.cornice);
  // windows (holes in the template), one lit
  const wins = [
    [5, 6],
    [9, 6],
    [5, 9],
    [9, 9]
  ];
  for (const [x, y] of wins) {
    const lit = x === 9 && y === 6;
    if (mono) img.rect(/** @type {number} */ (x), /** @type {number} */ (y), 2, 2, lit ? C.black : null);
    else img.rect(/** @type {number} */ (x), /** @type {number} */ (y), 2, 2, lit ? C.glow : C.glass);
  }
  // sparkle next to the lit window
  img.set(14, 4, mono ? C.black : C.glow);
  img.set(14, 6, mono ? C.black : C.glow);
  img.set(15, 5, mono ? C.black : C.glow);
  // door
  img.rect(7, 12, 2, 4, mono ? null : C.teal);
  return img;
}

/* ------------------------------------ write ------------------------------------ */

/** @param {string} rel @param {Image} img */
function write(rel, img) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, encodePng(img));
  console.log(`${rel}  ${img.width}x${img.height}`);
}

const icon = drawAppIcon();
write('resources/icon.png', icon.scaled(16));
write('resources/icon-1024.png', icon.scaled(32));
const mono = drawTray(true);
write('resources/tray/trayTemplate.png', mono);
write('resources/tray/trayTemplate@2x.png', mono.scaled(2));
const color = drawTray(false);
write('resources/tray/tray.png', color);
write('resources/tray/tray@2x.png', color.scaled(2));
