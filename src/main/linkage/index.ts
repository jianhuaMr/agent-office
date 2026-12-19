/**
 * Claude linkage: CLI detection, hook server + installer, the self-check. Observe-only: nothing
 * here starts, steers or answers a Claude Code session (the office is read-only).
 *
 * IPC owned here: env:get, hooks:* (preview / install / repair / uninstall), diagnostics:selfCheck,
 * office:pastSessions (read-only)
 *
 * The hook server runs while precise mode is enabled (`settings.hooks.enabled`) or our
 * hooks are found in settings.json (so installed hooks never point at a dead port).
 * `~/.claude/settings.json` is only written by explicit hooks:install / hooks:repair / hooks:uninstall.
 *
 * E2E safety: with AGENT_OFFICE_E2E=1 no external program runs (no login-shell probe, no
 * `claude --version`): the CLI is reported as found without a version, the same on every machine.
 */
import { randomBytes } from 'node:crypto';
import { constants as fsConstants, promises as fsp } from 'node:fs';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import { hookPortMismatch } from '@shared/signal';
import type { ClaudeEnvInfo, HookTransport, HooksStatus } from '@shared/types';
import type { LinkageDeps, LinkageHandle } from '../contracts';
import { combineDisposers, errorMessage, handle } from '../ipc';
import { shellConfigDirOverride } from '../core/configDirs';
import { setResumeClaudePath } from '../shell/terminal';
import { claudeEnvFor, otherHookConfigDirs, primaryConfigDir } from './claudeEnv';
import { ClaudeLocator, type ClaudeCliInfo } from './claudeLocator';
import { HOOKS_BACKUP_DIR, HooksInstaller, chooseHookPort, hooksVersionError, resolveHookTransport } from './hooks/installer';
import { HookServer } from './hooks/server';
import { classifyHook, HOOK_STATS_FILE, HookCounters } from '../diagnostics/hookCounters';
import { appFacts, buildSelfCheck } from '../diagnostics/selfCheck';
import { clearStartupIssue, issueCode, recordStartupIssue, startupIssues } from '../diagnostics/startupIssues';
import { canRead, scanTranscripts } from '../diagnostics/transcriptScan';
import { OFFICE_SESSIONS_FILE, readOfficeSessions } from './officeSessions';

const E2E = process.env.AGENT_OFFICE_E2E === '1';
const HOUR_MS = 3_600_000;
const log = (line: string): void => console.log(`[linkage] ${line}`);

export { primaryConfigDir } from './claudeEnv';

/** Is an executable `name` in one of the `delimiter`-separated directories? */
async function onPath(name: string, pathList: string, delimiter: string): Promise<boolean> {
  for (const dir of pathList.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name);
    try {
      await fsp.access(candidate, fsConstants.X_OK);
      if ((await fsp.stat(candidate)).isFile()) return true;
    } catch {
      /* not here */
    }
  }
  return false;
}

function ensureToken(deps: LinkageDeps): void {
  // (v0.3.0) settings.json could not be read: the real token is unknown and a new one would make
  // the installed hooks look like someone else's (the store keeps it empty for this run)
  if (deps.settings.get().hooks.token || deps.settings.unreadable) return;
  deps.settings.update({ hooks: { token: randomBytes(18).toString('base64url') } });
}

function envSignature(e: ClaudeEnvInfo): string {
  const h = e.hooks;
  return JSON.stringify([
    e.cliFound,
    e.cliPath,
    e.cliVersion,
    h.installed,
    h.partial,
    h.updateAvailable,
    h.leftoverEntries,
    h.transport,
    h.targetTransport,
    h.serverRunning,
    h.port,
    h.error,
    h.portMismatch,
    // the hour of the last event: the top-bar signal light counts events of the last 24 h, so the
    // renderer hears about new events at least hourly (not on every event)
    h.lastEventAt === undefined ? null : Math.floor(h.lastEventAt / HOUR_MS),
    e.configDirs.map((d) => [d.path, d.exists, d.readable])
  ]);
}

export async function startLinkage(deps: LinkageDeps): Promise<LinkageHandle> {
  const { settings, core, shell } = deps;
  ensureToken(deps);

  /* ------------------------------ CLI locator ------------------------------ */

  const locator = new ClaudeLocator({
    overridePath: () => settings.get().claudeExecutablePath,
    electronExecPath: process.execPath
  });
  // E2E runs no external program: skip the probes (login shell, `claude --version`) and report
  // the CLI as found without a version, so E2E runs are the same on every machine.
  const noProbes = E2E;
  const E2E_CLI: ClaudeCliInfo = { found: true, path: 'E2E (no Claude Code probe)' };
  // "continue in terminal" (macOS) runs the CLI found here rather than a bare `claude`, which a
  // Terminal window opened by the app may resolve differently
  const rememberCli = (info: ClaudeCliInfo): ClaudeCliInfo => {
    setResumeClaudePath(info.found ? info.path : undefined);
    return info;
  };
  const locateCli = (refresh?: boolean): Promise<ClaudeCliInfo> =>
    noProbes ? Promise.resolve(E2E_CLI) : (refresh ? locator.refresh() : locator.locate()).then(rememberCli);
  if (!noProbes) void locateCli(); // warm the cache (login-shell PATH probe + `claude --version`)

  // the environment whose CLAUDE_CONFIG_DIR says where settings.json lives (see below);
  // `shellConfigDir` settles once the login-shell probe has
  const shellConfigDir: Promise<string | undefined> = noProbes
    ? Promise.resolve(undefined)
    : locator
        .shellEnv()
        .then((sh) => shellConfigDirOverride({ platform: process.platform, processEnv: process.env, shellValue: sh.CLAUDE_CONFIG_DIR }))
        .catch(() => undefined);
  let claudeEnv: NodeJS.ProcessEnv = process.env;

  /* ------------------------------ hook server ------------------------------ */

  let serverError: string | undefined;
  /** (v0.3.0) the start failure's code or type only (self-check) */
  let serverErrorCode: string | undefined;
  let firstHookSeen = false;
  let lastHookHour = -1;
  // (v0.3.0) self-check counters: hook traffic by name / refusal reason, counts only
  const pastSessionsFile = settings.filePath ? join(dirname(settings.filePath), OFFICE_SESSIONS_FILE) : '';
  const hookCounters = await HookCounters.open({ filePath: settings.filePath ? join(dirname(settings.filePath), HOOK_STATS_FILE) : '', log });
  const server = new HookServer({
    sink: core.sink,
    token: () => settings.get().hooks.token,
    onHook: (_name, at) => {
      // the first event of this run, then at most once an hour (envSignature's hour bucket)
      const hour = Math.floor(at / HOUR_MS);
      if (!firstHookSeen || hour !== lastHookHour) {
        firstHookSeen = true;
        lastHookHour = hour;
        void notifyEnvChanged();
      }
    },
    stats: {
      accepted: (body, at) => {
        const facts = classifyHook(body);
        // the entrance (transcript entrypoint) of the session, when the office already knows it
        hookCounters.accepted(facts, facts.sessionId ? core.registry.get(facts.sessionId)?.entrypoint : undefined, at);
      },
      rejected: (reason, at) => hookCounters.rejected(reason, at)
    }
  });
  const currentPort = (): number => server.port ?? settings.get().hooks.port;

  // 'auto' transport: the async curl command when Claude Code can run it, otherwise http.
  // macOS/Linux: curl on the PATH Claude Code sees (login-shell PATH; the process PATH in E2E
  // runs). Windows: Git Bash, found the way Claude Code finds it (Git for Windows ships curl).
  let commandProbe: Promise<boolean> | undefined;
  const commandRunnable = (): Promise<boolean> => {
    commandProbe ??= (async () => {
      if (process.platform === 'win32') {
        const bash = await locator.findGitBash();
        log(bash ? `precise mode: Git Bash at ${bash}` : 'precise mode: Git Bash not found, auto uses http');
        return bash !== undefined;
      }
      if (process.platform !== 'darwin' && process.platform !== 'linux') return false;
      const pathList = noProbes ? (process.env.PATH ?? '') : await locator.searchPath();
      return onPath('curl', pathList, ':');
    })();
    return commandProbe;
  };
  const targetTransport = async (): Promise<HookTransport> => {
    const setting = settings.get().hooks.transport;
    return resolveHookTransport(setting, process.platform, setting === 'auto' ? await commandRunnable() : false);
  };

  const installer = new HooksInstaller({
    configDir: () => primaryConfigDir(claudeEnv),
    // the dir an earlier install (v0.2.1, or before the login-shell probe answered) wrote into,
    // when the primary dir has since moved to a login-shell CLAUDE_CONFIG_DIR
    otherConfigDirs: () => otherHookConfigDirs(primaryConfigDir(claudeEnv), primaryConfigDir(process.env)),
    port: currentPort,
    token: () => settings.get().hooks.token,
    transport: targetTransport,
    // (v0.3.0) backups of the user's settings.json go into the app's own data folder
    backupDir: () => join(app.getPath('userData'), HOOKS_BACKUP_DIR)
  });

  /** Precise mode needs Claude Code >= 2.1.75; an unknown version (no CLI, E2E) is allowed. */
  async function checkCliVersion(): Promise<void> {
    const cli = await locateCli(false);
    const tooOld = hooksVersionError(cli.found && !noProbes ? cli.version : undefined);
    if (tooOld) throw new Error(tooOld);
  }

  let serverChain: Promise<unknown> = Promise.resolve();
  const serverOp = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = serverChain.then(fn, fn);
    serverChain = run.catch(() => undefined);
    return run;
  };

  /**
   * Start the hook server on the port the installed hooks use (else the settings port). When that
   * port is taken it is tried again for a moment (an old instance shutting down), then the next
   * free one is used for this run only: the moved port is never saved, so the next start goes
   * back to the installed one. Meanwhile hooksStatus reports PORT_MISMATCH.
   */
  async function startServer(preferred?: number): Promise<void> {
    if (server.running) return;
    try {
      const installed = preferred === undefined ? await installer.status().then((st) => st.ports, () => [] as number[]) : [];
      const wanted = preferred ?? chooseHookPort(installed, settings.get().hooks.port);
      const port = await server.start(wanted, 10, installed.includes(wanted) ? { busyRetries: 5, busyRetryDelayMs: 500 } : {});
      serverError = undefined;
      serverErrorCode = undefined;
      // started after failing at startup (install, a port or settings change, a later sync):
      // the self-check stops saying there are no live signals
      clearStartupIssue('hooks');
      if (port !== wanted) log(`hook port ${wanted} is busy, using ${port} for this run`);
    } catch (err) {
      serverError = errorMessage(err);
      serverErrorCode = issueCode(err);
      log(`hook server failed to start: ${serverError}`);
    }
  }

  async function stopServer(): Promise<void> {
    if (server.running) await server.stop();
  }

  /** Server should run while enabled or while our hooks are present in settings.json. */
  async function syncServer(): Promise<void> {
    await serverOp(async () => {
      const st = await installer.status();
      const want = settings.get().hooks.enabled || st.installed || st.partial;
      if (want) await startServer();
      else await stopServer();
    });
    await notifyEnvChanged();
  }

  async function hooksStatus(): Promise<HooksStatus> {
    const [st, target] = await Promise.all([installer.status(), targetTransport()]);
    const port = currentPort();
    // the last accepted event, also from before this run (hook-stats.json): the same value the
    // self-check uses, so the top-bar light and the self-check card agree after a restart
    const counted = hookCounters.snapshot().lastEventAt;
    const lastEventAt = Math.max(server.lastEventAt ?? -1, counted ?? -1);
    let error = st.error ?? serverError;
    // (v0.3.0) the same derivation as the self-check's (shared/signal.ts), also when `error` holds another problem
    const portMismatch = hookPortMismatch({ serverRunning: server.running, serverPort: port, hookPorts: st.ports });
    if (!error && portMismatch) {
      error = `PORT_MISMATCH: the installed hooks point to port ${st.ports.join(', ')} but the hook server listens on ${port}. Repair the hooks.`;
    }
    return {
      installed: st.installed,
      partial: st.partial,
      settingsPath: st.settingsPath,
      serverRunning: server.running,
      port,
      ...(lastEventAt >= 0 ? { lastEventAt } : {}),
      ...(error ? { error } : {}),
      portMismatch,
      ...(st.transport && (st.installed || st.partial) ? { transport: st.transport } : {}),
      ...(st.elsewhere.length > 0 ? { otherSettingsPaths: st.elsewhere } : {}),
      ...(st.updateAvailable ? { updateAvailable: true } : {}),
      ...(st.leftovers > 0 ? { leftoverEntries: st.leftovers } : {}),
      targetTransport: target
    };
  }

  /* ------------------------------ env info ------------------------------ */

  async function env(refresh?: boolean): Promise<ClaudeEnvInfo> {
    if (refresh) commandProbe = undefined;
    // (v0.3.0) `readable`: the self-check's test, so the top-bar light and the self-check agree
    const dirStats = core.configDirStats();
    const [cli, hooks, readable] = await Promise.all([locateCli(refresh), hooksStatus(), Promise.all(dirStats.map((d) => canRead(d.path)))]);
    return {
      cliFound: cli.found,
      ...(cli.path ? { cliPath: cli.path } : {}),
      ...(cli.version ? { cliVersion: cli.version } : {}),
      configDirs: dirStats.map((d, i) => ({ path: d.path, exists: d.exists, readable: readable[i] === true, sessionCount: d.sessionCount })),
      hooks,
      platform: process.platform,
      appVersion: app.getVersion()
    };
  }

  let lastSignature: string | undefined;
  let disposed = false;
  async function notifyEnvChanged(force = false): Promise<void> {
    if (disposed) return;
    try {
      const info = await env(false);
      const sig = envSignature(info);
      if (!force && sig === lastSignature) return;
      lastSignature = sig;
      if (!disposed) shell.broadcast('env:changed', info);
    } catch (err) {
      log(`env refresh failed: ${errorMessage(err)}`);
    }
  }

  /* ------------------------------ settings reactions ------------------------------ */

  const offSettings = settings.onChange((next, prev) => {
    if (next.claudeExecutablePath !== prev.claudeExecutablePath) {
      locator.invalidate();
      void notifyEnvChanged();
    }
    if (next.hooks.transport !== prev.hooks.transport) void notifyEnvChanged();
    if (next.hooks.enabled !== prev.hooks.enabled || next.hooks.token !== prev.hooks.token) {
      void syncServer();
    } else if (next.hooks.port !== prev.hooks.port && server.running && server.port !== next.hooks.port) {
      void serverOp(async () => {
        await stopServer();
        await startServer(next.hooks.port);
      }).then(() => notifyEnvChanged());
    }
    if (JSON.stringify(next.extraConfigDirs) !== JSON.stringify(prev.extraConfigDirs)) {
      setTimeout(() => void notifyEnvChanged(), 500).unref();
    }
  });

  /* ------------------------------ IPC ------------------------------ */

  const disposeIpc = combineDisposers([
    handle('env:get', async (_e, refresh) => {
      const info = await env(refresh === true);
      if (refresh === true) {
        const sig = envSignature(info);
        if (sig !== lastSignature) {
          lastSignature = sig;
          shell.broadcast('env:changed', info);
        }
      }
      return info;
    }),
    handle('hooks:preview', async (_e, action) => {
      if (action === 'repair') return installer.preview('repair'); // the entries exist already: no version gate
      if (action === 'remove') return installer.previewRemove();
      await checkCliVersion();
      return installer.preview('install');
    }),
    // (v0.3.0) the hook server moved to another port: point our own entries at it (nothing else changes)
    handle('hooks:repair', async () => {
      await serverOp(async () => {
        if (!server.running) throw new Error(`HOOK_SERVER_FAILED: ${serverError ?? 'the hook server is not running'}`);
        await installer.repair();
      });
      const status = await hooksStatus();
      void notifyEnvChanged();
      return status;
    }),
    handle('hooks:install', async () => {
      await checkCliVersion();
      await serverOp(async () => {
        await startServer();
        if (!server.running) throw new Error(`HOOK_SERVER_FAILED: ${serverError ?? 'the hook server could not start'}`);
        await installer.install();
      });
      settings.update({ hooks: { enabled: true } });
      const status = await hooksStatus();
      void notifyEnvChanged();
      return status;
    }),
    handle('diagnostics:selfCheck', async () => {
      const now = Date.now();
      const dirs = core.configDirEntries?.() ?? core.configDirStats().map((d) => ({ ...d, origin: 'extra' as const }));
      const [st, cli, scan] = await Promise.all([installer.status(), locateCli(false), scanTranscripts(dirs, { now })]);
      return buildSelfCheck({
        now,
        app: appFacts({
          version: app.getVersion(),
          platform: process.platform,
          systemVersion: process.getSystemVersion?.(),
          arch: process.arch,
          electron: process.versions.electron,
          packaged: app.isPackaged
        }),
        cli: { found: cli.found, ...(cli.version ? { version: cli.version } : {}) },
        scan,
        hooks: {
          installed: st.installed,
          partial: st.partial,
          ...(st.transport ? { transport: st.transport } : {}),
          ports: st.ports,
          serverRunning: server.running,
          ...(server.port !== undefined ? { serverPort: server.port } : {})
        },
        counts: hookCounters.snapshot(now),
        startup: startupIssues()
      });
    }),
    // (v0.3.0) read-only: the sessions 0.2.1 started from the office (Settings lists them)
    handle('office:pastSessions', () => readOfficeSessions(pastSessionsFile)),
    handle('hooks:uninstall', async () => {
      await serverOp(async () => {
        await installer.uninstall();
      });
      settings.update({ hooks: { enabled: false } }); // → syncServer stops the server
      await serverOp(async () => {
        const st = await installer.status();
        if (!st.installed && !st.partial) await stopServer();
      });
      const status = await hooksStatus();
      void notifyEnvChanged();
      return status;
    })
  ]);

  // (v0.3.0) a hook server that cannot start leaves the office without live signals, not without
  // the office (recorded for the self-check)
  try {
    await syncServer();
    if (serverError !== undefined) recordStartupIssue('hooks', serverErrorCode ?? 'error');
  } catch (err) {
    recordStartupIssue('hooks', err);
  }

  // macOS, started from Finder / the Dock: CLAUDE_CONFIG_DIR exported by the user's shell is not
  // in our environment. The login-shell probe (already running for the PATH, once per launch, in
  // the background — startup never waits for it) reports it; when it applies, the watched dirs
  // and the settings.json precise mode uses follow it, without a restart.
  if (!noProbes) {
    void shellConfigDir.then(async (dir) => {
      if (!dir || disposed) return;
      claudeEnv = claudeEnvFor(process.env, dir);
      log('CLAUDE_CONFIG_DIR from the login shell applies (the app was not started with it)');
      try {
        await core.setClaudeConfigDir?.(dir);
      } catch (err) {
        log(`config dir change failed: ${errorMessage(err)}`);
      }
      if (!disposed) await syncServer();
    });
  }

  return {
    env,
    async dispose() {
      if (disposed) return;
      disposed = true;
      offSettings();
      disposeIpc();
      await server.stop().catch(() => undefined);
      await hookCounters.dispose();
    }
  };
}
