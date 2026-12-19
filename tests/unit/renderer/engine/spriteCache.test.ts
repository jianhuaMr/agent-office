import { afterEach, describe, expect, it, vi } from 'vitest';
import { appearanceFor } from '../../../../src/renderer/src/engine/core/appearance';
import { SPRITE_SETS_MAX, spriteSetCount, spritesFor } from '../../../../src/renderer/src/engine/render/characters';
import { PixBuf } from '../../../../src/renderer/src/engine/render/pixbuf';

/*
 * (v0.3.0) People come and go all day, each session and subagent with its own look. The sprite
 * sets (frames baked lazily per look) are kept for the looks drawn most recently only, and the
 * frames are image bitmaps, not canvas elements (a canvas with a 2D context costs ~23 KB of
 * renderer memory, a small bitmap ~4 KB).
 */

const APP = appearanceFor(12345);

describe('sprite sets', () => {
  it('are bounded: a day of new looks never keeps more than SPRITE_SETS_MAX sets', () => {
    // more than the office can show at once (73 places)
    expect(SPRITE_SETS_MAX).toBeGreaterThan(73);
    expect(SPRITE_SETS_MAX).toBeLessThanOrEqual(128);
    for (let i = 0; i < 3 * SPRITE_SETS_MAX; i++) spritesFor(APP, 10_000 + i);
    expect(spriteSetCount()).toBe(SPRITE_SETS_MAX);
  });

  it('a look still being drawn is kept; the one drawn longest ago is dropped', () => {
    const kept = spritesFor(APP, 1);
    const dropped = spritesFor(APP, 2);
    for (let i = 0; i < 2 * SPRITE_SETS_MAX; i++) {
      // look 1 is on screen: drawn every frame, between the arrivals of others
      expect(spritesFor(APP, 1)).toBe(kept);
      spritesFor(APP, 20_000 + i);
    }
    expect(spritesFor(APP, 1)).toBe(kept);
    // look 2 left long ago: it is baked anew when it comes back
    expect(spritesFor(APP, 2)).not.toBe(dropped);
    expect(spriteSetCount()).toBeLessThanOrEqual(SPRITE_SETS_MAX);
  });
});

describe('PixBuf.toBitmap', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('bakes through an OffscreenCanvas into an ImageBitmap where there is one', () => {
    const puts: unknown[] = [];
    const bitmap = { kind: 'bitmap' };
    class FakeOffscreen {
      constructor(
        readonly width: number,
        readonly height: number
      ) {}
      getContext(): unknown {
        return {
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (img: { data: Uint8ClampedArray }) => puts.push(img)
        };
      }
      transferToImageBitmap(): unknown {
        return bitmap;
      }
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
    const b = new PixBuf(3, 2);
    b.set(1, 1, 0xff0000ff);
    expect(b.toBitmap()).toBe(bitmap);
    expect(puts).toHaveLength(1);
    const px = new Uint32Array((puts[0] as { data: Uint8ClampedArray }).data.buffer);
    expect(px[1 * 3 + 1]).toBe(0xff0000ff);
  });
});
