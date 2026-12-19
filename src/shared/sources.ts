/**
 * (WP9) Where an agent's session runs — the "source" shown in the detail panel and the coverage
 * notes (docs/TRUST.md §2.5). Owned by the architect. Pure, no Electron / DOM.
 *
 * Derived from `AgentSnapshot.origin` (demo wins) and `entrypoint` (the transcript's
 * `entrypoint` field = the CLI's CLAUDE_CODE_ENTRYPOINT). Only values verified locally are
 * mapped — in the Agent SDK's bundled code (`@anthropic-ai/claude-agent-sdk`, checked while it
 * was a dependency; it sets and classifies CLAUDE_CODE_ENTRYPOINT) and in the repository's
 * transcript fixtures (sessions an earlier version of the office started report `sdk-ts`):
 *
 *   cli                                   terminal     (fixtures; SDK default case)
 *   claude-vscode                         vscode       (SDK classification)
 *   claude-desktop, claude-desktop-3p     desktop      (SDK checks these for the desktop app)
 *   sdk-ts, sdk-py, sdk-cli               sdk          (SDK sets sdk-ts; classified as SDK)
 *   remote_mobile                         mobile       (SDK classification: remote)
 *   remote, remote_*                      remote       (SDK classification: remote)
 *
 * Anything else (e.g. `local-agent`, `mcp`, `claude-code-github-action`) is 'other' and the UI
 * shows the raw value; no entrypoint at all is 'unknown'. There is no verified JetBrains value:
 * the JetBrains plugin runs the CLI, so its sessions are expected to report `cli`.
 */
import type { AgentSnapshot } from './types';

export type SourceKind = 'terminal' | 'vscode' | 'desktop' | 'sdk' | 'mobile' | 'remote' | 'demo' | 'other' | 'unknown';

export const SOURCE_KINDS: readonly SourceKind[] = ['terminal', 'vscode', 'desktop', 'sdk', 'mobile', 'remote', 'demo', 'other', 'unknown'];

/** i18n key of a source's label (renderer dictionaries: `source.<kind>`). 'other' takes `{ raw }`. */
export function sourceI18nKey(kind: SourceKind): `source.${SourceKind}` {
  return `source.${kind}`;
}

export function sourceOf(a: Pick<AgentSnapshot, 'entrypoint' | 'origin'>): SourceKind {
  if (a.origin === 'demo') return 'demo';
  const e = (a.entrypoint ?? '').trim();
  if (!e) return 'unknown';
  switch (e) {
    case 'cli':
      return 'terminal';
    case 'claude-vscode':
      return 'vscode';
    case 'claude-desktop':
    case 'claude-desktop-3p':
      return 'desktop';
    case 'sdk-ts':
    case 'sdk-py':
    case 'sdk-cli':
      return 'sdk';
    case 'remote_mobile':
      return 'mobile';
    default:
      return e === 'remote' || e.startsWith('remote_') ? 'remote' : 'other';
  }
}
