/** Debug sprite sheet (playground `preset=sprites`): every posture/pose/facing for a few looks. */
import { appearanceFromSeed, HAIR_STYLES, ACCESSORIES, type Appearance } from '../core/appearance';
import type { Pose } from '../sim/director';
import type { Facing } from '../world/types';
import { animFor, spritesFor, CHAR_W, CHAR_H, type Posture } from './characters';
import { makeCanvas, ctxOf } from './pixbuf';

const ROWS: [Posture, Facing, Pose][] = [
  ['stand', 'down', 'idle'], ['stand', 'down', 'walk'], ['stand', 'up', 'walk'], ['stand', 'right', 'walk'], ['stand', 'left', 'walk'],
  ['stand', 'down', 'celebrate'], ['stand', 'down', 'raiseHand'], ['stand', 'down', 'drink'], ['stand', 'down', 'phone'], ['stand', 'down', 'chat'],
  ['stand', 'down', 'error'], ['stand', 'up', 'drink'], ['stand', 'right', 'drink'], ['stand', 'right', 'chat'], ['stand', 'right', 'handOver'],
  ['deskBehind', 'down', 'type'], ['deskBehind', 'down', 'read'], ['deskBehind', 'down', 'think'], ['deskBehind', 'down', 'raiseHand'], ['deskBehind', 'down', 'phoneCall'],
  ['deskBehind', 'down', 'sleep'], ['deskBehind', 'down', 'error'], ['deskBehind', 'down', 'celebrate'],
  ['deskFront', 'up', 'type'], ['deskFront', 'up', 'think'], ['deskFront', 'up', 'raiseHand'], ['deskFront', 'up', 'phoneCall'], ['deskFront', 'up', 'sleep'],
  ['lap', 'down', 'type'], ['lap', 'down', 'raiseHand'], ['sofa', 'down', 'idle'], ['sofa', 'down', 'sleep'],
  // (WP8)
  ['deskBehind', 'down', 'raiseHalf'], ['deskBehind', 'down', 'holdFile'], ['stand', 'down', 'raiseHalf'], ['stand', 'down', 'holdFile'],
  ['lap', 'down', 'raiseHalf'], ['lap', 'down', 'holdFile'], ['sofa', 'down', 'holdFile'], ['deskFront', 'up', 'holdFile']
];

export function renderSpriteSheet(zoom = 4): HTMLCanvasElement {
  const looks: Appearance[] = [];
  for (let i = 0; i < 8; i++) {
    const a = appearanceFromSeed(1000 + i * 7919, i === 7 ? 'subagent' : 'main');
    looks.push({ ...a, hairStyle: HAIR_STYLES[i % HAIR_STYLES.length]!, accessory: ACCESSORIES[i % ACCESSORIES.length]! });
  }
  const cellW = CHAR_W + 2;
  const cellH = CHAR_H + 2;
  const framesPerRow = 6;
  const cols = looks.length * framesPerRow;
  const c = makeCanvas(cols * cellW * zoom, ROWS.length * cellH * zoom);
  const g = ctxOf(c);
  g.fillStyle = '#cfc2b0';
  g.fillRect(0, 0, c.width, c.height);
  ROWS.forEach(([posture, facing, pose], r) => {
    const anim = animFor(posture, facing, pose);
    looks.forEach((app, li) => {
      const sp = spritesFor(app, li);
      for (let f = 0; f < Math.min(framesPerRow, anim.frames.length); f++) {
        const img = sp.frame(anim, f, facing === 'left');
        const x = (li * framesPerRow + f) * cellW * zoom;
        const y = r * cellH * zoom;
        g.fillStyle = (li % 2) ? '#d9cdb9' : '#c9bba5';
        g.fillRect(x, y, cellW * zoom, cellH * zoom);
        g.drawImage(img, x + zoom, y + zoom, CHAR_W * zoom, CHAR_H * zoom);
      }
    });
  });
  return c;
}
