/** Platform-dependent strings: shortcut labels, resume commands. */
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
