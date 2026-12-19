/**
 * (v0.3.0) Where to answer a colleague: said per entry point, "the terminal" only for CLI
 * sessions, and "continue in terminal" only for them.
 */
import { describe, expect, it } from 'vitest';
import { translate } from '../../../../src/renderer/src/i18n';
import { canResumeInTerminal, handleWhereKey } from '../../../../src/renderer/src/ui/lib/handleWhere';

describe('handleWhere', () => {
  const zh = (entrypoint: string | undefined, origin: 'cli' | 'demo' = 'cli') =>
    translate('zh-CN', handleWhereKey({ origin, ...(entrypoint !== undefined ? { entrypoint } : {}) }));

  it('names the desktop app for desktop sessions and stays neutral when unknown', () => {
    expect(zh('claude-desktop')).toBe('在 Claude 桌面应用里处理。');
    expect(zh('claude-desktop-3p')).toBe('在 Claude 桌面应用里处理。');
    expect(zh(undefined)).toBe('在 Claude 里处理。');
    expect(zh('local-agent')).toBe('在 Claude 里处理。');
    expect(zh('sdk-ts')).toBe('在 Claude 里处理。');
    expect(zh('claude-vscode')).toBe('在编辑器里的 Claude 处理。');
    expect(zh('cli')).toBe('回到运行这个会话的终端里处理。');
    expect(zh('cli', 'demo')).toBe('在 Claude 里处理。');
    for (const e of [undefined, 'claude-desktop', 'claude-vscode', 'sdk-ts', 'remote_mobile']) expect(zh(e)).not.toContain('终端');
  });

  it('continue in terminal: main CLI sessions only', () => {
    expect(canResumeInTerminal({ origin: 'cli', kind: 'main', entrypoint: 'cli' })).toBe(true);
    expect(canResumeInTerminal({ origin: 'cli', kind: 'main', entrypoint: 'claude-desktop' })).toBe(false);
    expect(canResumeInTerminal({ origin: 'cli', kind: 'main' })).toBe(false);
    expect(canResumeInTerminal({ origin: 'cli', kind: 'subagent', entrypoint: 'cli' })).toBe(false);
    expect(canResumeInTerminal({ origin: 'demo', kind: 'main', entrypoint: 'cli' })).toBe(false);
  });
});
