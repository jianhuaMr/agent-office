/**
 * The real engine inside the real app (demo agents): the office canvas is not blank and fills
 * the window (auto-fit), selection works both ways (list ↔ canvas), hover, double-click →
 * follow, fine zoom in/out (buttons and wheel) and fit, reduced motion, the render loop idles while the
 * window is hidden; the widget draws an island over transparent corners and toggles
 * click-through as the pointer crosses it. Engine state is read through `debugState()`, which
 * the renderer exposes only in E2E runs (`?e2e=1`, src/renderer/src/ui/lib/e2e.ts).
 */
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  FIXTURES,
  agentsOf,
  closeRosterDrawer,
  collectPageErrors,
  launchApp,
  replay,
  setWindowSize,
  shot,
  showRoster,
  waitForLog,
  waitForUi,
  type LaunchedApp,
  type OfficeWindow
} from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface EngineDebug {
  scene: string;
  selected: string | null;
  hovered: string | null;
  followId: string | null;
  scale: number;
  K: number;
  dpr: number;
  auto: boolean;
  paused: boolean;
  reducedMotion: boolean;
  frames: number;
  /** (v0.3.0) wakes of the frame loop, painted or not; what it does now; frames per reason */
  ticks: number;
  tier: 'hidden' | 'motion' | 'ambient' | 'rest';
  roomLive: boolean;
  wakes: Record<'start' | 'state' | 'input' | 'resize' | 'visibility' | 'options' | 'motion' | 'ambient' | 'change' | 'deadline', number>;
  actors: number;
  people: { id: string; atSpot: boolean; hidden: boolean }[];
  hour: number;
  darkness: number;
  /** native scene size in world px (the office map; it changed size in v0.2.0) */
  nativeW: number;
  nativeH: number;
}
type EngineHandle = {
  debugState(): EngineDebug;
  agentScreenRect(id: string): { x: number; y: number; width: number; height: number } | null;
};
type E2EWindow = { __aoEngine?: EngineHandle; __aoWidgetEngine?: EngineHandle };

function engineState(page: Page, widget = false): Promise<EngineDebug | null> {
  return page.evaluate((w) => {
    const g = globalThis as unknown as E2EWindow;
    return (w ? g.__aoWidgetEngine : g.__aoEngine)?.debugState() ?? null;
  }, widget);
}

/** Pixel statistics of a canvas (computed in the page): luminance variance + alpha at the corners / centre. */
function canvasStats(page: Page, selector: string): Promise<{ variance: number; corners: number[]; centerAlpha: number; opaqueShare: number }> {
  return page.evaluate((sel) => {
    type Canvas2D = { width: number; height: number; getContext(k: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } };
    const doc = (globalThis as unknown as { document: { querySelector(s: string): Canvas2D } }).document;
    const c = doc.querySelector(sel);
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    let sq = 0;
    let n = 0;
    let opaque = 0;
    for (let i = 0; i < d.length; i += 16) {
      const l = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      sum += l;
      sq += l * l;
      n++;
      if (d[i + 3]! > 0) opaque++;
    }
    const mean = sum / n;
    const alphaAt = (x: number, y: number): number => d[(y * c.width + x) * 4 + 3]!;
    return {
      variance: sq / n - mean * mean,
      corners: [alphaAt(0, 0), alphaAt(c.width - 1, 0), alphaAt(0, c.height - 1), alphaAt(c.width - 1, c.height - 1)],
      centerAlpha: alphaAt(Math.floor(c.width / 2), Math.floor(c.height / 2)),
      opaqueShare: opaque / n
    };
  }, selector);
}

/** The snapshot says "resting" while the figure can still be walking to the sofa. */
async function waitForRestingFigure(page: Page): Promise<void> {
  await expect
    .poll(async () => (await agentsOf(page)).find((a) => a.id === 'demo-sleepy')?.status, { timeout: 15_000 })
    .toBe('resting');
  await expect
    .poll(async () => (await engineState(page))?.people.find((p) => p.id === 'demo-sleepy'))
    .toMatchObject({ atSpot: true, hidden: false });
}

/** Read the current canvas and figure together again after the drawer closes. */
async function sleepyPoint(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.getByTestId('office-canvas').boundingBox();
  const r = await page.evaluate(() => (globalThis as unknown as E2EWindow).__aoEngine?.agentScreenRect('demo-sleepy') ?? null);
  expect(box).not.toBeNull();
  expect(r).not.toBeNull();
  return { x: box!.x + r!.x + r!.width / 2, y: box!.y + r!.y + r!.height * 0.6 };
}

test('office engine: auto-fit, selection both ways, hover, follow, zoom, reduced motion, idle while hidden', async () => {
  app = await launchApp({ settings: { demoMode: 'on' } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  // a small display can give less (macOS keeps a window inside the screen): the size it got counts
  const size = await setWindowSize(app, page, 1440, 900);

  await expect.poll(async () => (await engineState(page))?.actors ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(6);
  await waitForRestingFigure(page);

  // not blank, and it fills the canvas (FOLLOWUPS 23: no 1x office in a sea of margins)
  const stats = await canvasStats(page, '[data-testid="office-canvas"]');
  expect(stats.variance).toBeGreaterThan(300);
  const st = (await engineState(page))!;
  expect(st).toMatchObject({ scene: 'office', auto: true, paused: false });
  const canvas = (await page.getByTestId('office-canvas').boundingBox())!;
  // the whole office is visible (no side overflows the canvas) and one side fills it well
  const fill = Math.max((st.nativeW * st.scale) / canvas.width, (st.nativeH * st.scale) / canvas.height);
  expect(fill).toBeGreaterThan(0.85);
  expect(fill).toBeLessThanOrEqual(1.002);
  // at 1440x900 well above 1:1; a smaller window (small display) still never draws it at 1:1 or less
  expect(st.scale).toBeGreaterThan(size.width === 1440 && size.height === 900 ? 1.3 : 1);
  await shot(page, `engine-${size.width}x${size.height}.png`);

  // list → engine (below 1100px the list is a drawer over the canvas: closed again before the canvas part)
  const list = await showRoster(page);
  const row = (id: string) => list.locator(`[data-agent-id="${id}"]`);
  await row('demo-coder').click();
  await expect.poll(async () => (await engineState(page))?.selected).toBe('demo-coder');
  await closeRosterDrawer(page);

  // canvas → list (the resting agent does not walk around; a narrow window opens the drawer on the row)
  const sleepy = await sleepyPoint(page);
  await page.mouse.move(sleepy.x, sleepy.y);
  await expect.poll(async () => (await engineState(page))?.hovered).toBe('demo-sleepy');
  // the resting agent has just finished a sheet: a click on the person only selects (OFFICE.md §2.5)
  const deliveryOf = async () => (await agentsOf(page)).find((a) => a.id === 'demo-sleepy')?.delivery;
  const delivered = await deliveryOf();
  expect(delivered).toBeDefined();
  await page.mouse.click(sleepy.x, sleepy.y);
  await expect(row('demo-sleepy')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(async () => (await engineState(page))?.selected).toBe('demo-sleepy');
  await expect(page.getByTestId('delivery-card')).toHaveCount(0);
  await closeRosterDrawer(page);

  // double-click → activate → the camera follows the agent; the delivery is still unseen
  const target = await sleepyPoint(page);
  await page.mouse.dblclick(target.x, target.y);
  await expect.poll(async () => (await engineState(page))?.followId).toBe('demo-sleepy');
  await expect(page.getByTestId('delivery-card')).toHaveCount(0);
  expect((await deliveryOf())?.at).toBe(delivered!.at);
  await expect(page.locator('.ao-follow-chip')).toBeVisible();
  await page.locator('.ao-follow-chip button').click();
  await expect.poll(async () => (await engineState(page))?.followId).toBeNull();

  // empty space → deselect
  await page.mouse.click(canvas.x + 4, canvas.y + canvas.height - 4);
  await expect.poll(async () => (await engineState(page))?.selected).toBeNull();

  // fine zoom (WP7): +/− multiply the scale by ~1.2 (snapped to a whole device pixel within 3%),
  // the wheel by ~1.1 per notch around the cursor, then fit
  const k0 = st.K;
  const near = (k: number | undefined, want: number): boolean => k !== undefined && Math.abs(k - want) <= want * 0.031;
  await page.getByRole('button', { name: '放大' }).click();
  await expect.poll(async () => near((await engineState(page))?.K, k0 * 1.2)).toBe(true);
  expect((await engineState(page))!.auto).toBe(false);
  const k1 = (await engineState(page))!.K;
  await page.getByRole('button', { name: '放大' }).click();
  await expect.poll(async () => near((await engineState(page))?.K, k1 * 1.2)).toBe(true);
  await page.getByRole('button', { name: '缩小' }).click();
  await expect.poll(async () => near((await engineState(page))?.K, k1)).toBe(true);
  const k2 = (await engineState(page))!.K;
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => near((await engineState(page))?.K, k2 * 1.1)).toBe(true);
  await page.getByRole('button', { name: '适应窗口' }).click();
  await expect.poll(async () => (await engineState(page))?.auto).toBe(true);
  expect((await engineState(page))!.K).toBeCloseTo(k0, 6);

  // settings reach the engine
  await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.updateSettings({ reducedMotion: true }));
  await expect.poll(async () => (await engineState(page))?.reducedMotion).toBe(true);

  // the clock drives day / night (no fixed time in this run)
  const hour = await page.evaluate(() => new Date().getHours() + new Date().getMinutes() / 60);
  expect(Math.abs((await engineState(page))!.hour - hour)).toBeLessThan(0.1);

  // hidden window: the render loop stops; shown again: it resumes. A page Playwright is attached
  // to always reports 'visible' (plain Electron does report 'hidden' after win.hide()), so the
  // visibility change the app reacts to is simulated here.
  const setHidden = (hidden: boolean): Promise<void> =>
    page.evaluate((h) => {
      const doc = (globalThis as unknown as { document: { dispatchEvent(e: unknown): boolean } }).document;
      Object.defineProperty(doc, 'hidden', { configurable: true, get: () => h });
      Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
      doc.dispatchEvent(new (globalThis as unknown as { Event: new (t: string) => unknown }).Event('visibilitychange'));
    }, hidden);
  await setHidden(true);
  await expect.poll(async () => (await engineState(page))?.paused).toBe(true);
  const f0 = (await engineState(page))!.frames;
  // (v0.3.0) not even a wake of the loop while hidden
  const t0 = (await engineState(page))!.ticks;
  await page.waitForTimeout(1500);
  expect((await engineState(page))!.frames).toBe(f0);
  expect((await engineState(page))!.ticks).toBe(t0);
  expect((await engineState(page))!.tier).toBe('hidden');
  await setHidden(false);
  await expect.poll(async () => (await engineState(page))?.paused).toBe(false);
  await expect.poll(async () => (await engineState(page))!.frames).toBeGreaterThan(f0 + 5);

  // a replayed transcript (lead + subagent intern) joins the demo agents in the scene
  const LEAD = '22222222-2222-4222-8222-222222222222';
  const SUB = `${LEAD}/a1b2c3d4e5f6a7b8c`;
  const replayed = replay(app, join(FIXTURES, 'todo-and-subagent', `${LEAD}.jsonl`), ['--speed', '4', '--max-gap', '1.5']);
  const onScreen = (id: string) => page.evaluate((x) => (globalThis as unknown as E2EWindow).__aoEngine?.agentScreenRect(x) !== null, id);
  await expect.poll(() => onScreen(LEAD), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => onScreen(SUB), { timeout: 20_000 }).toBe(true);
  await showRoster(page);
  await row(LEAD).click();
  await expect.poll(async () => (await engineState(page))?.selected).toBe(LEAD);
  await replayed;

  expect(pageErrors).toEqual([]);
});

/** Simulate the page being hidden / shown (a page Playwright is attached to always reports 'visible'). */
function setPageHidden(page: Page, hidden: boolean): Promise<void> {
  return page.evaluate((h) => {
    const doc = (globalThis as unknown as { document: { dispatchEvent(e: unknown): boolean } }).document;
    Object.defineProperty(doc, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    doc.dispatchEvent(new (globalThis as unknown as { Event: new (t: string) => unknown }).Event('visibilitychange'));
  }, hidden);
}

test('(v0.3.0) on-demand frames: a static office paints nothing, a change is painted at once, walking is capped, hidden sleeps', async () => {
  // nobody connected: an empty office (no demo)
  app = await launchApp();
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  const size = await setWindowSize(app, page, 1280, 800);

  // The window reaches its requested size before ResizeObserver updates the backing store.
  // 'rest' is also the initial tier, before the first state update has been painted.
  const canvas = page.getByTestId('office-canvas');
  const canvasSized = () => canvas.evaluate((el) => {
    const c = el as unknown as { width: number; height: number; getBoundingClientRect(): { width: number; height: number } };
    const { devicePixelRatio } = globalThis as unknown as { devicePixelRatio: number };
    const rect = c.getBoundingClientRect();
    return c.width === Math.round(rect.width * devicePixelRatio) && c.height === Math.round(rect.height * devicePixelRatio);
  });
  await expect.poll(canvasSized, { timeout: 10_000 }).toBe(true);
  await expect.poll(async () => (await engineState(page))?.wakes.state, { timeout: 10_000 }).toBeGreaterThan(0);
  // a static scene settles to rest within a few seconds …
  await expect.poll(async () => (await engineState(page))?.tier, { timeout: 10_000 }).toBe('rest');
  const s0 = (await engineState(page))!;
  expect(s0.wakes.start).toBe(1);
  await page.waitForTimeout(4000);
  const s1 = (await engineState(page))!;
  // … and then paints ~0 frames per second (one may fall on a new minute's daylight) while the
  // loop is asleep: about one probe of the simulation per second, not a wake per display frame
  expect(s1.frames - s0.frames).toBeLessThanOrEqual(1);
  expect(s1.ticks - s0.ticks).toBeLessThanOrEqual(8);
  expect(s1.roomLive).toBe(false);
  expect(s1.tier).toBe('rest');

  // a change from outside is painted on the next frame: zoom in, fit again
  await page.getByRole('button', { name: '放大' }).click();
  await expect.poll(async () => (await engineState(page))!.frames, { timeout: 2000 }).toBeGreaterThan(s1.frames);
  await expect.poll(async () => (await engineState(page))?.auto, { timeout: 2000 }).toBe(false);
  await page.getByRole('button', { name: '适应窗口' }).click();
  await expect.poll(async () => (await engineState(page))?.auto).toBe(true);
  // a resize too
  const { frames: f1, wakes } = (await engineState(page))!;
  // On a small display two large requests can be clamped to the same size.
  await setWindowSize(app, page, Math.max(960, size.width - 80), Math.max(600, size.height - 40));
  await expect.poll(async () => (await engineState(page))!.frames, { timeout: 2000 }).toBeGreaterThan(f1);
  await expect.poll(async () => (await engineState(page))!.wakes.resize, { timeout: 2000 }).toBeGreaterThan(wakes.resize);
  await expect.poll(canvasSized, { timeout: 2000 }).toBe(true);
  await expect.poll(async () => (await engineState(page))?.tier, { timeout: 10_000 }).toBe('rest');

  // someone arrives: the arrival is painted, the walk runs at most at the motion cap (30 fps)
  const before = (await engineState(page))!;
  const t0 = Date.now();
  const replayed = replay(app, join(FIXTURES, 'basic-cli.jsonl'), ['--speed', '4', '--max-gap', '1.5']);
  await expect.poll(async () => (await engineState(page))?.actors ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
  await expect.poll(async () => (await engineState(page))!.wakes.motion, { timeout: 20_000 }).toBeGreaterThan(before.wakes.motion + 5);
  await replayed;
  const after = (await engineState(page))!;
  const seconds = (Date.now() - t0) / 1000;
  expect(after.wakes.state).toBeGreaterThan(before.wakes.state);
  expect(after.frames - before.frames).toBeLessThanOrEqual(Math.ceil(seconds * 31) + 5);

  // hidden: no frames and no wakes at all; shown again: painted at once
  await setPageHidden(page, true);
  await expect.poll(async () => (await engineState(page))?.tier).toBe('hidden');
  const h0 = (await engineState(page))!;
  await page.waitForTimeout(1500);
  const h1 = (await engineState(page))!;
  expect(h1.frames).toBe(h0.frames);
  expect(h1.ticks).toBe(h0.ticks);
  await setPageHidden(page, false);
  await expect.poll(async () => (await engineState(page))!.wakes.visibility, { timeout: 2000 }).toBeGreaterThan(h1.wakes.visibility);
  expect((await engineState(page))!.frames).toBeGreaterThan(h1.frames);

  expect(pageErrors).toEqual([]);
});

test('narrow window (a small display): the roster is a drawer; a click on a person opens it, a double-click follows them', async () => {
  app = await launchApp({ settings: { demoMode: 'on' } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await setWindowSize(app, page, 960, 600); // the minimum window size: below the 1100px side-panel breakpoint
  await expect(page.getByTestId('app')).toHaveClass(/is-narrow/);
  await expect(page.getByTestId('side-panel')).toHaveCount(0);
  await expect(page.getByTestId('toggle-panel')).toHaveAttribute('aria-pressed', 'false');

  await expect.poll(async () => (await engineState(page))?.actors ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(6);
  await waitForRestingFigure(page);
  const drawer = page.locator('.ao-panel.is-drawer');

  // a click on a person selects them and opens the drawer on their row and detail
  const sleepy = await sleepyPoint(page);
  await page.mouse.click(sleepy.x, sleepy.y);
  await expect.poll(async () => (await engineState(page))?.selected).toBe('demo-sleepy');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('agent-list').locator('[data-agent-id="demo-sleepy"]')).toHaveAttribute('aria-selected', 'true');
  await expect(drawer.getByTestId('agent-detail')).toBeVisible();
  await shot(page, 'engine-960x600-drawer.png');

  // a double-click on a person follows them: the drawer does not open over the canvas in between
  await closeRosterDrawer(page);
  const target = await sleepyPoint(page);
  await page.mouse.dblclick(target.x, target.y);
  await expect.poll(async () => (await engineState(page))?.followId).toBe('demo-sleepy');
  await expect(page.locator('.ao-follow-chip')).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(drawer).toHaveCount(0);

  // the top bar's toggle opens the whole roster
  const list = await showRoster(page);
  await expect.poll(() => list.locator('li.ao-row').count()).toBeGreaterThanOrEqual(5);

  expect(pageErrors).toEqual([]);
});

test('widget engine: island over transparent corners, click-through follows the pointer', async () => {
  // the mini-office form (a first enable on one display would pick the roster form)
  app = await launchApp({
    settings: {
      demoMode: 'on',
      widget: {
        enabled: false,
        alwaysOnTop: true,
        clickThrough: true,
        scale: 2,
        form: 'office',
        placed: true,
        placement: { anchor: 'bottom-right', offsetX: 16, offsetY: 16 },
        rosterMax: 8,
        awayDigest: true
      }
    }
  });
  const page = await app.mainWindow();
  await waitForUi(page);
  const opened = app.electronApp.waitForEvent('window');
  await page.getByTestId('toggle-widget').click();
  const widget = await opened;
  await widget.waitForLoadState('domcontentloaded');
  const widgetErrors = collectPageErrors(widget);
  await expect.poll(async () => (await engineState(widget, true))?.actors ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
  await widget.waitForTimeout(1500);

  const st = (await engineState(widget, true))!;
  expect(st).toMatchObject({ scene: 'widget', auto: false, paused: false });
  // (v0.3.0) the widget runs the same on-demand loop: at most its 15 fps cap, never a frame per display refresh
  expect(st.wakes.start).toBe(1);
  expect(['motion', 'ambient', 'rest']).toContain(st.tier);
  const w0 = Date.now();
  await widget.waitForTimeout(2000);
  const st2 = (await engineState(widget, true))!;
  expect(st2.frames - st.frames).toBeLessThanOrEqual(Math.ceil(((Date.now() - w0) / 1000) * 15) + 2);
  const stats = await canvasStats(widget, 'canvas');
  expect(stats.corners).toEqual([0, 0, 0, 0]);
  expect(stats.centerAlpha).toBe(255);
  expect(stats.opaqueShare).toBeGreaterThan(0.4);
  expect(stats.opaqueShare).toBeLessThan(0.95);
  expect(stats.variance).toBeGreaterThan(200);

  // pointer over the island → interactive; over a transparent corner → click-through again
  const box = (await widget.locator('canvas').boundingBox())!;
  await widget.mouse.move(box.x + box.width / 2, box.y + box.height * 0.55);
  await waitForLog(app, /widget interactive: true/);
  await widget.mouse.move(box.x + 2, box.y + 2);
  await waitForLog(app, /widget interactive: false/);

  // right click on the island → the widget's context menu
  await widget.mouse.click(box.x + box.width / 2, box.y + box.height * 0.55, { button: 'right' });
  await waitForLog(app, /widget menu/);

  // (v0.3.0) it runs without background throttling, which alone would keep its page "visible"
  // while the window is hidden: hidden, throttling is back on (the page then reports itself hidden
  // and the engine stops drawing — a page Playwright is attached to always reports 'visible', so
  // that part is not observable here); shown again, it is off
  const widgetWindow = (show: boolean | null): Promise<boolean> =>
    app!.electronApp.evaluate(({ BrowserWindow }, s) => {
      const w = BrowserWindow.getAllWindows().find((b) => !b.isDestroyed() && b.webContents.getURL().includes('widget'))!;
      if (s === true) w.showInactive();
      else if (s === false) w.hide();
      return w.webContents.getBackgroundThrottling();
    }, show);
  expect(await widgetWindow(null)).toBe(false);
  await widgetWindow(false);
  await expect.poll(() => widgetWindow(null)).toBe(true);
  await widgetWindow(true);
  await expect.poll(() => widgetWindow(null)).toBe(false);
  await expect.poll(async () => (await engineState(widget, true))?.paused).toBe(false);

  expect(widgetErrors).toEqual([]);
});
