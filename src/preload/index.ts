/**
 * Preload: exposes `OfficeAPI` (src/shared/ipc.ts) as `window.office`.
 *
 * Runs with `sandbox: true`: bundled into one CommonJS file (out/preload/index.cjs)
 * whose only runtime import is `electron`. Every method maps 1:1 to its IPC channel;
 * subscriptions return an unsubscribe function. Invoke rejections carry the plain error
 * message thrown in main (see cleanIpcError).
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  EventChannel,
  InvokeChannel,
  IpcEvents,
  IpcInvoke,
  IpcSend,
  OfficeAPI,
  SendChannel,
  Unsubscribe
} from '@shared/ipc';
import { cleanIpcError, parseWindowKind } from './util';

function invoke<C extends InvokeChannel>(channel: C, ...args: IpcInvoke[C]['args']): Promise<IpcInvoke[C]['ret']> {
  return (ipcRenderer.invoke(channel, ...args) as Promise<IpcInvoke[C]['ret']>).catch((err: unknown) => {
    throw cleanIpcError(err);
  });
}

function send<C extends SendChannel>(channel: C, ...args: IpcSend[C]): void {
  ipcRenderer.send(channel, ...args);
}

function subscribe<C extends EventChannel>(channel: C, cb: (payload: IpcEvents[C]) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, payload: IpcEvents[C]): void => cb(payload);
  ipcRenderer.on(channel, listener);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: OfficeAPI = {
  windowKind: parseWindowKind(process.argv),
  platform: process.platform,

  getInitialState: () => invoke('office:getInitialState'),
  getTimeline: (agentId) => invoke('agents:timeline', agentId),
  renameAgent: (agentId, name) => invoke('agents:rename', agentId, name),
  acknowledge: (agentId, at) => invoke('agents:acknowledge', agentId, at),
  getStaff: () => invoke('staff:get'),
  editStaff: (staffId, patch) => invoke('staff:edit', staffId, patch),
  editDepartment: (departmentId, patch) => invoke('departments:edit', departmentId, patch),
  previewStaff: (cwd) => invoke('staff:preview', cwd),
  openDelivery: (ref, path, action) => invoke('delivery:open', ref, path, action),

  getSettings: () => invoke('settings:get'),
  updateSettings: (patch) => invoke('settings:update', patch),
  getEnv: (refresh) => invoke('env:get', refresh),

  listRoles: () => invoke('dispatch:roles'),
  dispatch: (spec) => invoke('dispatch:start', spec),
  sendMessage: (agentId, text) => invoke('dispatch:send', agentId, text),
  interrupt: (agentId) => invoke('dispatch:interrupt', agentId),
  stopAgent: (agentId) => invoke('dispatch:stop', agentId),
  respondApproval: (agentId, requestId, decision) => invoke('dispatch:approve', agentId, requestId, decision),

  hooksPreview: () => invoke('hooks:preview'),
  hooksInstall: () => invoke('hooks:install'),
  hooksUninstall: () => invoke('hooks:uninstall'),

  pickDirectory: (defaultPath) => invoke('shell:pickDirectory', defaultPath),
  openPath: (path) => invoke('shell:openPath', path),
  openExternal: (url) => invoke('shell:openExternal', url),
  copyText: (text) => invoke('shell:copyText', text),
  resumeInTerminal: (agentId) => invoke('shell:resumeInTerminal', agentId),
  showMainWindow: (focusAgentId, opts) => invoke('shell:showMain', focusAgentId, opts),
  setWidgetEnabled: (enabled) => invoke('shell:setWidgetEnabled', enabled),
  setWidgetInteractive: (interactive) => send('shell:widgetInteractive', interactive),
  showWidgetMenu: (agentId) => (agentId === undefined ? send('shell:widgetMenu') : send('shell:widgetMenu', agentId)),
  dragWidget: (dx, dy) => send('shell:widgetDrag', dx, dy),
  endWidgetDrag: () => send('shell:widgetDragEnd'),
  resizeWidget: (width, height) => send('shell:widgetResize', width, height),

  getUpdateStatus: () => invoke('update:status'),
  checkForUpdates: () => invoke('update:check'),
  installUpdate: () => invoke('update:install'),
  selfCheck: () => invoke('diagnostics:selfCheck'),

  onAgents: (cb) => subscribe('agents:update', cb),
  onFeed: (cb) => subscribe('feed:item', cb),
  onSettings: (cb) => subscribe('settings:changed', cb),
  onEnv: (cb) => subscribe('env:changed', cb),
  onFocusAgent: (cb) => subscribe('ui:focusAgent', cb),
  onOpenDispatch: (cb) => subscribe('ui:openDispatch', () => cb()),
  onOpenSettings: (cb) => subscribe('ui:openSettings', cb),
  onUpdateStatus: (cb) => subscribe('update:status', cb),
  onReturned: (cb) => subscribe('ui:returned', cb),
  onWidgetAnchor: (cb) => subscribe('widget:anchor', cb),
  onStaff: (cb) => subscribe('staff:update', cb),

  boardDisplays: () => invoke('board:displays'),
  setBoard: (on, displayId, opts) =>
    opts?.auto === true && displayId === undefined
      ? invoke('board:set', on, undefined, { auto: true })
      : displayId === undefined
        ? invoke('board:set', on)
        : invoke('board:set', on, displayId),
  boardStatus: () => invoke('board:status'),
  onBoardStatus: (cb) => subscribe('board:status', cb)
};

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('office', api);
} else {
  // Not used by this app (contextIsolation is always on), kept for completeness.
  (globalThis as unknown as { office: OfficeAPI }).office = api;
}
