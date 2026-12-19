/**
 * Claude Code sessions as a `SessionSource`: everything that knows where Claude Code keeps its
 * records lives behind this class — the config dirs to watch (`$CLAUDE_CONFIG_DIR`, `~/.claude`,
 * the extra dirs of the settings), the transcript files under them (TranscriptSource, the
 * transcript parser and its prompt-source classification). The other channel of the same
 * sessions, the observe-only hooks, is received by the linkage (src/main/linkage/hooks), mapped
 * with the same classification and sent to the same sink.
 */
import type { EventSink } from '../../contracts';
import { resolveConfigDirs, watchesHomeDir, type ConfigDirEntry } from '../configDirs';
import { TranscriptSource } from '../transcript/source';
import { CLAUDE_CODE_DIALECT } from './claudeCodeDialect';
import type { SessionSource, SourceDialect } from './sessionSource';

export interface ClaudeCodeSourceOptions {
  sink: EventSink;
  env: NodeJS.ProcessEnv;
  homeDir?: string;
  extraConfigDirs: readonly string[];
  historyHours: number;
  activeWindowMinutes: number;
  now?: () => number;
}

export class ClaudeCodeSource implements SessionSource {
  readonly id = 'claude-code';
  readonly dialect: SourceDialect = CLAUDE_CODE_DIALECT;
  readonly sink: EventSink;

  private env: NodeJS.ProcessEnv;
  private extra: readonly string[];
  private readonly homeDir: string | undefined;
  /** E2E isolation: the real ~/.claude is not watched (see `watchesHomeDir`) */
  private readonly includeHome: boolean;
  private dirs: ConfigDirEntry[];
  private readonly transcripts: TranscriptSource;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(opts: ClaudeCodeSourceOptions) {
    this.sink = opts.sink;
    this.env = opts.env;
    this.extra = opts.extraConfigDirs;
    this.homeDir = opts.homeDir;
    this.includeHome = watchesHomeDir(opts.env);
    if (!this.includeHome) console.log('[core] E2E mode: not watching ~/.claude (only $CLAUDE_CONFIG_DIR and extra dirs)');
    this.dirs = this.resolve();
    this.transcripts = new TranscriptSource({
      configDirs: this.dirs.map((d) => d.path),
      sink: opts.sink,
      historyHours: opts.historyHours,
      activeWindowMinutes: opts.activeWindowMinutes,
      ...(opts.now ? { now: opts.now } : {})
    });
  }

  start(): Promise<void> {
    return this.transcripts.start();
  }

  async stop(): Promise<void> {
    await this.transcripts.stop();
    await this.chain.catch(() => undefined);
  }

  setWindows(w: { historyHours?: number; activeWindowMinutes?: number }): void {
    this.transcripts.setWindows(w);
  }

  /* --------------------------- Claude Code specifics --------------------------- */

  /** the config dirs being watched (resolved, absolute) */
  configDirs(): string[] {
    return this.transcripts.configDirs();
  }

  /** the dirs as resolved, and where each came from (self-check) */
  configDirEntries(): ConfigDirEntry[] {
    return this.dirs.map((d) => ({ ...d }));
  }

  /** number of session files seen per config dir (env info) */
  configDirStats(): { path: string; exists: boolean; sessionCount: number }[] {
    const stats = this.transcripts.stats();
    return this.dirs.map((d) => {
      const st = stats.find((x) => x.path === d.path);
      return { path: d.path, exists: st ? st.exists || d.exists : d.exists, sessionCount: st?.sessionCount ?? 0 };
    });
  }

  /** the environment's CLAUDE_CONFIG_DIR, as the login shell reports it */
  get claudeConfigDir(): string | undefined {
    return this.env.CLAUDE_CONFIG_DIR;
  }

  /**
   * Watch another set of dirs: a new CLAUDE_CONFIG_DIR (`env`) and / or new extra dirs. Resolves
   * with the dirs no longer watched (their sessions leave the office) once the change is applied.
   */
  reconfigure(change: { claudeConfigDir?: string; extraConfigDirs?: readonly string[] }): Promise<{ removed: string[] }> {
    if (change.claudeConfigDir !== undefined) this.env = { ...this.env, CLAUDE_CONFIG_DIR: change.claudeConfigDir };
    if (change.extraConfigDirs !== undefined) this.extra = change.extraConfigDirs;
    this.dirs = this.resolve();
    const paths = this.dirs.map((d) => d.path);
    const next = this.chain.then(() => this.transcripts.setConfigDirs(paths)).then(({ removed }) => ({ removed }));
    this.chain = next.catch(() => undefined);
    return next;
  }

  private resolve(): ConfigDirEntry[] {
    return resolveConfigDirs({ env: this.env, homeDir: this.homeDir, extra: this.extra, includeHome: this.includeHome });
  }
}
