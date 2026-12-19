/**
 * (v0.3.0) The root error boundary's reporting: only the error's type reaches the main process
 * (never the message), each kind at most once a minute.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorTypeName, reportRendererError } from '../../../../src/renderer/src/ui/RootErrorBoundary';

const g = globalThis as unknown as { window?: unknown };

afterEach(() => {
  delete g.window;
});

describe('errorTypeName', () => {
  it('the class name of an Error, nothing of its message', () => {
    expect(errorTypeName(new TypeError('secret text'))).toBe('TypeError');
    class CustomThing extends Error {
      override name = 'CustomThing';
    }
    expect(errorTypeName(new CustomThing('x'))).toBe('CustomThing');
    const forged = new Error('x');
    forged.name = 'Name with spaces and a prompt';
    expect(errorTypeName(forged)).toBe('Error');
    expect(errorTypeName('a string')).toBe('string');
    expect(errorTypeName(null)).toBe('null');
    expect(errorTypeName({ a: 1 })).toBe('object');
  });
});

describe('reportRendererError', () => {
  it('sends the type only, throttled per kind', () => {
    const report = vi.fn();
    g.window = { office: { reportRendererError: report } };
    reportRendererError('render', new RangeError('the user prompt'), 1_000_000);
    reportRendererError('render', new RangeError('again'), 1_000_500);
    reportRendererError('window', new RangeError('other kind'), 1_000_600);
    reportRendererError('render', new RangeError('a minute later'), 1_061_000);
    expect(report.mock.calls).toEqual([
      ['render', 'RangeError'],
      ['window', 'RangeError'],
      ['render', 'RangeError']
    ]);
  });

  it('never throws (no preload, or a preload without the method)', () => {
    expect(() => reportRendererError('promise', new Error('x'), 1)).not.toThrow();
    g.window = { office: {} };
    expect(() => reportRendererError('promise', new SyntaxError('x'), 2)).not.toThrow();
  });
});
