/**
 * (v0.3.0) The office is read-only: it shows Claude Code sessions and never starts, steers,
 * answers or stops one. This file fails when `src/` gains a way to do that:
 *   - an import of the Agent SDK (or any other `@anthropic-ai/*` / MCP SDK package),
 *   - a child process started outside the allow-list below (each entry says why it is there),
 *   - an IPC channel or `window.office` method named after a dispatch / approval verb.
 * A new legitimate child process needs its own entry here, with its reason, in the same change.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '@shared/ipc';

const ROOT = join(import.meta.dirname, '..', '..');
const SRC = join(ROOT, 'src');

/** Files that may start a child process, and why. Nothing else in src/ may. */
const CHILD_PROCESS_ALLOWED: Record<string, string> = {
  // "continue in terminal": opens the user's terminal app with `claude --resume <id>` for the user to run
  'src/main/shell/terminal.ts': 'opens a terminal window for the user; the office does not run the session',
  // the CLI locator: `claude --version`, the login-shell PATH / CLAUDE_CONFIG_DIR probe, `npm config get prefix`
  'src/main/linkage/claudeLocator.ts': 'finds the Claude Code CLI and its version; never starts a session'
  // (the staff directory's git probe is a file-system stat of `.git`, not a process)
};

/** first word of a channel segment or a `window.office` method that would act on a session */
const ACTING_VERB = /^(dispatch|approv|deny|reject|respond|reply|answer|interrupt|stop|kill|abort|cancel|send|message|prompt|steer|launch|spawn|start)/i;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(name)) out.push(p);
  }
  return out;
}

const FILES = sourceFiles(SRC).map((p) => ({ path: relative(ROOT, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }));

/** module specifiers a file imports (static, dynamic, require, re-export) */
function specifiers(text: string): string[] {
  const out: string[] = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1]!);
  return out;
}

describe('the office is read-only', () => {
  it('scans the source tree', () => {
    expect(FILES.length).toBeGreaterThan(100);
    expect(FILES.some((f) => f.path === 'src/main/index.ts')).toBe(true);
  });

  it('no source file imports the Agent SDK (or another Anthropic / MCP SDK package)', () => {
    const hits = FILES.flatMap((f) =>
      specifiers(f.text)
        .filter((s) => /^@anthropic-ai\/|^@modelcontextprotocol\//.test(s))
        .map((s) => `${f.path}: ${s}`)
    );
    expect(hits).toEqual([]);
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    expect(Object.keys(pkg.dependencies ?? {}).filter((d) => /^@anthropic-ai\/|^@modelcontextprotocol\//.test(d))).toEqual([]);
  });

  it('child processes are started only by the allow-listed files', () => {
    const users = FILES.filter((f) => specifiers(f.text).some((s) => s === 'child_process' || s === 'node:child_process')).map((f) => f.path);
    expect(users.filter((p) => !(p in CHILD_PROCESS_ALLOWED))).toEqual([]);
    // the list stays current: every entry still needs its permission
    expect(Object.keys(CHILD_PROCESS_ALLOWED).filter((p) => !users.includes(p))).toEqual([]);
    // Electron's own process launcher is not used either
    expect(FILES.filter((f) => /\butilityProcess\b/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('no IPC channel is named after a dispatch / approval verb', () => {
    const channels = [...INVOKE_CHANNELS, ...SEND_CHANNELS, ...EVENT_CHANNELS] as string[];
    expect(channels.length).toBeGreaterThan(20);
    expect(channels.filter((c) => c.split(':').some((part) => ACTING_VERB.test(part)))).toEqual([]);
    // what the office does have stays allowed (this regex must not catch it)
    expect(['shell:resumeInTerminal', 'agents:acknowledge', 'hooks:install', 'staff:edit'].filter((c) => c.split(':').some((p) => ACTING_VERB.test(p)))).toEqual([]);
  });

  it('no window.office method is named after a dispatch / approval verb', () => {
    const preload = FILES.find((f) => f.path === 'src/preload/index.ts')!.text;
    const body = preload.slice(preload.indexOf('const api: OfficeAPI = {'));
    const keys = [...body.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]!);
    expect(keys).toContain('getInitialState');
    expect(keys).toContain('resumeInTerminal');
    expect(keys.filter((k) => ACTING_VERB.test(k))).toEqual([]);
  });
});
