/**
 * Board mode (副屏模式, docs/BOARD.md):
 *  - turned on for an explicit display (here the only one) it opens a frameless, unfocused window
 *    over that display's work area; the main window keeps its bounds; the office is drawn at a
 *    whole K; the read-only strip shows its three groups; nothing on the page is focusable
 *  - Esc leaves and persists `board.enabled: false`; the tray item toggles it
 *  - clicks and wheel turns on the board acknowledge nothing
 *  - demo people are marked as demo on their rows and by a badge on the board
 *  - its display going away destroys the window and waits (still enabled); the display coming
 *    back (a new id, same name and size) brings it back and saves the new id
 *
 * Displays other than the one Xvfb has are simulated with the controller's E2E hook.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { BoardStatus, Settings } from '../../src/shared/types';
import { agentsOf, collectPageErrors, launchApp, waitForLog, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FakeDisplay {
  id: number;
  label: string;
  bounds: Rect;
  workArea: Rect;
  scaleFactor: number;
  internal: boolean;
  primary: boolean;
}

type MainGlobals = {
  __aoTrayAction?: (a: string) => void;
  __aoBoardFakeDisplays?: (list: FakeDisplay[] | null, event?: string) => void;
  __aoBoardState?: () => { phase: string; shownOn?: number };
};

const isBoard = (p: Page): boolean => /board\.html/.test(p.url());

function boardWindow(electronApp: ElectronApplication): Promise<{ bounds: Rect; focused: boolean; frameless: boolean } | null> {
  return electronApp.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((b) => !b.isDestroyed() && b.webContents.getURL().includes('board.html'));
    if (!w) return null;
    // a frameless window has no native frame: its content size is its window size
    const [cw, ch] = w.getContentSize();
    const b = w.getBounds();
    return { bounds: b, focused: w.isFocused(), frameless: cw === b.width && ch === b.height };
  });
}

function primaryDisplay(electronApp: ElectronApplication): Promise<{ id: number; workArea: Rect; bounds: Rect; scaleFactor: number; label: string }> {
  return electronApp.evaluate(({ screen }) => {
    const d = screen.getPrimaryDisplay();
    return { id: d.id, workArea: d.workArea, bounds: d.bounds, scaleFactor: d.scaleFactor, label: d.label ?? '' };
  });
}

function mainBounds(electronApp: ElectronApplication): Promise<Rect> {
  return electronApp.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((b) => !b.isDestroyed() && /index\.html/.test(b.webContents.getURL()));
    if (!w) throw new Error('no main window');
    return w.getBounds();
  });
}

async function boardPage(electronApp: ElectronApplication): Promise<Page> {
  await expect.poll(() => electronApp.windows().some(isBoard), { timeout: 15_000 }).toBe(true);
  const page = electronApp.windows().find(isBoard)!;
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('[data-testid="board"][data-ready="true"]')).toBeVisible({ timeout: 20_000 });
  return page;
}

const boardWindowCount = (electronApp: ElectronApplication): Promise<number> =>
  electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents.getURL().includes('board.html')).length);

const settingsOf = (page: Page): Promise<Settings> => page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getSettings());

test('explicit display: frameless, unfocused, over the work area; whole K; strip groups; Esc leaves and persists', async () => {
  app = await launchApp({ settings: { demoMode: 'on' } });
  const electronApp = app.electronApp;
  const main = await app.mainWindow();
  await waitForUi(main);
  const before = await mainBounds(electronApp);
  const primary = await primaryDisplay(electronApp);

  // nothing to put it on unless picked: the only display is not chosen automatically
  const none = await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setBoard!(true));
  expect(none).toEqual({ phase: 'off', reason: 'no-display' } satisfies BoardStatus);
  expect(await boardWindowCount(electronApp)).toBe(0);

  const displays = await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.boardDisplays!());
  expect(displays.map((d) => d.id)).toContain(primary.id);
  expect(displays.find((d) => d.id === primary.id)?.primary).toBe(true);

  const status = await main.evaluate((id) => (globalThis as unknown as OfficeWindow).office.setBoard!(true, id), primary.id);
  expect(status.phase).toBe('shown');
  expect(status.display?.id).toBe(primary.id);
  const board = await boardPage(electronApp);
  const errors = collectPageErrors(board);
  await waitForLog(app, /\[shell\] board: shown on #\d+ ".*" \d+x\d+ at -?\d+,-?\d+/);

  const win = await boardWindow(electronApp);
  expect(win).not.toBeNull();
  // asked for exactly the work area (the log line above says so); under X11 a window the size of
  // the whole screen can come out 1 px smaller, which is the window system's doing, not the board's
  expect({ x: win!.bounds.x, y: win!.bounds.y }).toEqual({ x: primary.workArea.x, y: primary.workArea.y });
  expect(Math.abs(win!.bounds.width - primary.workArea.width)).toBeLessThanOrEqual(process.platform === 'linux' ? 1 : 0);
  expect(Math.abs(win!.bounds.height - primary.workArea.height)).toBeLessThanOrEqual(process.platform === 'linux' ? 1 : 0);
  const shown = await waitForLog(app, /\[shell\] board: shown on /);
  expect(shown).toContain(`${primary.workArea.width}x${primary.workArea.height} at ${primary.workArea.x},${primary.workArea.y}`);
  expect(win!.frameless).toBe(true);
  expect(win!.focused).toBe(false);
  // the main window is not moved off the primary display (there is nowhere else to go)
  expect(await mainBounds(electronApp)).toEqual(before);

  expect(await board.evaluate(() => (globalThis as unknown as OfficeWindow).office.windowKind)).toBe('board');
  const k = Number(await board.getByTestId('board').getAttribute('data-k'));
  expect(Number.isInteger(k) && k >= 1).toBe(true);
  // the engine draws at the same whole K
  await expect
    .poll(() => board.evaluate(() => (globalThis as unknown as { __aoBoardEngine?: { debugState(): { K: number } } }).__aoBoardEngine?.debugState().K ?? 0))
    .toBe(k);
  // (v0.3.0) the same on-demand frame loop as the office and the widget, under the board's 20 fps cap
  type BoardFrames = { frames: number; ticks: number; tier: string; paused: boolean; wakes: { start: number } };
  const frames = (): Promise<BoardFrames | null> =>
    board.evaluate(() => (globalThis as unknown as { __aoBoardEngine?: { debugState(): BoardFrames } }).__aoBoardEngine?.debugState() ?? null);
  // shown inactive and never focused, it still paints its first frame by itself, and exactly one
  // for 'start' (on a failure the whole state is printed: 'hidden' / paused means the page took
  // itself for hidden, ticks 0 while not hidden means no animation frame came)
  await expect
    .poll(frames, { timeout: 5000, message: 'the unfocused board paints its first frame' })
    .toEqual(expect.objectContaining({ paused: false, wakes: expect.objectContaining({ start: 1 }) }));
  const b0 = (await frames())!;
  expect(b0.frames).toBeGreaterThan(0);
  expect(['motion', 'ambient', 'rest']).toContain(b0.tier);
  // (v0.3.0) no background throttling while shown (an unfocused page must not be treated as a
  // background one); hidden, it is back on and the engine stops; shown again, off and painting
  const boardThrottling = (show: boolean | null): Promise<boolean> =>
    electronApp.evaluate(({ BrowserWindow }, s) => {
      const w = BrowserWindow.getAllWindows().find((b) => !b.isDestroyed() && b.webContents.getURL().includes('board.html'))!;
      if (s === true) w.showInactive();
      else if (s === false) w.hide();
      return w.webContents.getBackgroundThrottling();
    }, show);
  expect(await boardThrottling(null)).toBe(false);
  const bt0 = Date.now();
  await board.waitForTimeout(2000);
  expect((await frames())!.frames - b0.frames).toBeLessThanOrEqual(Math.ceil(((Date.now() - bt0) / 1000) * 20) + 2);

  const strip = board.getByTestId('board-strip');
  await expect(strip).toBeVisible();
  for (const g of ['needs', 'busy', 'done']) await expect(strip.locator(`[data-group="${g}"]`)).toHaveCount(1);
  await expect(strip.locator('[data-group="busy"] .ao-board-row').first()).toBeVisible({ timeout: 20_000 });
  // demo on: everyone here is invented, and the board says so on the board and on every row
  await expect(board.getByTestId('board-demo')).toHaveText(/^演示中 · \d+ 位演示员工$/);
  await expect(strip.locator('[data-group="needs"] .ao-board-row').first()).toBeVisible({ timeout: 20_000 });
  for (const row of await strip.locator('.ao-board-row').all()) {
    await expect(row).toHaveAttribute('data-demo', 'true');
    await expect(row.getByTestId('board-row-demo')).toHaveText('演示');
  }
  // read-only: nothing to click or tab to, the canvas takes no pointer input
  expect(await board.locator('button, a, input, select, textarea, [tabindex]').count()).toBe(0);
  expect(await board.locator('canvas').first().evaluate((c) => (globalThis as unknown as { getComputedStyle(e: unknown): { pointerEvents: string } }).getComputedStyle(c).pointerEvents)).toBe('none');

  await boardThrottling(false);
  await expect.poll(() => boardThrottling(null)).toBe(true);
  const hidden = (await frames())!;
  await boardThrottling(true);
  await expect.poll(() => boardThrottling(null)).toBe(false);
  // shown again it goes on painting, without taking focus (that the page reports itself hidden
  // in between is not observable here: a page Playwright is attached to always reports 'visible')
  await expect.poll(async () => (await frames())!.frames, { timeout: 5000 }).toBeGreaterThan(hidden.frames);
  expect(await boardWindow(electronApp).then((w) => w?.focused)).toBe(false);

  // Esc leaves: the window is destroyed and the setting saved off
  // (keydown alone: the window is gone before a keyup could reach it)
  await board.keyboard.down('Escape').catch(() => {});
  await expect.poll(() => boardWindowCount(electronApp)).toBe(0);
  await expect.poll(async () => (await settingsOf(main)).board?.enabled).toBe(false);
  // the display is remembered for next time
  expect((await settingsOf(main)).board?.display?.id).toBe(primary.id);
  expect(errors).toEqual([]);
});

test('the tray item toggles it; clicks on the board acknowledge nothing', async () => {
  app = await launchApp({ settings: { demoMode: 'on' } });
  const electronApp = app.electronApp;
  const main = await app.mainWindow();
  await waitForUi(main);
  const primary = await primaryDisplay(electronApp);
  await main.evaluate((id) => (globalThis as unknown as OfficeWindow).office.setBoard!(true, id), primary.id);
  const board = await boardPage(electronApp);
  await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setBoard!(false));
  await expect.poll(() => boardWindowCount(electronApp)).toBe(0);

  // tray: on (to the remembered display), then off
  await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoTrayAction!('toggleBoard'));
  const again = await boardPage(electronApp);
  expect(board.isClosed()).toBe(true);
  await expect.poll(async () => (await settingsOf(main)).board?.enabled).toBe(true);

  // demo agents with a delivery: clicking all over the board (and scrolling) does not mark them seen
  await expect.poll(async () => (await agentsOf(main)).filter((a) => a.delivery).length, { timeout: 20_000 }).toBeGreaterThan(0);
  const delivered = (await agentsOf(main)).filter((a) => a.delivery).map((a) => [a.id, a.delivery!.at] as const);
  const size = await again.evaluate(() => {
    const g = globalThis as unknown as { innerWidth: number; innerHeight: number };
    return { w: g.innerWidth, h: g.innerHeight };
  });
  for (let y = 0.1; y < 1; y += 0.2) {
    for (let x = 0.1; x < 1; x += 0.2) {
      await again.mouse.click(Math.round(size.w * x), Math.round(size.h * y));
      await again.mouse.dblclick(Math.round(size.w * x), Math.round(size.h * y));
    }
  }
  await again.mouse.wheel(0, -400);
  await again.waitForTimeout(500);
  const after = new Map((await agentsOf(main)).map((a) => [a.id, a]));
  for (const [id, at] of delivered) {
    const a = after.get(id);
    // a demo agent that started a new turn may have cleared its own delivery; nobody else did
    if (!a || a.status === 'working' || a.status === 'waiting') continue;
    expect(a.delivery?.at, `delivery of ${id}`).toBe(at);
  }

  await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoTrayAction!('toggleBoard'));
  await expect.poll(() => boardWindowCount(electronApp)).toBe(0);
  await expect.poll(async () => (await settingsOf(main)).board?.enabled).toBe(false);
});

test('display lost: window destroyed, waiting, still on; back with a new id: shown again, new id saved; main moved off it', async () => {
  app = await launchApp();
  const electronApp = app.electronApp;
  const main = await app.mainWindow();
  await waitForUi(main);
  const primary = await primaryDisplay(electronApp);
  const P: FakeDisplay = { ...primary, internal: true, primary: true };
  const second = (id: number): FakeDisplay => ({
    id,
    label: 'Second Display',
    bounds: { x: primary.bounds.x + primary.bounds.width, y: 0, width: 1180, height: 820 },
    workArea: { x: primary.bounds.x + primary.bounds.width, y: 24, width: 1180, height: 796 },
    scaleFactor: 2,
    internal: false,
    primary: false
  });
  const fake = (list: FakeDisplay[] | null, event?: string): Promise<void> =>
    electronApp.evaluate((_e, [l, ev]) => (globalThis as unknown as MainGlobals).__aoBoardFakeDisplays!(l, ev), [list, event] as const);
  const phase = (): Promise<string> => electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoBoardState!().phase);

  // the main window sits on the second display: turning the board on there moves it to the primary
  await fake([P, second(501)], 'display-added');
  await electronApp.evaluate(({ BrowserWindow }, r) => {
    const w = BrowserWindow.getAllWindows().find((b) => /index\.html/.test(b.webContents.getURL()))!;
    w.setBounds(r);
  }, { x: second(501).workArea.x + 40, y: 60, width: 900, height: 600 });

  // no display picked: the second display is the automatic choice
  const status = await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setBoard!(true));
  expect(status).toMatchObject({ phase: 'shown', display: { id: 501, label: 'Second Display', width: 1180, height: 820 } });
  await boardPage(electronApp);
  expect((await boardWindow(electronApp))!.bounds).toEqual(second(501).workArea);
  await expect
    .poll(async () => {
      const m = await mainBounds(electronApp);
      return m.x >= primary.workArea.x && m.x + m.width <= primary.workArea.x + primary.workArea.width;
    })
    .toBe(true);
  expect((await settingsOf(main)).board).toEqual({ enabled: true, display: { id: 501, label: 'Second Display', width: 1180, height: 820, scaleFactor: 2 } });

  // the display goes away: the window is destroyed right away, board mode stays on and waits
  await fake([P], 'display-removed');
  await expect.poll(() => boardWindowCount(electronApp)).toBe(0);
  expect(await phase()).toBe('waiting');
  expect((await settingsOf(main)).board?.enabled).toBe(true);
  expect(await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.boardStatus!())).toMatchObject({ phase: 'waiting' });
  await waitForLog(app, /\[shell\] board: display-removed \(shown\); displays: #\d+ /);
  // Settings says the same, live
  await main.getByTestId('open-settings').click();
  await main.getByTestId('settings-tab-widget').click();
  await expect(main.getByTestId('board-status')).toHaveText('等待显示器连接：Second Display · 1180×820');

  // a different display arriving is not the board's: it keeps waiting
  await fake([P, { ...second(600), label: 'Other Monitor', bounds: { ...second(600).bounds, width: 1920, height: 1080 } }], 'display-added');
  await new Promise((r) => setTimeout(r, 2_000));
  expect(await phase()).toBe('waiting');
  expect(await boardWindowCount(electronApp)).toBe(0);

  // it comes back with a new id (same name and size): shown again after the display settles
  await fake([P, second(777)], 'display-added');
  await expect.poll(phase, { timeout: 10_000 }).toBe('shown');
  await boardPage(electronApp);
  await expect.poll(async () => (await settingsOf(main)).board?.display?.id).toBe(777);
  await expect(main.getByTestId('board-status')).toHaveText('正在显示：Second Display · 1180×820');
  expect((await settingsOf(main)).board?.enabled).toBe(true);

  await fake(null);
});

test('"automatic" picked in Settings moves the board off a saved primary display; a plain re-enter keeps it', async () => {
  app = await launchApp();
  const electronApp = app.electronApp;
  const main = await app.mainWindow();
  await waitForUi(main);
  const primary = await primaryDisplay(electronApp);
  const P: FakeDisplay = { ...primary, internal: true, primary: true };
  const second: FakeDisplay = {
    id: 601,
    label: 'Second Display',
    bounds: { x: primary.bounds.x + primary.bounds.width, y: 0, width: 1180, height: 820 },
    workArea: { x: primary.bounds.x + primary.bounds.width, y: 24, width: 1180, height: 796 },
    scaleFactor: 2,
    internal: false,
    primary: false
  };
  await electronApp.evaluate((_e, l) => (globalThis as unknown as MainGlobals).__aoBoardFakeDisplays!(l, 'display-added'), [P, second]);

  // picked the primary display explicitly; a plain re-enter (as the tray does) keeps it there
  await main.evaluate((id) => (globalThis as unknown as OfficeWindow).office.setBoard!(true, id), primary.id);
  await boardPage(electronApp);
  expect((await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setBoard!(true))).display?.id).toBe(primary.id);

  // Settings: picking "automatic" goes to the second display and saves it
  await main.getByTestId('open-settings').click();
  await main.getByTestId('settings-tab-widget').click();
  await expect(main.getByTestId('board-status')).toContainText('正在显示');
  await main.locator('#set-board-display').selectOption('auto');
  await expect.poll(async () => (await settingsOf(main)).board?.display?.id).toBe(601);
  await expect(main.getByTestId('board-status')).toHaveText('正在显示：Second Display · 1180×820');
  await expect.poll(async () => (await boardWindow(electronApp))?.bounds).toEqual(second.workArea);
  // the select names where the board is now
  await expect(main.locator('#set-board-display')).toHaveValue('601');

  // off with the primary display saved: the select names the saved display, not "automatic", and
  // picking "automatic" then flipping the switch takes the second display
  await main.evaluate((id) => (globalThis as unknown as OfficeWindow).office.setBoard!(true, id), primary.id);
  await expect(main.locator('#set-board-display')).toHaveValue(String(primary.id));
  await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setBoard!(false));
  await expect(main.getByTestId('board-status')).toHaveText('未开启');
  await expect(main.locator('#set-board-display')).toHaveValue(String(primary.id));
  await main.locator('#set-board-display').selectOption('auto');
  await main.getByTestId('board-settings').getByRole('switch').click();
  await expect(main.getByTestId('board-status')).toHaveText('正在显示：Second Display · 1180×820');
  await expect(main.locator('#set-board-display')).toHaveValue('601');
  await expect.poll(async () => (await settingsOf(main)).board?.display?.id).toBe(601);

  await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoBoardFakeDisplays!(null));
});

test('a widget opened while the board is on its display is throttled until the board leaves', async () => {
  app = await launchApp();
  const electronApp = app.electronApp;
  const main = await app.mainWindow();
  await waitForUi(main);
  const primary = await primaryDisplay(electronApp);
  await main.evaluate((id) => (globalThis as unknown as OfficeWindow).office.setBoard!(true, id), primary.id);
  await boardPage(electronApp);
  // created under the board: never shown, so it never gets a 'hide' — it must still not run
  // without throttling (its page would go on drawing for nobody until the board leaves). A page
  // Playwright is attached to always reports 'visible', so the setting is read from the main process
  const widget = (): Promise<{ visible: boolean; throttling: boolean } | null> =>
    electronApp.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((b) => !b.isDestroyed() && b.webContents.getURL().includes('widget'));
      return w ? { visible: w.isVisible(), throttling: w.webContents.getBackgroundThrottling() } : null;
    });
  expect(await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setWidgetEnabled(true))).toBe(true);
  await waitForLog(app, /widget opened at/);
  await expect.poll(widget, { timeout: 15_000 }).toEqual({ visible: false, throttling: true });
  // the board leaves: shown, and painting again without throttling
  await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setBoard!(false));
  await expect.poll(widget, { timeout: 15_000 }).toEqual({ visible: true, throttling: false });
});

test('the widget hides under the board and comes back; a widget hidden for another reason stays hidden', async () => {
  app = await launchApp();
  const electronApp = app.electronApp;
  const main = await app.mainWindow();
  await waitForUi(main);
  const primary = await primaryDisplay(electronApp);
  const widgetVisible = (): Promise<boolean | null> =>
    electronApp.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((b) => !b.isDestroyed() && b.webContents.getURL().includes('widget'));
      return w ? w.isVisible() : null;
    });
  expect(await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setWidgetEnabled(true))).toBe(true);
  await expect.poll(widgetVisible, { timeout: 15_000 }).toBe(true);
  // the board on the widget's display hides it; leaving shows it again
  await main.evaluate((id) => (globalThis as unknown as OfficeWindow).office.setBoard!(true, id), primary.id);
  await expect.poll(widgetVisible).toBe(false);
  await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setBoard!(false));
  await expect.poll(widgetVisible).toBe(true);

  // hidden by something else (as when the app is hidden): a later board change on another display
  // does not bring it back by itself
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((b) => !b.isDestroyed() && b.webContents.getURL().includes('widget'))!.hide();
  });
  const P: FakeDisplay = { ...primary, internal: true, primary: true };
  const second: FakeDisplay = {
    id: 701,
    label: 'Second Display',
    bounds: { x: primary.bounds.x + primary.bounds.width, y: 0, width: 1180, height: 820 },
    workArea: { x: primary.bounds.x + primary.bounds.width, y: 24, width: 1180, height: 796 },
    scaleFactor: 2,
    internal: false,
    primary: false
  };
  await electronApp.evaluate((_e, l) => (globalThis as unknown as MainGlobals).__aoBoardFakeDisplays!(l, 'display-added'), [P, second]);
  await main.evaluate((id) => (globalThis as unknown as OfficeWindow).office.setBoard!(true, id), 701);
  await boardPage(electronApp);
  await main.evaluate(() => (globalThis as unknown as OfficeWindow).office.setBoard!(false));
  await expect.poll(() => boardWindowCount(electronApp)).toBe(0);
  await new Promise((r) => setTimeout(r, 500));
  expect(await widgetVisible()).toBe(false);
  await electronApp.evaluate(() => (globalThis as unknown as MainGlobals).__aoBoardFakeDisplays!(null));
});
