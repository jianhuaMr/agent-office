/**
 * Locations of build outputs and bundled resources, valid in dev, preview, E2E and
 * packaged builds. Based on `app.getAppPath()` (project root when launched with
 * `electron .`, `.../resources/app.asar` when packaged), so it does not depend on which
 * output chunk this code ends up in.
 */
import { join } from 'node:path';
import { app } from 'electron';

export type RendererPage = 'index' | 'widget' | 'playground' | 'board' | 'fallback';

/** `out/` directory produced by `electron-vite build`. */
export function outDir(): string {
  return join(app.getAppPath(), 'out');
}

/** Absolute path of the bundled (CommonJS, sandbox-compatible) preload script. */
export function preloadPath(): string {
  return join(outDir(), 'preload', 'index.cjs');
}

/** electron-vite dev server URL (only in `npm run dev`). */
export function devServerUrl(): string | undefined {
  return !app.isPackaged ? process.env.ELECTRON_RENDERER_URL || undefined : undefined;
}

/** Load one of the renderer HTML pages into a window (dev server in dev, file otherwise). */
export function loadRendererPage(
  win: Electron.BrowserWindow,
  page: RendererPage,
  query?: Record<string, string>
): Promise<void> {
  const dev = devServerUrl();
  if (dev) {
    const url = new URL(`${page}.html`, dev.endsWith('/') ? dev : dev + '/');
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    return win.loadURL(url.toString());
  }
  return win.loadFile(join(outDir(), 'renderer', `${page}.html`), query ? { query } : undefined);
}

/**
 * The repo's `resources/` folder: copied next to the asar as `extraResources` when
 * packaged (see electron-builder.yml), read from the project root otherwise.
 */
export function resourcesDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'resources') : join(app.getAppPath(), 'resources');
}

export function resourcePath(...segments: string[]): string {
  return join(resourcesDir(), ...segments);
}
