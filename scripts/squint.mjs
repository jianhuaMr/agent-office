#!/usr/bin/env node
/**
 * (WP11) Squint test for the office (docs/OFFICE.md §6.3): blur a playground frame (Gaussian,
 * σ = 3 px) and measure what still stands out. People should be the subject, and the person
 * waiting for the user the single most salient thing.
 *
 *   node scripts/squint.mjs [--url /playground.html?preset=space&time=10:30&panel=0]
 *                           [--out artifacts/screenshots/v020/space] [--label after]
 *                           [--root <checkout>] [--w 1440 --h 900]
 *                           [--save-agents people.json] [--agents people.json]
 *
 * Method: frequency-tuned salience (Achanta et al., CVPR 2009) on the squinted frame: blur
 * with σ = 3 px, convert to CIELAB, salience = ΔE between each pixel and the mean colour of the
 * office's inside (what still stands out from the room once the detail is gone). The frame
 * is cut into 24 × 24 px blocks and each block scored by its 95th-percentile salience. Reported:
 *  - the rank of the waiting person's best block among all blocks of the frame (1 = the most
 *    salient spot of the whole picture); a block belongs to a person when its centre is within
 *    12 px of their sprite (their halo and glow are part of them);
 *  - each person's score next to the best block that holds no person (the loudest decor);
 *  - the five loudest blocks and what they hold.
 * Writes `squint-<label>.png` (the σ = 3 px blur) and prints a JSON summary.
 * `--root` runs the same measurement against another checkout (e.g. a `git archive` of an
 * older commit, with node_modules linked), for before / after numbers; `--save-agents` writes
 * the frame's people to a file and `--agents` puts exactly those people into the other checkout.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
/** @param {string} name @param {string | null} def @returns {string | null} */
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? (args[i + 1] ?? def) : def;
};
const root = resolve(opt('root', null) ?? process.cwd());
const url = opt('url', null) ?? '/playground.html?preset=space&time=10:30&panel=0&step=4000';
const out = resolve(opt('out', null) ?? 'artifacts/screenshots/v020/space');
const label = opt('label', null) ?? 'after';
const W = Number(opt('w', '1440'));
const H = Number(opt('h', '900'));
const agentsFile = opt('agents', null);
const saveAgents = opt('save-agents', null);
const BLOCK = 24;

// --- in the page (plain JS strings: they run against the page's DOM and globals)

/** put exactly these people into the office (another checkout may not have the preset) */
const SET_PEOPLE = `(list) => {
  window.__engine.setAgents(list.agents);
  if (list.stats) window.__engine.setStats(list.stats);
  window.__playground.agents.splice(0, Infinity, ...list.agents);
}`;

const GET_PEOPLE = `(() => window.__playground.agents
  .map((a) => ({ id: a.id, name: a.displayName ?? a.name, status: a.status, rect: window.__engine.agentScreenRect(a.id) }))
  .filter((p) => p.rect))()`;

/** the office's inside, a little in from its outer edge (that edge against the page is not decor) */
const GET_INNER = `(() => {
  const e = window.__engine;
  const r = e.renderer;
  const L = r.layout;
  const inset = 12;
  return {
    x0: ((L.ox + inset) * e.K + e.offX()) / e.dpr,
    y0: ((L.oy + inset) * e.K + e.offY()) / e.dpr,
    x1: ((L.ox + r.world.cols * 16 - inset) * e.K + e.offX()) / e.dpr,
    y1: ((L.oy + r.world.rows * 16 - inset) * e.K + e.offY()) / e.dpr
  };
})()`;

const ANALYSE = `  async ({ b64, people, BLOCK, inner }) => {
    const img = new Image();
    img.src = \`data:image/png;base64,\${b64}\`;
    await img.decode();
    const w = img.width;
    const h = img.height;
    const blur = (sigma) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.filter = \`blur(\${sigma}px)\`; // CSS blur(r) is a Gaussian with σ = r
      g.drawImage(img, 0, 0);
      return { c, d: g.getImageData(0, 0, w, h).data };
    };
    const s3 = blur(3);
    // frequency-tuned salience (Achanta et al. 2009): how far each squinted pixel is from the
    // room's mean colour, in CIELAB (ΔE), the mean taken over the office's inside only
    const lab = new Float32Array(w * h * 3);
    const lin = (v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const mean = [0, 0, 0];
    let n = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const r = lin(s3.d[i * 4]);
        const g = lin(s3.d[i * 4 + 1]);
        const b = lin(s3.d[i * 4 + 2]);
        const X = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
        const Y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
        const Z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
        lab[i * 3] = 116 * Y - 16;
        lab[i * 3 + 1] = 500 * (X - Y);
        lab[i * 3 + 2] = 200 * (Y - Z);
        if (x >= inner.x0 && x < inner.x1 && y >= inner.y0 && y < inner.y1) {
          mean[0] += lab[i * 3];
          mean[1] += lab[i * 3 + 1];
          mean[2] += lab[i * 3 + 2];
          n++;
        }
      }
    }
    for (let k = 0; k < 3; k++) mean[k] /= Math.max(1, n);
    const sal = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const dl = lab[i * 3] - mean[0];
      const da = lab[i * 3 + 1] - mean[1];
      const db = lab[i * 3 + 2] - mean[2];
      sal[i] = Math.sqrt(dl * dl + da * da + db * db);
    }
    const bw = Math.floor(w / BLOCK);
    const bh = Math.floor(h / BLOCK);
    const blocks = [];
    const tmp = [];
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        const x0 = bx * BLOCK;
        const y0 = by * BLOCK;
        if (x0 < inner.x0 || y0 < inner.y0 || x0 + BLOCK > inner.x1 || y0 + BLOCK > inner.y1) continue;
        tmp.length = 0;
        for (let y = y0; y < y0 + BLOCK; y++) for (let x = x0; x < x0 + BLOCK; x++) tmp.push(sal[y * w + x]);
        tmp.sort((a, b) => a - b);
        // a block belongs to a person when its centre lies on them or within 12 px of their
        // sprite (the ground halo, the glow around them); the nearest person wins
        const bcx = x0 + BLOCK / 2;
        const bcy = y0 + BLOCK / 2;
        let who = null;
        let bestD = Infinity;
        for (const p of people) {
          const r = p.rect;
          if (bcx < r.x - 12 || bcx > r.x + r.width + 12 || bcy < r.y - 12 || bcy > r.y + r.height + 12) continue;
          const d = Math.hypot(bcx - (r.x + r.width / 2), bcy - (r.y + r.height / 2));
          if (d < bestD) {
            bestD = d;
            who = p;
          }
        }
        blocks.push({ x: x0, y: y0, score: tmp[Math.floor(tmp.length * 0.95)], who: who ? who.id : null });
      }
    }
    blocks.sort((a, b) => b.score - a.score);
    const best = new Map();
    blocks.forEach((b, i) => {
      if (b.who && !best.has(b.who)) best.set(b.who, { score: b.score, rank: i + 1 });
    });
    const decor = blocks.find((b) => !b.who);
    return {
      blurred: s3.c.toDataURL('image/png'),
      blocks: blocks.length,
      people: people.map((p) => ({ name: p.name, status: p.status, ...(best.get(p.id) ?? { score: 0, rank: null }) })),
      loudestDecor: decor ? { score: decor.score, rank: blocks.indexOf(decor) + 1, x: decor.x, y: decor.y } : null,
      top5: blocks.slice(0, 5).map((b) => ({ score: Math.round(b.score), x: b.x, y: b.y, who: b.who ? people.find((p) => p.id === b.who).name : 'scene' }))
    };
  }`;

// --- run

process.chdir(root);
const require = createRequire(resolve(root, 'package.json'));
/** @type {typeof import('playwright')} */
const { chromium } = require('playwright');
/** @type {typeof import('./lib/renderer-server.mjs')} */
const { startRendererServer } = await import(resolve(root, 'scripts/lib/renderer-server.mjs'));

const rs = await startRendererServer();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(rs.url + url, { waitUntil: 'load' });
  await page.waitForFunction('window.__playgroundReady === true', undefined, { timeout: 30000 });
  await page.waitForTimeout(800);
  if (agentsFile) {
    await page.evaluate(`(${SET_PEOPLE})(${readFileSync(agentsFile, 'utf8')})`);
    // let them walk in and sit down
    await page.waitForTimeout(6000);
  }
  if (saveAgents) writeFileSync(saveAgents, JSON.stringify({ agents: await page.evaluate('window.__playground.agents') }));
  const png = await page.screenshot();
  const inner = await page.evaluate(GET_INNER);
  const people = await page.evaluate(GET_PEOPLE);
  const arg = JSON.stringify({ b64: png.toString('base64'), people, BLOCK, inner });
  /** @type {any} */
  const res = await page.evaluate(`(${ANALYSE})(${arg})`);
  mkdirSync(out, { recursive: true });
  writeFileSync(resolve(out, `squint-${label}.png`), Buffer.from(String(res.blurred).split(',')[1] ?? '', 'base64'));
  writeFileSync(resolve(out, `squint-${label}-sharp.png`), png);
  delete res.blurred;
  /** @type {{ status: string, score: number, rank: number | null }[]} */
  const all = res.people;
  const waiting = all.filter((p) => p.status === 'waiting');
  const others = all.filter((p) => p.status !== 'waiting' && p.score > 0);
  const top = (/** @type {typeof all} */ l) => Math.max(...l.map((p) => p.score));
  const summary = {
    label,
    url,
    ...res,
    waitingRank: waiting.length ? Math.min(...waiting.map((p) => p.rank ?? Infinity)) : null,
    waitingVsBestOther: waiting.length && others.length ? +(top(waiting) / top(others)).toFixed(2) : null,
    waitingVsLoudestDecor: waiting.length && res.loudestDecor ? +(top(waiting) / res.loudestDecor.score).toFixed(2) : null
  };
  console.log(JSON.stringify(summary, null, 1));
} finally {
  await browser.close();
  await rs.close();
}
