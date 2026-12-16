#!/usr/bin/env node
/**
 * WP8 widget UI screenshots (docs/WIDGET.md §9) from the browser mock — no Electron, no build:
 *   node tests/e2e/widget-shots.mjs [--out artifacts/screenshots/wp8] [--only ui-roster-w5] [--small]
 *   node tests/e2e/widget-shots.mjs --out artifacts/screenshots/wp9 --only wp9- --small   (WP9 trust shots)
 *   node tests/e2e/widget-shots.mjs --out artifacts/screenshots/v020/ui --only v020- --small   (v0.2.0 deliveries)
 *
 * Every shot is a transparent PNG of the widget frame at device scale 2 (`ui-*.png`); `--small`
 * also writes the same view at 25 % (`small/ui-*.png`) for the "glance for two seconds" check.
 * Wallpaper composites (`ui-wall-*.png`) capture the whole viewport with a light / dark / photo
 * background painted behind the real widget page.
 * Not a Playwright spec (the E2E suite drives the Electron app); run it by hand.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { startRendererServer } from '../../scripts/lib/renderer-server.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { values: v } = parseArgs({
  options: {
    out: { type: 'string', default: 'artifacts/screenshots/wp8' },
    only: { type: 'string' },
    small: { type: 'boolean', default: false }
  }
});
const outDir = resolve(root, v.out ?? 'artifacts/screenshots/wp8');

/** name → query (+ optional viewport / full-viewport capture) */
const SHOTS = [
  ['ui-office-w1', 'mock=w1&form=office'],
  ['ui-office-w5', 'mock=w5&form=office'],
  ['ui-office-w20', 'mock=w20&form=office'],
  ['ui-roster-w1', 'mock=w1&form=roster'],
  ['ui-roster-w1wait', 'mock=w1wait&form=roster'],
  ['ui-roster-w5', 'mock=w5&form=roster'],
  ['ui-roster-w20', 'mock=w20&form=roster'],
  ['ui-roster-w20hot', 'mock=w20hot&form=roster'],
  ['ui-pill-w1', 'mock=w1&form=pill'],
  ['ui-pill-w5', 'mock=w5&form=pill'],
  ['ui-pill-w20', 'mock=w20&form=pill'],
  ['ui-pill-calm', 'mock=w1&form=pill&focus=1'],
  ['ui-pill-open', 'mock=w20&form=pill&pillOpen=1'],
  ['ui-hover-working', 'mock=w20&form=roster&hover=5'],
  ['ui-hover-waiting', 'mock=w5&form=roster&hover=0'],
  ['ui-hover-delivered', 'mock=w5&form=roster&hover=3'],
  ['ui-hover-office', 'mock=w5&form=office&hover=0'],
  ['ui-quick-waiting', 'mock=w5&form=roster&quick=0'],
  ['ui-quick-delivered', 'mock=w5&form=roster&quick=3'],
  ['ui-away', 'mock=w20&form=roster&away=32'],
  ['ui-away-pill', 'mock=w5&form=pill&away=32'],
  ['ui-roster-topleft', 'mock=w5&form=roster&anchor=top-left&hover=1'],
  ['ui-roster-en', 'mock=w20&form=roster&locale=en'],
  ['ui-wall-light-roster', 'mock=w20&form=roster&wall=light', { full: true }],
  ['ui-wall-dark-roster', 'mock=w20&form=roster&wall=dark', { full: true }],
  ['ui-wall-photo-pill', 'mock=w5&form=pill&wall=photo', { full: true }],
  ['ui-wall-light-office', 'mock=w5&form=office&wall=light', { full: true }],
  ['ui-wall-dark-pill', 'mock=w20&form=pill&wall=dark&pillOpen=1', { full: true }],
  // (WP9) docs/TRUST.md: "unconfirmed" in every form, sure and guessed waits counted apart
  ['wp9-office-trust', 'mock=trust&form=office'],
  ['wp9-roster-trust', 'mock=trust&form=roster'],
  ['wp9-pill-trust', 'mock=trust&form=pill'],
  ['wp9-pill-unconfirmed', 'mock=w1unc&form=pill'],
  ['wp9-office-unconfirmed', 'mock=w1unc&form=office'],
  ['wp9-roster-unconfirmed', 'mock=w1unc&form=roster'],
  ['wp9-hover-unconfirmed', 'mock=trust&form=roster&hover=2'],
  ['wp9-hover-maybe', 'mock=trust&form=roster&hover=1'],
  ['wp9-away-trust', 'mock=trust&form=roster&away=32'],
  ['wp9-away-pill-trust', 'mock=trust&form=pill&away=32'],
  // (v0.2.0, OFFICE.md §2.6) deliveries in the widget: roster desks, hover / quick / away files, pill kind
  ['v020-roster-deliveries', 'mock=wdlv&form=roster'],
  ['v020-hover-delivery', 'mock=wdlv&form=roster&hover=2'],
  ['v020-quick-delivery', 'mock=wdlv&form=roster&quick=0'],
  ['v020-away-deliveries', 'mock=wdlv&form=roster&away=32'],
  ['v020-pill-deliveries', 'mock=wdlv&form=pill'],
  ['v020-office-deliveries', 'mock=wdlv&form=office'],
  // (v0.2.0 review) the pill and "+N" take the most urgent colour; "+N" names hidden deliveries
  ['v020-pill-error', 'mock=werr&form=pill'],
  ['v020-pill-maybe', 'mock=wmaybe&form=pill'],
  ['v020-pill-waiting', 'mock=w5&form=pill'],
  ['v020-more-deliveries', 'mock=wdlv12&form=roster']
];

const rs = await startRendererServer();
const browser = await chromium.launch();
const problems = [];
try {
  mkdirSync(join(outDir, 'small'), { recursive: true });
  for (const [name, query, opts = {}] of SHOTS) {
    if (v.only && !name.includes(v.only)) continue;
    for (const dsf of v.small ? [2, 0.5] : [2]) {
      const page = await browser.newPage({ viewport: { width: 960, height: 560 }, deviceScaleFactor: dsf, bypassCSP: true });
      page.on('console', (m) => m.type() === 'error' && problems.push(`${name}: ${m.text()}`));
      page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
      await page.goto(`${rs.url}/widget.html?${query}`, { waitUntil: 'load' });
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForFunction(() => window.__aoReady === true, undefined, { timeout: 30_000 });
      // overlays open ~0.9 s after ready (devParams); the away card ~1.2 s after connecting
      await page.waitForTimeout(query.includes('away=') ? 1800 : 1300);
      const path = join(outDir, dsf === 2 ? '' : 'small', `${name}.png`);
      if (opts.full) await page.screenshot({ path, omitBackground: false });
      else await page.locator('[data-testid="widget-frame"]').screenshot({ path, omitBackground: true });
      await page.close();
      console.log(path);
    }
  }
} finally {
  await browser.close();
  await rs.close();
}
for (const p of problems) console.error(`[shots] ${p}`);
process.exitCode = problems.length ? 1 : 0;
