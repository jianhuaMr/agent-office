import { fileURLToPath } from 'node:url';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

/** `@shared/*` -> `src/shared/*` (same alias in tsconfig.*.json and vitest.config.ts) */
const alias = { '@shared': r('./src/shared') };

/**
 * The CSP <meta> in the HTML pages is strict (`script-src 'self'`). Vite's dev server
 * (React Fast Refresh preamble = inline module script, HMR websocket) needs a little more,
 * so in `serve` mode only we relax script-src / connect-src. Production builds keep the
 * exact CSP written in the HTML files.
 */
function devCsp(): Plugin {
  return {
    name: 'agent-office:dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/i,
        (_m, head: string, csp: string, tail: string) => {
          const relaxed = csp
            .replace(/script-src 'self'/, "script-src 'self' 'unsafe-inline'")
            .concat("; connect-src 'self' ws: wss: http://localhost:* http://127.0.0.1:*");
          return head + relaxed + tail;
        }
      );
    }
  };
}

export default defineConfig({
  /**
   * Main process. package.json has "type": "module", so electron-vite emits ESM
   * (out/main/index.js). Dependencies listed in package.json "dependencies" are
   * externalized (build.externalizeDeps defaults to true) and loaded from node_modules
   * at runtime (electron-updater).
   */
  main: {
    resolve: { alias }
  },
  /**
   * Preload. Sandboxed preloads cannot be ESM and cannot `require` anything but
   * `electron`, so it is bundled into a single self-contained CommonJS file
   * (out/preload/index.cjs) with no externalized deps.
   */
  preload: {
    resolve: { alias },
    build: {
      externalizeDeps: false,
      rolldownOptions: {
        output: { format: 'cjs' }
      }
    }
  },
  /** Renderer: multi-page (main window, desktop widget, board on a second display, engine playground, crash fallback). */
  renderer: {
    root: r('./src/renderer'),
    resolve: { alias },
    plugins: [react(), devCsp()],
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'zustand']
    },
    build: {
      rolldownOptions: {
        input: {
          index: r('./src/renderer/index.html'),
          widget: r('./src/renderer/widget.html'),
          board: r('./src/renderer/board.html'),
          playground: r('./src/renderer/playground.html'),
          // (v0.3.0) static page shown in place of a window that keeps crashing (shell/rendererGuard.ts)
          fallback: r('./src/renderer/fallback.html')
        }
      }
    }
  }
});
