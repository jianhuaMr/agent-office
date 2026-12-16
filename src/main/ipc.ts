/**
 * Typed IPC helpers over the contract in `src/shared/ipc.ts`.
 *
 *   handle('settings:get', (event) => store.get())             // renderer invoke -> main
 *   onSend('shell:widgetDrag', (event, dx, dy) => ...)          // renderer send   -> main
 *   sendTo(win.webContents, 'agents:update', update)            // main push       -> renderer
 *
 * `handle` / `onSend` return a disposer that unregisters the handler.
 *
 * Arguments arrive from the renderer and are UNTRUSTED at runtime: the static types
 * describe what a well-behaved renderer sends; every handler must still validate them.
 *
 * Errors thrown (or rejected) by an invoke handler reach the renderer as a rejected
 * promise; the preload strips Electron's "Error invoking remote method ..." prefix so
 * `err.message` is exactly the message thrown here.
 */
import {
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
  type WebFrameMain
} from 'electron';
import type { EventChannel, InvokeChannel, IpcEvents, IpcInvoke, IpcSend, SendChannel } from '@shared/ipc';
import type { Disposer } from './contracts';

export type InvokeArgs<C extends InvokeChannel> = IpcInvoke[C]['args'];
export type InvokeResult<C extends InvokeChannel> = IpcInvoke[C]['ret'];

export type InvokeHandler<C extends InvokeChannel> = (
  event: IpcMainInvokeEvent,
  ...args: InvokeArgs<C>
) => InvokeResult<C> | Promise<InvokeResult<C>>;

export type SendHandler<C extends SendChannel> = (event: IpcMainEvent, ...args: IpcSend[C]) => void;

/** Human readable message for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name || 'Error';
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

function devOrigin(): string | null {
  const url = process.env.ELECTRON_RENDERER_URL;
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Only our own pages (file:// build or the electron-vite dev server) may talk to main. */
export function isTrustedSender(frame: WebFrameMain | null | undefined): boolean {
  if (!frame) return false;
  try {
    const url = new URL(frame.url);
    if (url.protocol === 'file:') return true;
    const dev = devOrigin();
    return dev !== null && url.origin === dev;
  } catch {
    return false;
  }
}

/** Invoke handlers by channel, so the main process can reuse one (see `invokeLocal`). */
const localHandlers = new Map<InvokeChannel, (...args: unknown[]) => unknown>();

/**
 * Call a registered invoke handler from the main process itself (e.g. the widget's native menu
 * "Mark as seen" reuses core's `agents:acknowledge`). The handler receives a placeholder event
 * (no sender): handlers used this way must not depend on the event. Rejects when the channel has
 * no handler.
 */
export async function invokeLocal<C extends InvokeChannel>(channel: C, ...args: InvokeArgs<C>): Promise<InvokeResult<C>> {
  const fn = localHandlers.get(channel);
  if (!fn) throw new Error(`IPC ${channel}: no handler registered`);
  return (await fn({ sender: null, senderFrame: null } as unknown, ...args)) as InvokeResult<C>;
}

/** Register an `ipcMain.handle` handler for an invoke channel. */
export function handle<C extends InvokeChannel>(channel: C, fn: InvokeHandler<C>): Disposer {
  const local = fn as unknown as (...args: unknown[]) => unknown;
  localHandlers.set(channel, local);
  ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!isTrustedSender(event.senderFrame)) {
      throw new Error(`IPC ${channel}: untrusted sender`);
    }
    try {
      return await fn(event, ...(args as InvokeArgs<C>));
    } catch (err) {
      const message = errorMessage(err);
      console.warn(`[ipc] ${channel} failed: ${message}`);
      // Re-throw a plain Error so only the readable message crosses the process boundary.
      throw new Error(message);
    }
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (localHandlers.get(channel) === local) localHandlers.delete(channel);
    ipcMain.removeHandler(channel);
  };
}

/** Register an `ipcMain.on` listener for a fire-and-forget channel. */
export function onSend<C extends SendChannel>(channel: C, fn: SendHandler<C>): Disposer {
  const listener = (event: IpcMainEvent, ...args: unknown[]): void => {
    if (!isTrustedSender(event.senderFrame)) return;
    try {
      fn(event, ...(args as IpcSend[C]));
    } catch (err) {
      console.warn(`[ipc] ${channel} listener failed: ${errorMessage(err)}`);
    }
  };
  ipcMain.on(channel, listener);
  return () => {
    ipcMain.removeListener(channel, listener);
  };
}

/** Push an event to one renderer. Returns false when the target is gone. */
export function sendTo<C extends EventChannel>(
  target: WebContents | null | undefined,
  channel: C,
  payload: IpcEvents[C]
): boolean {
  if (!target || target.isDestroyed()) return false;
  target.send(channel, payload);
  return true;
}

/** Push an event to every open BrowserWindow. */
export function sendToAllWindows<C extends EventChannel>(channel: C, payload: IpcEvents[C]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) sendTo(win.webContents, channel, payload);
  }
}

/** Combine several disposers into one (runs all, even if one throws). */
export function combineDisposers(disposers: Disposer[]): Disposer {
  return () => {
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch (err) {
        console.warn(`[ipc] disposer failed: ${errorMessage(err)}`);
      }
    }
  };
}
