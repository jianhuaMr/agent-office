/**
 * Start a plain Vite dev server for the renderer ONLY (no Electron), using the exact
 * renderer config from electron.vite.config.ts (aliases, React plugin, dev CSP, inputs).
 * Pages: /index.html (main UI, with the OfficeAPI browser mock), /widget.html,
 * /playground.html (engine playground).
 */
import { createServer as createNetServer } from 'node:net';
import { resolveConfig } from 'electron-vite';
import { createServer, mergeConfig } from 'vite';

/**
 * Ask the OS for a free TCP port.
 * @param {string} host
 * @returns {Promise<number>}
 */
export function freePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * @typedef {object} RendererServer
 * @property {string} url  base URL without trailing slash, e.g. http://127.0.0.1:5173
 * @property {import('vite').ViteDevServer} server
 * @property {() => Promise<void>} close
 */

/**
 * @param {{ port?: number, host?: string, strictPort?: boolean, logLevel?: import('vite').LogLevel, open?: string | boolean }} [opts]
 *   port 0 / undefined = pick a free port
 * @returns {Promise<RendererServer>}
 */
export async function startRendererServer(opts = {}) {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ? opts.port : await freePort(host);
  const logLevel = opts.logLevel ?? 'warn';
  const { config } = await resolveConfig({ logLevel }, 'serve', 'development');
  const renderer = config?.renderer;
  if (!renderer) throw new Error('electron.vite.config.ts has no renderer config');
  const server = await createServer(
    mergeConfig(/** @type {import('vite').InlineConfig} */ (renderer), {
      configFile: false,
      logLevel,
      clearScreen: false,
      server: { host, port, strictPort: opts.strictPort ?? false, open: opts.open ?? false }
    })
  );
  await server.listen();
  const addr = server.httpServer?.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    url: `http://${host}:${actualPort}`,
    server,
    close: () => server.close()
  };
}
