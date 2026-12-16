import { describe, expect, it } from 'vitest';
import type { FigurePose } from '../../../../src/renderer/src/engine/api';
import { appearanceFromSeed } from '../../../../src/renderer/src/engine/core/appearance';
import { FIGURE_SIZE, renderFigure } from '../../../../src/renderer/src/engine/index';
import { composeFigure, figureFrame, figureMarker } from '../../../../src/renderer/src/engine/render/figure';

const POSES: FigurePose[] = ['work', 'think', 'raiseHand', 'holdFile', 'error', 'idle', 'sleep'];

describe('renderFigure', () => {
  it('has a positive native size', () => {
    expect(FIGURE_SIZE.width).toBeGreaterThan(0);
    expect(FIGURE_SIZE.height).toBeGreaterThan(0);
  });

  it('never throws, even without a DOM or with a broken context', () => {
    const ctx = {} as unknown as CanvasRenderingContext2D;
    for (const pose of POSES) {
      expect(() => renderFigure(ctx, 42, 0, 0, 3, { pose, t: 1234 })).not.toThrow();
      expect(() => renderFigure(ctx, 42, 0, 0, 0, { pose, t: Number.NaN, still: true })).not.toThrow();
    }
  });

  it('composes every pose into a non-empty pixel buffer of the advertised size (pure)', () => {
    const app = appearanceFromSeed(7);
    for (const pose of POSES) {
      for (const uncertain of [false, true]) {
        const b = composeFigure(app, 0x4fa3a5, { pose, t: 500, uncertain });
        expect([b.w, b.h]).toEqual([FIGURE_SIZE.width, FIGURE_SIZE.height]);
        expect(b.data.some((px) => px !== 0)).toBe(true);
      }
    }
  });

  it('head markers: ! / ? on a raised hand, × on error, a document when delivered, zZ asleep', () => {
    expect(figureMarker('raiseHand', false)).toBe('exclaim');
    expect(figureMarker('raiseHand', true)).toBe('question');
    expect(figureMarker('error', false)).toBe('cross');
    expect(figureMarker('holdFile', false)).toBe('file');
    expect(figureMarker('sleep', false)).toBe('zz');
    expect(figureMarker('work', false)).toBeNull();
  });

  it('still freezes every pose except a raised hand', () => {
    for (const pose of POSES) {
      const frames = new Set<string>();
      for (let t = 0; t < 4000; t += 70) frames.add(JSON.stringify(figureFrame({ pose, t, still: true })));
      if (pose === 'raiseHand') expect(frames.size).toBeGreaterThan(1);
      else expect(frames.size).toBe(1);
    }
    const moving = new Set<string>();
    for (let t = 0; t < 4000; t += 70) moving.add(JSON.stringify(figureFrame({ pose: 'work', t })));
    expect(moving.size).toBeGreaterThan(1);
  });

  it('(WP11) opts.deskItem puts the deliverable on the desk in its kind colour, in place of the mug', () => {
    const app = appearanceFromSeed(7);
    const plain = composeFigure(app, 0, { pose: 'holdFile', t: 0, marker: false });
    const kinds = ['sheet', 'doc', 'slides', 'image', 'code', 'note'] as const;
    const looks = new Set<string>();
    for (const kind of kinds) {
      const b = composeFigure(app, 0, { pose: 'holdFile', t: 0, marker: false, deskItem: kind });
      let changed = 0;
      for (let y = 15; y < 21; y++) for (let x = 17; x < 23; x++) if (b.get(x, y) !== plain.get(x, y)) changed++;
      expect(changed).toBeGreaterThan(8);
      looks.add(Array.from({ length: 36 }, (_, i) => b.get(17 + (i % 6), 15 + Math.floor(i / 6))).join(','));
    }
    expect(looks.size).toBe(kinds.length);
    // idle: no mug when a deliverable lies there
    const idle = composeFigure(app, 0, { pose: 'idle', t: 0, deskItem: 'doc' });
    const idleMug = composeFigure(app, 0, { pose: 'idle', t: 0 });
    expect(idle.get(21, 19)).not.toBe(idleMug.get(21, 19));
  });
});
