/**
 * System tray icon + menu (rebuilt from the registry, throttled to once per second).
 * The menu content comes from the pure `buildTrayMenuModel` (trayMenu.ts).
 */
import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import { resourcePath } from '../paths';
import type { TrayAction, TrayMenuItem } from './trayMenu';

export interface TrayDeps {
  model: () => TrayMenuItem[];
  tooltip: () => string;
  onAgent: (agentId: string) => void;
  onAction: (action: TrayAction) => void;
  /** left click on Windows/Linux */
  onClick: () => void;
  log?: (line: string) => void;
}

export function trayIconImage(): Electron.NativeImage {
  if (process.platform === 'darwin') {
    // "Template" suffix + @2x sibling are picked up automatically
    const img = nativeImage.createFromPath(resourcePath('tray', 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(resourcePath('tray', 'tray.png'));
}

export function toMenuTemplate(
  items: TrayMenuItem[],
  handlers: { onAgent: (id: string) => void; onAction: (a: TrayAction) => void }
): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    switch (item.kind) {
      case 'header':
        return { label: item.label, enabled: false };
      case 'agent':
        return { label: item.label, click: () => handlers.onAgent(item.agentId) };
      case 'more':
        return { label: item.label, click: () => handlers.onAction('showMain') };
      case 'separator':
        return { type: 'separator' };
      case 'toggle':
        return { label: item.label, type: 'checkbox', checked: item.checked, enabled: item.enabled !== false, click: () => handlers.onAction(item.action) };
      case 'action':
        return { label: item.label, enabled: item.enabled !== false, click: () => handlers.onAction(item.action) };
      case 'submenu':
        return { label: item.label, submenu: toMenuTemplate(item.items, handlers) };
    }
  });
}

export class TrayController {
  private tray: Tray | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastBuild = 0;
  private lastSignature = '';
  private disposed = false;

  constructor(private readonly deps: TrayDeps) {
    try {
      this.tray = new Tray(trayIconImage());
      this.tray.setToolTip('Agent Office');
      if (process.platform !== 'darwin') this.tray.on('click', () => deps.onClick());
      this.build();
    } catch (err) {
      this.tray = null;
      (deps.log ?? console.warn)(`[shell] tray unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  get available(): boolean {
    return this.tray !== null && !this.tray.isDestroyed();
  }

  /** Rebuild soon (at most once per second). */
  refresh(): void {
    if (!this.available || this.disposed || this.timer) return;
    const wait = Math.max(0, this.lastBuild + 1000 - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.build();
    }, wait);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.tray && !this.tray.isDestroyed()) this.tray.destroy();
    this.tray = null;
  }

  private build(): void {
    const tray = this.tray;
    if (!tray || tray.isDestroyed() || this.disposed) return;
    this.lastBuild = Date.now();
    const items = this.deps.model();
    const tooltip = this.deps.tooltip();
    const signature = JSON.stringify([items, tooltip]);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;
    tray.setToolTip(tooltip);
    tray.setContextMenu(Menu.buildFromTemplate(toMenuTemplate(items, this.deps)));
  }
}
