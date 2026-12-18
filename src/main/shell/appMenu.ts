/**
 * The macOS application menu (menu bar). Without one, Electron installs its default menu: in a
 * packaged build that exposes View > Reload (Cmd+R drops the office's state) and Developer
 * Tools, and Window > Close (Cmd+W) closes whichever window is key, the desktop widget included.
 *
 * `buildMacMenuTemplate` is the pure template (unit-tested); `installAppMenu` sets it on darwin
 * and rebuilds it when the UI language changes. Windows and Linux keep Electron's default menu
 * (hidden behind `autoHideMenuBar` on the main window).
 */
import { Menu, type MenuItemConstructorOptions } from 'electron';
import type { Locale } from '@shared/types';
import type { Disposer, SettingsStore } from '../contracts';
import { t } from './i18n';

export interface MacMenuInput {
  locale: Locale;
  /** packaged builds never offer Reload / Developer Tools */
  isPackaged: boolean;
  /** Window > Close Window (Cmd+W): closes the main window, or leaves board mode when the board has the focus; never closes the widget (windowPolicy.closeWindowAction) */
  closeMain: () => void;
}

export function buildMacMenuTemplate(input: MacMenuInput): MenuItemConstructorOptions[] {
  const l = (key: Parameters<typeof t>[1]): string => t(input.locale, key);
  const sep: MenuItemConstructorOptions = { type: 'separator' };
  const view: MenuItemConstructorOptions[] = [{ role: 'togglefullscreen', label: l('appmenu.fullScreen') }];
  if (!input.isPackaged) {
    view.push(sep, { role: 'reload', label: l('appmenu.reload') }, { role: 'toggleDevTools', label: l('appmenu.devTools') });
  }
  return [
    {
      label: 'Agent Office',
      submenu: [
        { role: 'about', label: l('appmenu.about') },
        sep,
        { role: 'services', label: l('appmenu.services') },
        sep,
        { role: 'hide', label: l('appmenu.hide') },
        { role: 'hideOthers', label: l('appmenu.hideOthers') },
        { role: 'unhide', label: l('appmenu.showAll') },
        sep,
        { role: 'quit', label: l('appmenu.quit') }
      ]
    },
    {
      // the roles keep Cmd+Z / Shift+Cmd+Z / Cmd+X / Cmd+C / Cmd+V / Cmd+A working in text fields
      label: l('appmenu.edit'),
      submenu: [
        { role: 'undo', label: l('appmenu.undo') },
        { role: 'redo', label: l('appmenu.redo') },
        sep,
        { role: 'cut', label: l('appmenu.cut') },
        { role: 'copy', label: l('appmenu.copy') },
        { role: 'paste', label: l('appmenu.paste') },
        { role: 'selectAll', label: l('appmenu.selectAll') }
      ]
    },
    { label: l('appmenu.view'), submenu: view },
    {
      label: l('appmenu.window'),
      submenu: [
        { role: 'minimize', label: l('appmenu.minimize') },
        { role: 'zoom', label: l('appmenu.zoom') },
        sep,
        // not role 'close': that closes the key window, which may be the widget
        { label: l('appmenu.closeWindow'), accelerator: 'CommandOrControl+W', click: () => input.closeMain() },
        sep,
        { role: 'front', label: l('appmenu.front') }
      ]
    }
  ];
}

export interface AppMenuDeps {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  settings: SettingsStore;
  closeMain: () => void;
}

/** Sets the macOS menu (no-op elsewhere); follows the UI language. */
export function installAppMenu(deps: AppMenuDeps): Disposer {
  if (deps.platform !== 'darwin') return () => {};
  let locale = deps.settings.locale();
  const apply = (): void => {
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildMacMenuTemplate({ locale, isPackaged: deps.isPackaged, closeMain: deps.closeMain })));
  };
  apply();
  return deps.settings.onChange(() => {
    const next = deps.settings.locale();
    if (next === locale) return;
    locale = next;
    apply();
  });
}
