/**
 * The tool words of Claude Code sessions, as the state core needs them (see `SourceDialect`).
 * PURE TS (the registry imports it as its default dialect).
 */
import { mayNeedPermission } from '@shared/tools';
import type { PermissionPolicy, SourceDialect } from './sessionSource';

const EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const DELEGATION_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task']);

export const CLAUDE_CODE_DIALECT: SourceDialect = {
  isEditTool: (name) => EDIT_TOOLS.has(name),
  isDelegationTool: (name) => DELEGATION_TOOLS.has(name),
  isQuestionTool: (name) => name === 'AskUserQuestion',
  // leaving plan mode asks the person to accept the plan
  mayAskPermission: (name) => mayNeedPermission(name) || name === 'ExitPlanMode',
  permissionPolicy(mode): PermissionPolicy {
    switch (mode) {
      case 'bypassPermissions':
      case 'dontAsk':
        return 'never';
      case 'acceptEdits':
        return 'notEdits';
      case 'auto':
        return 'slow';
      default:
        return 'normal';
    }
  }
};
