/**
 * (v0.3.0) Where the person answers a colleague's request, in their own words: the terminal for
 * a CLI session, the Claude desktop app for a desktop one, the editor for the VS Code
 * extension, and plain "in Claude" when the entry point is not known (never "the terminal" by
 * default: most people do not run Claude in one). Pure.
 */
import { sourceOf } from '@shared/sources';
import type { AgentSnapshot } from '@shared/types';
import type { MessageKey } from '../../i18n';

export function handleWhereKey(a: Pick<AgentSnapshot, 'entrypoint' | 'origin'>): MessageKey {
  switch (sourceOf(a)) {
    case 'terminal':
      return 'where.terminal';
    case 'desktop':
      return 'where.desktop';
    case 'vscode':
      return 'where.vscode';
    default:
      return 'where.any';
  }
}

/** "Continue in terminal" (a second process running `claude --resume`): CLI sessions only. */
export function canResumeInTerminal(a: Pick<AgentSnapshot, 'entrypoint' | 'origin' | 'kind'>): boolean {
  return a.origin !== 'demo' && a.kind === 'main' && sourceOf(a) === 'terminal';
}
