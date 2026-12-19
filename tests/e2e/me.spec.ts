/**
 * (v0.3.0) Me in the office (docs/OFFICE.md §8.2, §8.5), end to end: my figure sits at my desk
 * with the "我" tag; a fake idle source (E2E mode: the real idle time of a test display that gets
 * no input only grows) empties the chair after 5 minutes without input and the collaboration
 * record hears it; the tray's "勿扰" puts headphones on my figure, the tray and Settings → 我 say
 * the same line, the end is stored; a name typed in Settings becomes the tag. Checked on the
 * engine's debug state, the tray model and settings.json; screenshots of my seat go to
 * artifacts/screenshots/me/.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { collectPageErrors, launchApp, SCREENSHOT_DIR, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface MeDebug {
  name: string;
  seated: boolean;
  headphones: boolean;
  dnd: boolean;
}
type E2EWindow = {
  __aoEngine?: { debugState(): { me: MeDebug | null }; agentScreenRect(id: string): { x: number; y: number; width: number; height: number } | null };
};
type MainGlobals = {
  __aoTrayAction?: (a: string) => void;
  __aoTrayModel?: () => { kind: string; label?: string; items?: { kind: string; label?: string; action?: string; enabled?: boolean }[] }[];
  __aoSetIdleSeconds?: (sec: number) => void;
  __aoMePower?: (event: string) => void;
  __aoMeState?: () => { present: boolean | null };
};

const me = (page: Page): Promise<MeDebug | null> => page.evaluate(() => (globalThis as unknown as E2EWindow).__aoEngine?.debugState().me ?? null);

/** where my figure is drawn (CSS px in the canvas), taken while seated: the away picture uses it too */
let seatAt: { x: number; y: number } | null = null;

/**
 * The canvas' own pixels around my desk (not the window: the empty office's card covers the
 * canvas in the window), 3x, into artifacts/screenshots/me/<name>.
 */
async function seatShot(page: Page, name: string): Promise<void> {
  const dir = join(SCREENSHOT_DIR, 'me');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  seatAt ??= await page.evaluate(() => {
    const a = (globalThis as unknown as E2EWindow).__aoEngine?.agentScreenRect('@me');
    return a ? { x: a.x + a.width / 2, y: a.y + a.height / 2 } : null;
  });
  const png = await page.evaluate(async (at) => {
    // page globals, typed here (the e2e tsconfig has no DOM library)
    interface Cv {
      width: number;
      height: number;
      getBoundingClientRect(): { width: number };
      getContext(k: '2d'): { imageSmoothingEnabled: boolean; drawImage(...a: unknown[]): void };
      toDataURL(t: string): string;
    }
    const g = globalThis as unknown as {
      requestAnimationFrame(cb: () => void): void;
      document: { querySelector(sel: string): Cv | null; createElement(tag: 'canvas'): Cv };
    };
    // the change is painted on the next frames (on-demand frames)
    for (let i = 0; i < 3; i++) await new Promise((r) => g.requestAnimationFrame(() => r(null)));
    const c = g.document.querySelector('[data-testid="office-canvas"]')!;
    const k = c.width / c.getBoundingClientRect().width;
    const w = 140;
    const h = 110;
    const x = Math.max(0, Math.round(((at?.x ?? c.width / k / 2) - w / 2) * k));
    const y = Math.max(0, Math.round(((at?.y ?? c.height / k / 2) - h / 2 - 10) * k));
    const out = g.document.createElement('canvas');
    out.width = w * 3;
    out.height = h * 3;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(c, x, y, w * k, h * k, 0, 0, w * 3, h * 3);
    return out.toDataURL('image/png');
  }, seatAt);
  writeFileSync(join(dir, name), Buffer.from(png.slice(png.indexOf(',') + 1), 'base64'));
}

test('my seat: present, away after 5 minutes idle, back; do-not-disturb from the tray puts headphones on', async () => {
  test.setTimeout(90_000);
  app = await launchApp();
  const { electronApp } = app;
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);

  // seated, "我", no headphones
  await expect.poll(() => me(page), { timeout: 20_000 }).toEqual({ name: '我', seated: true, headphones: false, dnd: false });
  await seatShot(page, 'present.png');

  // 5 minutes without input: the chair is empty; the collaboration record hears it
  await electronApp.evaluate((_e, sec) => (globalThis as unknown as MainGlobals).__aoSetIdleSeconds!(sec), 301);
  await expect.poll(async () => (await me(page))?.seated, { timeout: 10_000 }).toBe(false);
  await expect
    .poll(() => page.evaluate(async () => (await (globalThis as unknown as OfficeWindow).office.getInitialState()).agents.collab?.me.presence))
    .toBe('away');
  await seatShot(page, 'away.png');

  // input again: back at the desk
  await electronApp.evaluate((_e, sec) => (globalThis as unknown as MainGlobals).__aoSetIdleSeconds!(sec), 0);
  await expect.poll(async () => (await me(page))?.seated, { timeout: 10_000 }).toBe(true);
  // a locked screen is away at once, unlocked is back
  await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoMePower!('lock-screen'));
  await expect.poll(async () => (await me(page))?.seated, { timeout: 10_000 }).toBe(false);
  await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoMePower!('unlock-screen'));
  await expect.poll(async () => (await me(page))?.seated, { timeout: 10_000 }).toBe(true);

  // do-not-disturb for an hour from the tray
  const before = Date.now();
  await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoTrayAction!('dnd:hour'));
  await expect.poll(() => me(page), { timeout: 10_000 }).toMatchObject({ seated: true, headphones: true, dnd: true });
  await seatShot(page, 'dnd.png');
  const state = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getMeState!());
  expect(state.dnd.active).toBe(true);
  expect(state.dnd.source).toBe('manual');
  expect(state.dnd.until! - before).toBeGreaterThanOrEqual(3_600_000 - 5_000);
  // the tray says until when, in the same words as Settings → 我
  const model = await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoTrayModel!());
  const line = model[1]?.label ?? '';
  expect(line).toMatch(/^勿扰中（到(明天)? \d\d:\d\d）$/);
  const sub = model.find((i) => i.kind === 'submenu');
  expect(sub?.items?.find((i) => i.action === 'dnd:off')?.enabled).toBe(true);
  // stored (a timed one survives a restart)
  await expect
    .poll(() => (JSON.parse(readFileSync(join(app!.userDataDir, 'settings.json'), 'utf8')) as { dnd?: { until?: number } }).dnd?.until ?? 0, { timeout: 5_000 })
    .toBe(state.dnd.until);

  // Settings → 我: the same line; a name typed there becomes the tag
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-me').click();
  await expect(page.getByTestId('me-dnd-line')).toHaveText(line);
  await page.getByTestId('me-name').fill('小测');
  await page.getByTestId('me-name').blur();
  await expect.poll(async () => (await me(page))?.name, { timeout: 10_000 }).toBe('小测');
  await page.screenshot({ path: join(SCREENSHOT_DIR, 'me', 'settings-me.png') });
  await page.getByTestId('me-dnd-end').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SCREENSHOT_DIR, 'me', 'settings-me-dnd.png') });

  // off from the tray: the headphones come off, Settings says so
  await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoTrayAction!('dnd:off'));
  await expect.poll(async () => (await me(page))?.headphones, { timeout: 10_000 }).toBe(false);
  await expect(page.getByTestId('me-dnd-line')).toContainText('现在没有勿扰');

  expect(pageErrors).toEqual([]);
});

test('presence off in Settings: my figure always sits, idle time is not read', async () => {
  test.setTimeout(60_000);
  app = await launchApp({ settings: { me: { name: '', presence: false } } });
  const { electronApp } = app;
  const page = await app.mainWindow();
  await waitForUi(page);
  await expect.poll(async () => (await me(page))?.seated, { timeout: 20_000 }).toBe(true);
  // the poll runs synchronously in main and returns without reading anything: decided when this returns
  await electronApp.evaluate((_e, sec) => (globalThis as unknown as MainGlobals).__aoSetIdleSeconds!(sec), 3600);
  expect((await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoMeState!())).present).toBe(null);
  const state = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getMeState!());
  expect(state.present).toBe(null);
  expect((await me(page))?.seated).toBe(true);
});
