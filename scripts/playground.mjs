#!/usr/bin/env node
/**
 * `npm run playground [-- --port 5173 --host 127.0.0.1 --open]`
 *
 * Vite dev server for the renderer only (no Electron) so the pages open in a normal
 * browser with HMR:
 *   http://127.0.0.1:5173/playground.html   engine playground (no window.office needed)
 *   http://127.0.0.1:5173/index.html        main UI with the OfficeAPI browser mock
 *   http://127.0.0.1:5173/widget.html       widget UI with the mock
 */
import { parseArgs } from 'node:util';
import { startRendererServer } from './lib/renderer-server.mjs';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '5173' },
    host: { type: 'string', default: '127.0.0.1' },
    open: { type: 'boolean', default: false }
  }
});

const rs = await startRendererServer({
  port: Number(values.port) || 5173,
  host: values.host,
  logLevel: 'info',
  open: values.open ? '/playground.html' : false
});
console.log(`\n  Agent Office renderer dev server (Ctrl+C to stop)`);
for (const page of ['playground.html', 'index.html', 'widget.html']) console.log(`  ➜ ${rs.url}/${page}`);
console.log('');

const stop = () => {
  void rs.close().finally(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
