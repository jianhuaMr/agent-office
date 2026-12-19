/**
 * (v0.3.0) Startup degradation (src/main/diagnostics/startupIssues.ts): a failing startup step is
 * recorded with its code or type only, its fallback is used, and the steps after it still run.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { clearStartupIssue, clearStartupIssuesForTests, issueCode, recordStartupIssue, softStep, softStepSync, startupIssues } from '../../../src/main/diagnostics/startupIssues';

afterEach(() => clearStartupIssuesForTests());

describe('issueCode', () => {
  it('a code, else the error type, else a given token; never a message', () => {
    expect(issueCode(Object.assign(new Error("EACCES: open '/home/someone/x'"), { code: 'EACCES' }))).toBe('EACCES');
    expect(issueCode(new TypeError('secret'))).toBe('TypeError');
    expect(issueCode('corrupt')).toBe('corrupt');
    expect(issueCode('a message with spaces')).toBe('error');
    expect(issueCode({ code: 'lower case' })).toBe('error');
    expect(issueCode(undefined)).toBe('error');
    const e = new Error('x');
    e.name = 'name with /home/someone';
    expect(issueCode(e)).toBe('error');
  });
});

describe('softStep', () => {
  it('one failing step: recorded, its fallback used, the next steps still run', async () => {
    const ran: string[] = [];
    const settings = await softStep('settings', async () => {
      ran.push('settings');
      return 'file';
    });
    const staff = await softStep(
      'staff',
      async () => {
        ran.push('staff');
        throw Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' });
      },
      () => 'in memory'
    );
    const board = softStepSync('board', () => {
      ran.push('board');
      throw new RangeError('display gone');
    });
    const tray = softStepSync('tray', () => {
      ran.push('tray');
      return 'tray';
    });
    expect({ settings, staff, board, tray }).toEqual({ settings: 'file', staff: 'in memory', board: undefined, tray: 'tray' });
    expect(ran).toEqual(['settings', 'staff', 'board', 'tray']);
    expect(startupIssues()).toEqual([
      { step: 'staff', error: 'EISDIR' },
      { step: 'board', error: 'RangeError' }
    ]);
  });

  it('a synchronous throw inside an async step is caught too', async () => {
    const v = await softStep('linkage', () => {
      throw new Error('boom');
    });
    expect(v).toBeUndefined();
    expect(startupIssues()).toEqual([{ step: 'linkage', error: 'Error' }]);
  });

  it('the first failure of a step is kept', () => {
    recordStartupIssue('hooks', Object.assign(new Error('x'), { code: 'EADDRINUSE' }));
    recordStartupIssue('hooks', new Error('later'));
    expect(startupIssues()).toEqual([{ step: 'hooks', error: 'EADDRINUSE' }]);
  });

  it('a step that works again later in the run is no longer listed; the others stay', () => {
    recordStartupIssue('staff', 'unavailable');
    recordStartupIssue('hooks', Object.assign(new Error('x'), { code: 'EADDRINUSE' }));
    clearStartupIssue('staff');
    expect(startupIssues()).toEqual([{ step: 'hooks', error: 'EADDRINUSE' }]);
    clearStartupIssue('staff'); // nothing recorded: nothing happens
    clearStartupIssue('hooks');
    expect(startupIssues()).toEqual([]);
    // failing again afterwards is recorded again
    recordStartupIssue('hooks', 'error');
    expect(startupIssues()).toEqual([{ step: 'hooks', error: 'error' }]);
  });
});
