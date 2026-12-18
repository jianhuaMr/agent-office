/**
 * Claude linkage: CLI detection, SDK dispatch runner, role presets, hook server + installer.
 *
 * IPC owned here: env:get, dispatch:*, hooks:*
 *
 * The hook server runs while precise mode is enabled (`settings.hooks.enabled`) or our
 * hooks are found in settings.json (so installed hooks never point at a dead port).
 * `~/.claude/settings.json` is only written by explicit hooks:install / hooks:uninstall.
 *
 * E2E safety: with AGENT_OFFICE_E2E=1 dispatch uses a scripted fake SDK (no Claude Code
 * process, no credentials) unless AGENT_OFFICE_E2E_REAL_SDK=1.
 */
import { randomBytes } from 'node:crypto';
import { constants as fsConstants, existsSync, promises as fsp } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import type { ClaudeEnvInfo, HookTransport, HooksStatus } from '@shared/types';
import type { LinkageDeps, LinkageHandle } from '../contracts';
import { combineDisposers, errorMessage, handle } from '../ipc';
import { loadAgentSdk, probeAgentSdk } from '../sdk';
import { shellConfigDirOverride } from '../core/configDirs';
import { setResumeClaudePath } from '../shell/terminal';
import { claudeEnvFor, dispatchBaseEnv, otherHookConfigDirs, primaryConfigDir } from './claudeEnv';
import { ClaudeLocator, sdkLaunchOptions, type ClaudeCliInfo } from './claudeLocator';
import { HooksInstaller, chooseHookPort, hooksVersionError, resolveHookTransport } from './hooks/installer';
import { HookServer } from './hooks/server';
import { classifyHook, HOOK_STATS_FILE, HookCounters } from '../diagnostics/hookCounters';
import { appFacts, buildSelfCheck } from '../diagnostics/selfCheck';
import { scanTranscripts } from '../diagnostics/transcriptScan';
import { OFFICE_SESSIONS_FILE, openOfficeSessionLog } from './officeSessions';
import { listRoles } from './roles';
import { createScriptedSdk } from './scriptedSdk';
import { OfficeAgentRunner, codedError, type LaunchOptions, type SdkModule } from './sdkRunner';

const E2E = process.env.AGENT_OFFICE_E2E === '1';
const log = (line: string): void => console.log(`[linkage] ${line}`);

export { primaryConfigDir } from './claudeEnv';

/** Dev only: the SDK's own platform CLI package (not shipped in packaged builds). */
function sdkBundledCli(): string | undefined {
  if (app.isPackaged) return undefined;
  try {
    const sdkEntry = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk');
    const scope = dirname(dirname(sdkEntry)); // node_modules/@anthropic-ai
    const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
    for (const suffix of ['', '-musl']) {
      const p = join(scope, `claude-agent-sdk-${process.platform}-${process.arch}${suffix}`, exe);
      if (existsSync(p)) return p;
    }
  } catch {
    /* not resolvable */
  }
  return undefined;
}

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
  if (deps.settings.get().hooks.token) return;
  deps.settings.update({ hooks: { token: randomBytes(18).toString('base64url') } });
}

function envSignature(e: ClaudeEnvInfo): string {
  const h = e.hooks;
  return JSON.stringify([
    e.cliFound,
    e.cliPath,
    e.cliVersion,
    e.sdkAvailable,
    h.installed,
    h.partial,
    h.transport,
    h.targetTransport,
    h.serverRunning,
    h.port,
    h.error,
    h.lastEventAt !== undefined,
    e.configDirs.map((d) => [d.path, d.exists])
  ]);
}

export async function startLinkage(deps: LinkageDeps): Promise<LinkageHandle> {
  const { settings, core, shell } = deps;
  ensureToken(deps);

  /* ------------------------------ CLI locator ------------------------------ */

  const locator = new ClaudeLocator({
    overridePath: () => settings.get().claudeExecutablePath,
    sdkBundledCli,
    electronExecPath: process.execPath
  });
  // Scripted E2E dispatch never starts Claude Code: skip the probes (login shell, `claude
  // --version`) and report the scripted SDK as the CLI, so E2E runs are the same on every machine.
  const scripted = E2E && process.env.AGENT_OFFICE_E2E_REAL_SDK !== '1';
  const SCRIPTED_CLI: ClaudeCliInfo = { found: true, path: 'scripted E2E SDK (no Claude Code process)' };
  // "continue in terminal" (macOS) runs the CLI found here rather than a bare `claude`, which a
  // Terminal window opened by the app may resolve differently (never the dev-only SDK copy)
  const rememberCli = (info: ClaudeCliInfo): ClaudeCliInfo => {
    setResumeClaudePath(info.found && info.source !== 'sdk-bundled' ? info.path : undefined);
    return info;
  };
  const locateCli = (refresh?: boolean): Promise<ClaudeCliInfo> =>
    scripted ? Promise.resolve(SCRIPTED_CLI) : (refresh ? locator.refresh() : locator.locate()).then(rememberCli);
  if (!scripted) void locateCli(); // warm the cache (login-shell PATH probe + `claude --version`)

  // the environment whose CLAUDE_CONFIG_DIR says where settings.json lives and which dispatched
  // sessions run with (see below); `shellConfigDir` settles once the login-shell probe has
  const shellConfigDir: Promise<string | undefined> = scripted
    ? Promise.resolve(undefined)
    : locator
        .shellEnv()
        .then((sh) => shellConfigDirOverride({ platform: process.platform, processEnv: process.env, shellValue: sh.CLAUDE_CONFIG_DIR }))
        .catch(() => undefined);
  let claudeEnv: NodeJS.ProcessEnv = process.env;

  /* ------------------------------ hook server ------------------------------ */

  let serverError: string | undefined;
  let firstHookSeen = false;
  // (v0.3.0) self-check counters: hook traffic by name / refusal reason, counts only
  const hookCounters = await HookCounters.open({ filePath: settings.filePath ? join(dirname(settings.filePath), HOOK_STATS_FILE) : '', log });
  const server = new HookServer({
    sink: core.sink,
    token: () => settings.get().hooks.token,
    onHook: () => {
      if (!firstHookSeen) {
        firstHookSeen = true;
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
  // macOS/Linux: curl on the PATH Claude Code sees (login-shell PATH; the process PATH in scripted
  // E2E runs). Windows: Git Bash, found the way Claude Code finds it (Git for Windows ships curl).
  let commandProbe: Promise<boolean> | undefined;
  const commandRunnable = (): Promise<boolean> => {
    commandProbe ??= (async () => {
      if (process.platform === 'win32') {
        const bash = await locator.findGitBash();
        log(bash ? `precise mode: Git Bash at ${bash}` : 'precise mode: Git Bash not found, auto uses http');
        return bash !== undefined;
      }
      if (process.platform !== 'darwin' && process.platform !== 'linux') return false;
      const pathList = scripted ? (process.env.PATH ?? '') : await locator.searchPath();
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
    transport: targetTransport
  });

  /** Precise mode needs Claude Code >= 2.1.75; an unknown version (no CLI, scripted E2E SDK) is allowed. */
  async function checkCliVersion(): Promise<void> {
    const cli = await locateCli(false);
    const tooOld = hooksVersionError(cli.found && !scripted ? cli.version : undefined);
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
      if (port !== wanted) log(`hook port ${wanted} is busy, using ${port} for this run`);
    } catch (err) {
      serverError = errorMessage(err);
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
    let error = st.error ?? serverError;
    if (!error && st.ports.length > 0 && server.running && !st.ports.includes(port)) {
      error = `PORT_MISMATCH: the installed hooks point to port ${st.ports.join(', ')} but the hook server listens on ${port}. Reinstall the hooks.`;
    }
    return {
      installed: st.installed,
      partial: st.partial,
      settingsPath: st.settingsPath,
      serverRunning: server.running,
      port,
      ...(server.lastEventAt !== undefined ? { lastEventAt: server.lastEventAt } : {}),
      ...(error ? { error } : {}),
      ...(st.transport && (st.installed || st.partial) ? { transport: st.transport } : {}),
      ...(st.elsewhere.length > 0 ? { otherSettingsPaths: st.elsewhere } : {}),
      targetTransport: target
    };
  }

  /* ------------------------------ dispatch runner ------------------------------ */

  if (scripted) log('E2E mode: dispatch uses the scripted SDK (no Claude Code process is started)');

  const loadSdk = async (): Promise<SdkModule> => {
    if (scripted) return createScriptedSdk();
    try {
      const sdk = await loadAgentSdk();
      return { query: sdk.query };
    } catch (err) {
      throw codedError('SDK_LOAD_FAILED', `Could not load the Claude Agent SDK: ${errorMessage(err)}`);
    }
  };

  const resolveLaunch = async ({ onStderr }: { onStderr: (chunk: string) => void }): Promise<LaunchOptions> => {
    if (scripted) return {};
    let info = await locator.locate();
    if (!info.found) info = await locator.refresh(); // maybe installed since the last probe
    if (!info.found || !info.launch) {
      void notifyEnvChanged();
      throw codedError(
        'CLI_NOT_FOUND',
        info.error ?? 'Claude Code CLI (claude) was not found. Install Claude Code or set its path in Settings.'
      );
    }
    // the same CLAUDE_CONFIG_DIR as hooks and watching (not bare process.env): wait for the probe
    const base = dispatchBaseEnv(claudeEnvFor(process.env, await shellConfigDir), `agent-office/${app.getVersion()}`);
    const env = await locator.childEnv(base);
    return { ...sdkLaunchOptions(info.launch, { onStderr }), env };
  };

  // (v0.2.1) which sessions the office dispatched, for the version that removes dispatch
  const officeSessions = openOfficeSessionLog({ filePath: settings.filePath ? join(dirname(settings.filePath), OFFICE_SESSIONS_FILE) : '', log });
  const runner = new OfficeAgentRunner({
    sink: core.sink,
    settings,
    loadSdk,
    resolveLaunch,
    isKnownAgent: (id) => core.registry.get(id) !== undefined,
    // (WP9) the registry's view of the turn: a process exit closes it as an error (TRUST §2.2)
    turnOpen: (id) => {
      const st = core.registry.get(id)?.status;
      return st === 'working' || st === 'waiting';
    },
    onDispatched: (rec) => void officeSessions.record(rec),
    log
  });

  /* ------------------------------ env info ------------------------------ */

  async function env(refresh?: boolean): Promise<ClaudeEnvInfo> {
    if (refresh) commandProbe = undefined;
    const [cli, sdk, hooks] = await Promise.all([
      locateCli(refresh),
      probeAgentSdk(),
      hooksStatus()
    ]);
    return {
      cliFound: cli.found,
      ...(cli.path ? { cliPath: cli.path } : {}),
      ...(cli.version ? { cliVersion: cli.version } : {}),
      sdkAvailable: sdk.available,
      ...(sdk.error ? { sdkError: sdk.error } : {}),
      configDirs: core.configDirStats().map((d) => ({ path: d.path, exists: d.exists, sessionCount: d.sessionCount })),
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
    handle('dispatch:roles', () => listRoles()),
    handle('dispatch:start', (_e, spec) => runner.dispatch(spec)),
    handle('dispatch:send', (_e, agentId, text) => runner.send(agentId, text)),
    handle('dispatch:interrupt', (_e, agentId) => runner.interrupt(agentId)),
    handle('dispatch:stop', (_e, agentId) => runner.stop(agentId)),
    handle('dispatch:approve', (_e, agentId, requestId, decision) => runner.respond(agentId, requestId, decision)),
    handle('hooks:preview', async () => {
      await checkCliVersion();
      return installer.preview();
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
        counts: hookCounters.snapshot(now)
      });
    }),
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

  await syncServer();

  // macOS, started from Finder / the Dock: CLAUDE_CONFIG_DIR exported by the user's shell is not
  // in our environment. The login-shell probe (already running for the PATH, once per launch, in
  // the background — startup never waits for it) reports it; when it applies, the watched dirs
  // and the settings.json precise mode uses follow it, without a restart.
  if (!scripted) {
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
      runner.disposeAll();
      await server.stop().catch(() => undefined);
      await hookCounters.dispose();
    }
  };
}
