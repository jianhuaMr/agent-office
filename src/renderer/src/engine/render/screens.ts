/** Animated monitor / laptop screen content per activity (drawn every frame, no allocation). */
import { hash01 } from '../core/rng';
import type { ScreenMode } from '../sim/director';

const CODE_COLORS = ['#78d3bf', '#f29340', '#ea8296', '#f7c95c', '#a9d46b', '#76abe0'];
const CALL_FACES = ['#f6cfaa', '#c98f5e', '#e5ae7f', '#97623e'];
const CALL_BG = ['#36a09a', '#f29340', '#8e6283', '#3e64a8'];

/** draw screen content into the rect (x,y,w,h) at native px; `seed` varies per desk */
export function drawScreen(g: CanvasRenderingContext2D, mode: ScreenMode, x: number, y: number, w: number, h: number, t: number, seed: number): void {
  switch (mode) {
    case 'off': {
      // (WP11) a resting screen is a soft slate, not a black hole that pulls the eye (§3.1)
      g.fillStyle = '#4b4a5c';
      g.fillRect(x, y, w, h);
      g.fillStyle = '#5a5a6e';
      for (let i = 0; i < Math.min(w, h); i++) if (i < 3) g.fillRect(x + w - 1 - i - 2, y + i, 1, 1);
      g.fillRect(x + 1, y + 1, 2, 1);
      return;
    }
    case 'idle': {
      g.fillStyle = '#233a5c';
      g.fillRect(x, y, w, h);
      // slow bouncing dot screensaver
      const p = t / 900 + seed;
      const bx = Math.floor((Math.sin(p) * 0.5 + 0.5) * (w - 2));
      const by = Math.floor((Math.cos(p * 1.3) * 0.5 + 0.5) * (h - 2));
      g.fillStyle = '#78d3bf';
      g.fillRect(x + bx, y + by, 2, 2);
      return;
    }
    case 'dim': {
      g.fillStyle = '#262b45';
      g.fillRect(x, y, w, h);
      g.fillStyle = '#3c4470';
      for (let r = 1; r < h - 1; r += 2) g.fillRect(x + 1, y + r, Math.max(2, Math.floor(w * (0.3 + 0.5 * hash01(seed, r)))), 1);
      return;
    }
    case 'code': {
      g.fillStyle = '#1f2433';
      g.fillRect(x, y, w, h);
      const step = Math.floor(t / 260);
      for (let r = 0; r < h; r += 2) {
        const line = step + (r >> 1);
        const indent = Math.floor(hash01(seed, line * 3) * 3);
        const len = 2 + Math.floor(hash01(line, seed) * (w - 3 - indent));
        const diff = hash01(line * 7, seed + 1);
        if (diff > 0.86) {
          g.fillStyle = diff > 0.93 ? '#3f6b3a' : '#6b2f3a';
          g.fillRect(x, y + r, w, 1);
        }
        g.fillStyle = CODE_COLORS[Math.floor(hash01(line, seed + 5) * CODE_COLORS.length)]!;
        g.fillRect(x + 1 + indent, y + r, Math.min(len, w - 1 - indent), 1);
      }
      // cursor
      if (Math.floor(t / 400) % 2 === 0) {
        g.fillStyle = '#fffaf0';
        g.fillRect(x + w - 2, y + h - 2, 1, 1);
      }
      return;
    }
    case 'doc': {
      g.fillStyle = '#f4efe2';
      g.fillRect(x, y, w, h);
      const off = Math.floor(t / 700);
      for (let r = 0; r < h - 1; r += 2) {
        const line = off + (r >> 1);
        g.fillStyle = line % 5 === 0 ? '#3e64a8' : '#9c99ae';
        g.fillRect(x + 1, y + 1 + r, Math.max(2, Math.floor((w - 2) * (0.45 + 0.55 * hash01(line, seed)))), 1);
      }
      return;
    }
    case 'search': {
      g.fillStyle = '#1f2433';
      g.fillRect(x, y, w, h);
      g.fillStyle = '#5f5d72';
      for (let r = 1; r < h; r += 2) g.fillRect(x + 1, y + r, w - 2, 1);
      const sweep = (t / 600) % 2;
      const mx = x + Math.floor((sweep < 1 ? sweep : 2 - sweep) * (w - 5));
      const my = y + Math.floor(h / 2) - 2;
      g.fillStyle = '#f7c95c';
      g.fillRect(mx + 1, my, 2, 1);
      g.fillRect(mx, my + 1, 1, 2);
      g.fillRect(mx + 3, my + 1, 1, 2);
      g.fillRect(mx + 1, my + 3, 2, 1);
      g.fillRect(mx + 4, my + 4, 1, 1);
      return;
    }
    case 'terminal': {
      g.fillStyle = '#0f1414';
      g.fillRect(x, y, w, h);
      const step = Math.floor(t / 320);
      for (let r = 0; r < h - 1; r += 2) {
        const line = step + (r >> 1);
        g.fillStyle = hash01(line, seed + 9) > 0.8 ? '#f7c95c' : '#6fe08a';
        g.fillRect(x + 1, y + r + 1, 1 + Math.floor(hash01(line, seed) * (w - 3)), 1);
      }
      if (Math.floor(t / 300) % 2 === 0) {
        g.fillStyle = '#6fe08a';
        g.fillRect(x + w - 3, y + h - 2, 2, 1);
      }
      return;
    }
    case 'web': {
      g.fillStyle = '#fbf6ec';
      g.fillRect(x, y, w, h);
      g.fillStyle = '#3e64a8';
      g.fillRect(x, y, w, 1);
      const off = Math.floor(t / 900) % 3;
      g.fillStyle = '#76abe0';
      g.fillRect(x + 1, y + 2, 3, 3);
      g.fillStyle = '#69a94b';
      g.fillRect(x + 2, y + 3, 1, 1);
      g.fillStyle = '#9c99ae';
      for (let r = 2; r < h; r += 2) g.fillRect(x + 5, y + r, Math.max(1, w - 6 - ((r + off) % 3)), 1);
      return;
    }
    case 'call': {
      g.fillStyle = '#2a2240';
      g.fillRect(x, y, w, h);
      const hw = Math.floor((w - 3) / 2);
      const hh = Math.floor((h - 3) / 2);
      const talking = Math.floor(t / 500) % 4;
      for (let i = 0; i < 4; i++) {
        const fx = x + 1 + (i % 2) * (hw + 1);
        const fy = y + 1 + Math.floor(i / 2) * (hh + 1);
        g.fillStyle = i === talking ? '#f7c95c' : CALL_BG[i]!;
        g.fillRect(fx, fy, hw, hh);
        g.fillStyle = CALL_FACES[i]!;
        g.fillRect(fx + Math.floor(hw / 2) - 1, fy + Math.max(0, Math.floor(hh / 2) - 1), 2, 2);
      }
      return;
    }
    case 'checklist': {
      g.fillStyle = '#fff3c4';
      g.fillRect(x, y, w, h);
      const done = Math.floor(t / 900) % 4;
      for (let r = 0, i = 0; r < h - 1; r += 2, i++) {
        g.fillStyle = i < done ? '#69a94b' : '#c7b293';
        g.fillRect(x + 1, y + r + 1, 1, 1);
        g.fillStyle = '#9c8a6a';
        g.fillRect(x + 3, y + r + 1, Math.max(2, Math.floor((w - 4) * (0.5 + 0.5 * hash01(i, seed)))), 1);
      }
      return;
    }
    case 'gear': {
      g.fillStyle = '#3b3f52';
      g.fillRect(x, y, w, h);
      const cx = x + Math.floor(w / 2) - 2;
      const cy = y + Math.floor(h / 2) - 2;
      const f = Math.floor(t / 250) % 2;
      g.fillStyle = '#d4d2de';
      g.fillRect(cx + 1, cy, 3, 5);
      g.fillRect(cx, cy + 1, 5, 3);
      if (f === 0) {
        g.fillRect(cx - 1, cy - 1, 1, 1);
        g.fillRect(cx + 5, cy - 1, 1, 1);
        g.fillRect(cx - 1, cy + 5, 1, 1);
        g.fillRect(cx + 5, cy + 5, 1, 1);
      } else {
        g.fillRect(cx + 2, cy - 1, 1, 1);
        g.fillRect(cx + 2, cy + 5, 1, 1);
        g.fillRect(cx - 1, cy + 2, 1, 1);
        g.fillRect(cx + 5, cy + 2, 1, 1);
      }
      g.fillStyle = '#3b3f52';
      g.fillRect(cx + 2, cy + 2, 1, 1);
      return;
    }
    case 'question': {
      const blink = Math.floor(t / 450) % 2 === 0;
      g.fillStyle = '#2a2a3a';
      g.fillRect(x, y, w, h);
      g.fillStyle = blink ? '#f7c95c' : '#e0b04a';
      g.fillRect(x + 1, y + 1, w - 2, h - 2);
      g.fillStyle = '#2b1d2b';
      const qx = x + Math.floor(w / 2) - 1;
      const qy = y + Math.max(1, Math.floor(h / 2) - 2);
      g.fillRect(qx, qy, 2, 1);
      g.fillRect(qx + 1, qy + 1, 1, 1);
      g.fillRect(qx, qy + 2, 1, 1);
      if (h > 6) g.fillRect(qx, qy + 4, 1, 1);
      return;
    }
    case 'error': {
      const on = Math.floor(t / 350) % 2 === 0;
      g.fillStyle = on ? '#c8423b' : '#9c2f3a';
      g.fillRect(x, y, w, h);
      g.fillStyle = '#fffaf0';
      const cx = x + Math.floor(w / 2) - 2;
      const cy = y + Math.floor(h / 2) - 2;
      for (let i = 0; i < 5; i++) {
        g.fillRect(cx + i, cy + i, 1, 1);
        g.fillRect(cx + 4 - i, cy + i, 1, 1);
      }
      return;
    }
  }
}
