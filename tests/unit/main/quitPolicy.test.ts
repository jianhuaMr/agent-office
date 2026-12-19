import { describe, expect, it } from 'vitest';
import { beforeQuitPlan, handlesSystemShutdown } from '../../../src/main/quitPolicy';

describe('before-quit plan', () => {
  it('a normal quit holds, disposes once, then proceeds', () => {
    expect(beforeQuitPlan('running', false)).toBe('dispose');
    expect(beforeQuitPlan('disposing', false)).toBe('hold');
    expect(beforeQuitPlan('done', false)).toBe('proceed');
  });

  it('a system shutdown / log out never holds the quit, even while a normal disposal runs', () => {
    expect(beforeQuitPlan('running', true)).toBe('fast');
    expect(beforeQuitPlan('disposing', true)).toBe('fast');
    expect(beforeQuitPlan('done', true)).toBe('proceed');
  });

  it('the shutdown signal is wired on macOS only', () => {
    expect(handlesSystemShutdown('darwin')).toBe(true);
    expect(handlesSystemShutdown('linux')).toBe(false);
    expect(handlesSystemShutdown('win32')).toBe(false);
  });
});
