/** Pure helpers for the preload (no Electron imports, unit-tested). */
import type { WindowKind } from '@shared/ipc';

const WINDOW_KINDS: readonly WindowKind[] = ['main', 'widget', 'playground', 'board'];
const WINDOW_ARG = '--office-window=';

/** Window kind from the `--office-window=<kind>` additional argument (default 'main'). */
export function parseWindowKind(argv: readonly string[] | undefined): WindowKind {
  for (const arg of argv ?? []) {
    if (!arg.startsWith(WINDOW_ARG)) continue;
    const value = arg.slice(WINDOW_ARG.length);
    const kind = WINDOW_KINDS.find((k) => k === value);
    if (kind) return kind;
  }
  return 'main';
}

const REMOTE_PREFIX = /^Error invoking remote method '[^']*':\s*/;
const ERROR_NAME_PREFIX = /^(?:[A-Z][A-Za-z]*Error|Error):\s*/;

/**
 * Electron rejects `ipcRenderer.invoke` with
 *   "Error invoking remote method '<channel>': Error: <message>".
 * Return an Error whose message is just "<message>".
 */
export function cleanIpcError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
  const message = raw.replace(REMOTE_PREFIX, '').replace(ERROR_NAME_PREFIX, '');
  return new Error(message || raw);
}
