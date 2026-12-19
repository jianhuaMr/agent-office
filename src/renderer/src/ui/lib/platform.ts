/** Platform-dependent strings: shortcut labels, install commands, resume commands. */
import type { AgentSnapshot } from '@shared/types';
import { homepage } from '../../../../../package.json';

export const CLAUDE_DOCS_URL = 'https://docs.claude.com/en/docs/claude-code/setup';
/** package.json `homepage` (the release workflow sets it to the GitHub repository it builds from) */
export const HOMEPAGE_URL: string = homepage;

export function isMac(platform: string): boolean {
  return platform === 'darwin';
}

/** "⌘" on macOS, "Ctrl" elsewhere. */
export function modKey(platform: string): string {
  return isMac(platform) ? '⌘' : 'Ctrl';
}

/** "⌘ Enter" / "Ctrl Enter". */
export function modEnter(platform: string): string {
  return `${modKey(platform)} Enter`;
}

export interface InstallCommands {
  /** official native installer for this platform */
  native: string;
  /** npm alternative (needs Node.js 18+) */
  npm: string;
}

export function installCommands(platform: string): InstallCommands {
  return {
    native: platform === 'win32' ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash',
    npm: 'npm install -g @anthropic-ai/claude-code'
  };
}

/** Quote a path for the user's shell. */
export function shellQuote(path: string, platform: string): string {
  if (platform === 'win32') return `"${path.replace(/"/g, '')}"`;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * `cd '<cwd>' && claude --resume <sessionId>`. Windows: PowerShell syntax (the default shell of
 * Windows Terminal; works in Windows PowerShell 5.1 and pwsh):
 * `Set-Location -LiteralPath '<cwd>'; claude --resume <sessionId>`.
 */
export function resumeCommand(agent: Pick<AgentSnapshot, 'sessionId' | 'project'>, platform: string): string {
  if (platform === 'win32') {
    return `Set-Location -LiteralPath '${agent.project.cwd.replace(/'/g, "''")}'; claude --resume ${agent.sessionId}`;
  }
  return `cd ${shellQuote(agent.project.cwd, platform)} && claude --resume ${agent.sessionId}`;
}

/** Shorten a home-relative path for display: /Users/me/code/x → ~/code/x. */
export function prettyPath(p: string): string {
  return p.replace(/^\/(?:Users|home)\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}

/**
 * (v0.3.0) The other settings.json files that hold office hook entries (`otherSettingsPaths`), for
 * display: shortened like settingsPath, once each, never the primary file itself. Uninstall
 * removes the entries there too, so the UI names them.
 */
export function otherHooksPaths(hooks: { settingsPath: string; otherSettingsPaths?: readonly string[] } | null | undefined): { path: string; display: string }[] {
  if (!hooks?.otherSettingsPaths) return [];
  const seen = new Set<string>([hooks.settingsPath]);
  const out: { path: string; display: string }[] = [];
  for (const path of hooks.otherSettingsPaths) {
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push({ path, display: prettyPath(path) });
  }
  return out;
}
