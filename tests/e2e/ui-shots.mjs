#!/usr/bin/env node
/**
 * v0.2.0 main-window UI screenshots (WP10 / WP12) from the browser mock — no Electron, no build:
 *   node tests/e2e/ui-shots.mjs [--out artifacts/screenshots/v020/ui] [--only dlv-]
 *
 * Every shot is written three times: `<name>.png` at device scale 2, `1x/<name>.png` at scale 1
 * and `small/<name>.png` at 25 % (the "glance for two seconds" check). The mock cast is synthetic
 * (src/renderer/src/mock/scenario.ts); every path is fictional. Not a Playwright spec.
 * Widget deliveries: tests/e2e/widget-shots.mjs --only v020-.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { startRendererServer } from '../../scripts/lib/renderer-server.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { values: v } = parseArgs({
  options: {
    out: { type: 'string', default: 'artifacts/screenshots/v020/ui' },
    only: { type: 'string' }
  }
});
const outDir = resolve(root, v.out ?? 'artifacts/screenshots/v020/ui');

/** @typedef {import('@playwright/test').Page} Page */

/** @param {Page} page @param {string} agentId */
async function openDeliveryOf(page, agentId) {
  // a click on the person selects; the detail panel's 查看成果 opens the card (OFFICE.md §2.5)
  await page.locator(`[data-testid="agent-list"] [data-agent-id="${agentId}"]`).click();
  await page.getByTestId('detail-delivery-open').click();
  await page.getByTestId('delivery-card').waitFor();
}

/** @param {Page} page @param {string} name */
async function openProfile(page, name) {
  await page.getByTestId('open-team').click();
  await page.getByTestId('team').waitFor();
  await page.locator('[data-testid="team-person"]', { hasText: name }).first().click();
  await page.getByTestId('profile').waitFor();
}

/** @param {Page} page */
async function hireSomeone(page) {
  const { agentId } = await page.evaluate(() =>
    window.office.dispatch({ prompt: '把 12 月的发票按供应商整理一下', cwd: '/work/finance-reports', model: 'default', permissionMode: 'default' })
  );
  for (let i = 0; i < 50; i++) {
    const name = await page.evaluate(async (id) => (await window.office.getStaff()).staff.find((s) => s.presentAgentId === id)?.name, agentId);
    if (name) return name;
    await page.waitForTimeout(200);
  }
  throw new Error('the dispatched agent never joined the staff directory');
}

/** name → [query, action] */
const SHOTS = [
  ['dlv-doc', '', (p) => openDeliveryOf(p, 'sess-mi')],
  ['dlv-sheet', '', (p) => openDeliveryOf(p, 'sess-noon')],
  ['dlv-many', '', (p) => openDeliveryOf(p, 'sess-pixel')],
  ['dlv-note', '', (p) => openDeliveryOf(p, 'sess-chestnut')],
  ['dlv-doc-en', 'locale=en', (p) => openDeliveryOf(p, 'sess-mi')],
  ['profile-veteran', '', (p) => openProfile(p, '小午')],
  [
    'profile-newhire',
    '',
    async (p) => {
      const name = await hireSomeone(p);
      await openProfile(p, name);
    }
  ],
  ['profile-en', 'locale=en', (p) => openProfile(p, 'Noon')],
  [
    'wardrobe-before',
    '',
    async (p) => {
      await openProfile(p, '小午');
      await p.getByTestId('open-wardrobe').click();
      await p.getByTestId('wardrobe').waitFor();
    }
  ],
  [
    'wardrobe-after',
    '',
    async (p) => {
      await openProfile(p, '小午');
      await p.getByTestId('open-wardrobe').click();
      await p.getByTestId('wardrobe').waitFor();
      for (const [dim, n] of [['hairStyle', 4], ['hair', 3], ['shirt', 6], ['accessory', 2], ['accColor', 3]]) {
        for (let i = 0; i < n; i++) await p.getByTestId(`wardrobe-next-${dim}`).click();
      }
    }
  ],
  [
    'team',
    '',
    async (p) => {
      await p.getByTestId('open-team').click();
      await p.getByTestId('team').waitFor();
    }
  ],
  [
    'department-temp',
    '',
    async (p) => {
      // a conversation from the Downloads folder works in the temporary project group
      await p.evaluate(() => window.office.dispatch({ prompt: '整理一下下载的报价单', cwd: '/home/demo/Downloads', model: 'default', permissionMode: 'default' }));
      await p.getByTestId('open-team').click();
      const dept = p.locator('[data-testid="team-dept-open"]').last();
      for (let i = 0; i < 50 && (await p.getByTestId('team-dept-open').count()) < 5; i++) await p.waitForTimeout(200);
      await dept.click();
      await p.getByTestId('department').waitFor();
    }
  ],
  [
    'department',
    '',
    async (p) => {
      await p.getByTestId('open-team').click();
      await p.getByTestId('team-dept-open').first().click();
      await p.getByTestId('department').waitFor();
    }
  ],
  [
    'team-readonly',
    'staffReadOnly=1',
    async (p) => {
      // the staff record cannot be read: a line on top, department settings closed
      await p.getByTestId('open-team').click();
      await p.getByTestId('staff-readonly').waitFor();
    }
  ],
  ['profile-readonly', 'staffReadOnly=1', (p) => openProfile(p, '小午')],
  [
    'detail-readonly',
    'staffReadOnly=1',
    async (p) => {
      // the rename pencil in the detail header is closed too
      await p.locator('[data-testid="agent-list"] [data-agent-id="sess-noon"]').click();
      await p.getByTestId('detail-rename').and(p.locator(':disabled')).waitFor();
      await p.getByTestId('detail-rename').hover({ force: true });
    }
  ],
  [
    'dispatch-preview',
    '',
    async (p) => {
      await p.getByTestId('open-dispatch').click();
      await p.getByTestId('dispatch-preview').filter({ hasText: /接手|招聘/ }).waitFor();
    }
  ],
  [
    'detail-delivery',
    '',
    async (p) => {
      // selected only: the delivery is still unseen, 查看成果 opens it
      await p.locator('[data-testid="agent-list"] [data-agent-id="sess-noon"]').click();
      await p.getByTestId('detail-delivery').waitFor();
    }
  ]
];

const rs = await startRendererServer();
const browser = await chromium.launch();
const problems = [];
try {
  for (const [name, query, action] of SHOTS) {
    if (v.only && !name.includes(v.only)) continue;
    for (const [dsf, sub] of [
      [2, ''],
      [1, '1x']
    ]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dsf, bypassCSP: true });
      page.on('console', (m) => m.type() === 'error' && problems.push(`${name}: ${m.text()}`));
      page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
      await page.goto(`${rs.url}/index.html?${query}`, { waitUntil: 'load' });
      await page.locator('[data-testid="app"][data-ready="true"]').waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1200);
      await action(page);
      await page.waitForTimeout(450);
      const path = join(outDir, sub, `${name}.png`);
      mkdirSync(dirname(path), { recursive: true });
      await page.screenshot({ path });
      await page.close();
      console.log(path);
    }
    // The 25 % glance is the 1× shot scaled down, the way a person sees it from across the room.
    // (Rendering at deviceScaleFactor 0.25 instead makes the pixel canvas tile its backing store.)
    const small = await browser.newPage({ viewport: { width: 360, height: 225 } });
    const src = readFileSync(join(outDir, '1x', `${name}.png`)).toString('base64');
    await small.setContent(
      `<body style="margin:0"><img style="width:360px;height:225px;display:block" src="data:image/png;base64,${src}"></body>`
    );
    await small.locator('img').evaluate((img) => img.decode());
    const smallPath = join(outDir, 'small', `${name}.png`);
    mkdirSync(dirname(smallPath), { recursive: true });
    await small.screenshot({ path: smallPath });
    await small.close();
    console.log(smallPath);
  }
} finally {
  await browser.close();
  await rs.close();
}
for (const p of problems) console.error(`[ui-shots] ${p}`);
process.exitCode = problems.length ? 1 : 0;
