/**
 * Main-process entry: pre-ready configuration, single-instance lock, boot in the order
 * documented in ./contracts.ts and graceful disposal on quit. Keep this file thin — all
 * behaviour lives in core/, shell/ and linkage/.
 *
 * Environment overrides (tests / CI):
 *   AGENT_OFFICE_USER_DATA=<dir>   use <dir> as userData (settings, caches)
 *   AGENT_OFFICE_E2E=1             E2E mode: no single-instance lock, no extra windows,
 *                                  no blocking dialogs, boot diagnostics on stdout, console
 *                                  mirrored to globalThis.__agentOfficeLogs (see ./e2e.ts);
 *                                  only $CLAUDE_CONFIG_DIR is watched (not ~/.claude),
 *                                  no external programs (no CLI / login-shell probes)
 *   ELECTRON_DISABLE_SANDBOX=1     (Electron's own) same as --no-sandbox; needed as root on Linux
 */
import { homedir, hostname, userInfo } from 'node:os';
import { resolve, join } from 'node:path';
import { app, dialog, powerMonitor } from 'electron';
import type { CoreHandle, LinkageHandle, SettingsStore, ShellHandle } from './contracts';
import { createSettingsStore } from './core/settingsStore';
import { startCore } from './core';
import { startShell } from './shell';
import { startLinkage } from './linkage';
import { errorMessage } from './ipc';
import { e2eClock, installE2EHooks } from './e2e';
import { beforeQuitPlan, handlesSystemShutdown, type QuitState } from './quitPolicy';
import { initLog, logDir, logEvent, mirrorConsole } from './diagnostics/log';
import { recordStartupIssue, softStep } from './diagnostics/startupIssues';

const E2E = process.env.AGENT_OFFICE_E2E === '1';
const DEV = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;

if (E2E) installE2EHooks();

const log = (...args: unknown[]): void => console.log('[agent-office]', ...args);

/* ----------------------------- pre-ready configuration ----------------------------- */

if (process.env.AGENT_OFFICE_USER_DATA) {
  app.setPath('userData', resolve(process.env.AGENT_OFFICE_USER_DATA));
}

/*
 * (v0.3.0) The local log (<userData>/logs/agent-office.log, diagnostics/log.ts): this app's own
 * console lines and the events below, redacted (no conversation text, prompts, file contents,
 * user or computer names; paths shortened). Opened before anything else can fail.
 */
function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
initLog({
  dir: join(app.getPath('userData'), 'logs'),
  context: { home: safe(homedir), user: safe(() => userInfo().username), host: safe(hostname) }
});
mirrorConsole();
/*
 * (v0.3.0) An uncaught exception or unhandled rejection in the main process is logged and the app
 * goes on (with a listener, Electron no longer shows its native error box and keeps running): one
 * failed timer or event handler must not take the office away. Fatal start failures are handled
 * by `fatal` below.
 */
process.on('uncaughtException', (err) => {
  logEvent('error', 'main.uncaught', err);
  process.stderr.write(`[agent-office] uncaught exception: ${errorMessage(err)}\n`);
});
process.on('unhandledRejection', (reason) => {
  logEvent('error', 'main.unhandled-rejection', reason);
  process.stderr.write(`[agent-office] unhandled rejection: ${errorMessage(reason)}\n`);
});
logEvent(
  'info',
  'app.start',
  `version ${app.getVersion()} electron ${process.versions.electron} ${process.platform} ${process.arch} ${app.isPackaged ? 'packaged' : 'dev'}`
);

/*
 * Chromium sandbox: Electron aborts *before any JS runs* when started as root on Linux
 * without --no-sandbox (also when the SUID helper is misconfigured), so
 * `app.commandLine.appendSwitch('no-sandbox')` here would be too late. Containers/CI must
 * pass `--no-sandbox` on the command line (E2E does; `npm run dev -- --noSandbox`) or set
 * Electron's own `ELECTRON_DISABLE_SANDBOX=1`. Renderers still run with `sandbox: true`
 * (sandboxed preload, no Node) either way.
 */

/*
 * No network traffic of our own: Chromium's component updater (Widevine CDM, CRLSets, …)
 * and its other background services would otherwise contact Google endpoints on their own
 * (blocked by corporate proxies, surprising for a local-only app). The only sockets the app
 * opens are the hook server on 127.0.0.1 (and the update check, when it is on).
 * (Spellcheck dictionary downloads are cancelled below.)
 */
for (const sw of ['disable-component-update', 'disable-background-networking', 'disable-domain-reliability', 'no-pings']) {
  app.commandLine.appendSwitch(sw);
}
// Spellcheck makes Chromium download Hunspell dictionaries (redirector.gvt1.com) as soon as a
// session exists (the dictionary for the UI locale starts loading when the session is created).
// Dropping the language list here, synchronously, cancels that load before its download starts;
// disabling the feature alone does not (shell/index.ts also disables it). No-op on macOS.
app.on('session-created', (ses) => {
  ses.setSpellCheckerEnabled(false);
  ses.setSpellCheckerLanguages([]);
  // The renderers only load local pages and need no web permission: notifications are shown by
  // the main process and the clipboard goes through IPC (shell:copyText).
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
});

if (process.platform === 'win32') app.setAppUserModelId('com.agentoffice.app');

/* ------------------------------------- boot ------------------------------------- */

interface Handles {
  settings?: SettingsStore;
  core?: CoreHandle;
  shell?: ShellHandle;
  linkage?: LinkageHandle;
}
const handles: Handles = {};

/*
 * (v0.3.0) Boot in parts. The data core and the windows are needed for anything to be shown; every
 * other part degrades: settings that cannot be read or opened → defaults for this run; the
 * linkage (CLI probe, precise mode) failing → the office without it. Inside core and shell, the
 * staff directory, the transcript watcher, the hook server, the tray, the board and the widget
 * degrade the same way. Each failure is recorded (diagnostics/startupIssues.ts), logged, and shown
 * as one line in Settings → About → self-check.
 */
async function boot(): Promise<void> {
  const systemLocale = (): string => app.getLocale();
  const settings = await softStep(
    'settings',
    () =>
      createSettingsStore({
        filePath: join(app.getPath('userData'), 'settings.json'),
        systemLocale,
        onLoadIssue: (err) => recordStartupIssue('settings', err)
      }),
    () => createSettingsStore({ inMemory: true, systemLocale })
  );
  handles.settings = settings;
  const clock = e2eClock(); // E2E screenshots only: a shifted clock (fixed time of day)
  const core = await startCore({ settings, ...(clock ? { now: clock } : {}) });
  handles.core = core;
  const shell = await startShell({ settings, core });
  handles.shell = shell;
  handles.linkage = await softStep('linkage', () => startLinkage({ settings, core, shell }));

  if (DEV || E2E) {
    log(`booted (version ${app.getVersion()}, electron ${process.versions.electron}, userData ${app.getPath('userData')})`);
  }
}

async function disposeAll(): Promise<void> {
  // reverse boot order; method calls (not extracted references) so class-based handles keep `this`
  const steps: [string, () => Promise<void> | undefined][] = [
    ['linkage', () => handles.linkage?.dispose()],
    ['shell', () => handles.shell?.dispose()],
    ['core', () => handles.core?.dispose()],
    ['settings', () => handles.settings?.flush()]
  ];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (err) {
      console.error(`[agent-office] dispose ${name} failed: ${errorMessage(err)}`);
    }
  }
}

let quitState: QuitState = 'running';
/** (v0.3.0) set by powerMonitor 'shutdown' (macOS log out / shut down / restart) */
let systemShutdown = false;

/**
 * (v0.3.0) Write what must survive now, synchronously: settings, the staff directory and the
 * acknowledgements. A system shutdown does not wait for the asynchronous disposal, and a normal
 * quit's disposal may hit its 5 s limit; either way the last second of changes is on disk first.
 */
function flushSync(): void {
  for (const [name, fn] of [
    ['settings', () => handles.settings?.flushSync?.()],
    ['core', () => handles.core?.flushSync?.()]
  ] as const) {
    try {
      fn();
    } catch (err) {
      console.error(`[agent-office] ${name} flush failed: ${errorMessage(err)}`);
    }
  }
}

function onBeforeQuit(event: Electron.Event): void {
  const plan = beforeQuitPlan(quitState, systemShutdown);
  if (plan === 'proceed') return;
  if (plan === 'fast') {
    // never hold the quit: write what must survive now, start the rest best-effort
    quitState = 'done';
    flushSync();
    void disposeAll();
    return;
  }
  event.preventDefault();
  if (plan === 'hold') return;
  flushSync();
  quitState = 'disposing';
  const timeout = new Promise<void>((r) => setTimeout(r, 5000).unref());
  void Promise.race([disposeAll(), timeout]).finally(() => {
    quitState = 'done';
    if (DEV || E2E) log('disposed, quitting');
    app.quit();
  });
}

function fatal(err: unknown): void {
  console.error('[agent-office] fatal boot error:', err);
  logEvent('error', 'startup.fatal', err);
  if (!E2E) {
    const zh = safe(() => app.getLocale().toLowerCase().startsWith('zh')) === true;
    const where = logDir() ?? '';
    dialog.showErrorBox(
      'Agent Office',
      zh
        ? `办公室没能启动：${errorMessage(err)}\n\n日志在这个文件夹里，反馈问题时可以附上：\n${where}`
        : `Agent Office could not start: ${errorMessage(err)}\n\nThe log is in this folder; attach it when you report the problem:\n${where}`
    );
  }
  void disposeAll().finally(() => app.exit(1));
}

const gotLock = E2E ? true : app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => handles.shell?.showMain());
  app.on('activate', () => handles.shell?.showMain());
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', onBeforeQuit);
  app
    .whenReady()
    .then(() => {
      if (handlesSystemShutdown(process.platform)) {
        powerMonitor.on('shutdown', () => {
          systemShutdown = true;
          app.quit();
        });
      }
      return boot();
    })
    .catch(fatal);
}
