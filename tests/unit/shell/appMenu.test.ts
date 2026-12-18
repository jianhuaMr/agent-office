import { describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';

const setApplicationMenu = vi.fn();
vi.mock('electron', () => ({
  Menu: { setApplicationMenu: (m: unknown) => setApplicationMenu(m), buildFromTemplate: (t: unknown) => ({ template: t }) }
}));

const { buildMacMenuTemplate, installAppMenu } = await import('../../../src/main/shell/appMenu');

function items(menu: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return menu.flatMap((m) => [m, ...(Array.isArray(m.submenu) ? items(m.submenu) : [])]);
}
const roles = (menu: MenuItemConstructorOptions[]): string[] => items(menu).flatMap((m) => (m.role ? [m.role] : []));

describe('macOS application menu', () => {
  it('has the app menu roles, the edit roles (copy/paste in text fields), full screen and the window roles', () => {
    const r = roles(buildMacMenuTemplate({ locale: 'en', isPackaged: true, closeMain: () => {} }));
    for (const role of ['about', 'hide', 'hideOthers', 'unhide', 'quit', 'undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'togglefullscreen', 'minimize', 'zoom', 'front']) {
      expect(r).toContain(role);
    }
  });

  it('offers no Reload or Developer Tools in a packaged build, both in a development build', () => {
    const packaged = roles(buildMacMenuTemplate({ locale: 'en', isPackaged: true, closeMain: () => {} }));
    expect(packaged).not.toContain('reload');
    expect(packaged).not.toContain('forceReload');
    expect(packaged).not.toContain('toggleDevTools');
    const dev = roles(buildMacMenuTemplate({ locale: 'en', isPackaged: false, closeMain: () => {} }));
    expect(dev).toContain('reload');
    expect(dev).toContain('toggleDevTools');
  });

  it('never uses the close role (it would close the key window, possibly the widget): Cmd+W calls closeMain', () => {
    const closeMain = vi.fn();
    const menu = buildMacMenuTemplate({ locale: 'en', isPackaged: true, closeMain });
    expect(roles(menu)).not.toContain('close');
    expect(roles(menu)).not.toContain('windowMenu');
    const close = items(menu).find((m) => m.accelerator === 'CommandOrControl+W');
    expect(close?.label).toBe('Close Window');
    (close?.click as () => void)();
    expect(closeMain).toHaveBeenCalledTimes(1);
  });

  it('labels follow the UI language', () => {
    const zh = items(buildMacMenuTemplate({ locale: 'zh-CN', isPackaged: true, closeMain: () => {} }));
    expect(zh.find((m) => m.role === 'copy')?.label).toBe('拷贝');
    expect(zh.find((m) => m.accelerator === 'CommandOrControl+W')?.label).toBe('关闭窗口');
  });

  it('is installed on darwin only, and rebuilt when the language changes', () => {
    let locale: 'en' | 'zh-CN' = 'en';
    let listener: (() => void) | undefined;
    const settings = {
      locale: () => locale,
      onChange: (cb: () => void) => {
        listener = cb;
        return () => (listener = undefined);
      }
    } as never;
    setApplicationMenu.mockClear();
    installAppMenu({ platform: 'win32', isPackaged: true, settings, closeMain: () => {} })();
    installAppMenu({ platform: 'linux', isPackaged: true, settings, closeMain: () => {} })();
    expect(setApplicationMenu).not.toHaveBeenCalled();

    const dispose = installAppMenu({ platform: 'darwin', isPackaged: true, settings, closeMain: () => {} });
    expect(setApplicationMenu).toHaveBeenCalledTimes(1);
    listener?.();
    expect(setApplicationMenu).toHaveBeenCalledTimes(1); // same language: not rebuilt
    locale = 'zh-CN';
    listener?.();
    expect(setApplicationMenu).toHaveBeenCalledTimes(2);
    dispose();
    expect(listener).toBeUndefined();
  });
});
