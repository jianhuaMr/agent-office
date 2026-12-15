/**
 * Engine playground (WP0 placeholder — WP2 replaces it). Works in a plain browser: no
 * `window.office` needed. Renders one sample agent per status + their avatars.
 *
 * Exposes `window.__engine` for poking from devtools and sets `window.__playgroundReady`
 * once the first frame is drawn (used by scripts/shot-playground.mjs --wait-for).
 */
import { sampleAgents, statsOf } from './mock/fakeAgents';
import { createOfficeEngine, renderAvatarDataUrl } from './engine';
import type { OfficeEngine } from './engine/api';

declare global {
  interface Window {
    __engine?: OfficeEngine;
    __playgroundReady?: boolean;
  }
}

const style = document.createElement('style');
style.textContent = `
  html, body { margin: 0; height: 100%; background: #1b1820; color: #f2e9dc;
    font: 13px system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; }
  #playground { display: flex; flex-direction: column; height: 100%; }
  .pg-bar { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: #26212d; }
  .pg-bar img { image-rendering: pixelated; border-radius: 4px; background: #2f2938; }
  .pg-title { font-weight: 700; margin-right: 8px; }
  canvas { flex: 1; width: 100%; min-height: 0; display: block; }
`;
document.head.appendChild(style);

const root = document.getElementById('playground') ?? document.body;
const bar = document.createElement('div');
bar.className = 'pg-bar';
const title = document.createElement('span');
title.className = 'pg-title';
title.textContent = 'Engine playground (placeholder)';
bar.appendChild(title);

const canvas = document.createElement('canvas');
root.append(bar, canvas);

const agents = sampleAgents();
for (const a of agents) {
  const img = document.createElement('img');
  img.src = renderAvatarDataUrl(a.avatarSeed, { kind: a.kind, scale: 2 });
  img.width = img.height = 32;
  img.alt = img.title = a.displayName;
  bar.appendChild(img);
}

const engine = createOfficeEngine({ canvas, scene: 'office', locale: 'zh-CN', seed: 1 });
engine.setAgents(agents);
engine.setStats(statsOf(agents));
engine.select(agents[0]?.id ?? null);
engine.on('select', (id) => engine.select(id));
engine.on('activate', (id) => engine.focus(id));
engine.step(16);

window.__engine = engine;
requestAnimationFrame(() => {
  window.__playgroundReady = true;
});
