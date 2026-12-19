/**
 * (v0.3.0) The root error boundary's reporting: only the error's type reaches the main process
 * (never the message), each kind at most once a minute.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTO_RETRY_DELAYS_MS, AUTO_RETRY_RESET_MS, autoRetryStep, errorTypeName, reportRendererError, RootErrorBoundary } from '../../../../src/renderer/src/ui/RootErrorBoundary';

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

describe('automatic retry (widget and board: nobody may click "重试" for hours)', () => {
  it('5 s, 30 s, 2 min, then the panel stays', () => {
    expect(AUTO_RETRY_DELAYS_MS).toEqual([5_000, 30_000, 120_000]);
    let st = { tries: 0, lastAt: 0 };
    const delays: (number | null)[] = [];
    let now = 1_000_000;
    for (let i = 0; i < 5; i++) {
      const step = autoRetryStep(st, now);
      delays.push(step.delayMs);
      now += (step.delayMs ?? 0) + 100;
      st = { tries: step.tries, lastAt: step.delayMs === null ? st.lastAt : now - 100 };
    }
    expect(delays).toEqual([5_000, 30_000, 120_000, null, null]);
  });

  it('a page that stayed up after a retry starts the count again', () => {
    const now = 50_000_000;
    expect(autoRetryStep({ tries: 3, lastAt: now - AUTO_RETRY_RESET_MS }, now)).toEqual({ delayMs: 5_000, tries: 1 });
    expect(autoRetryStep({ tries: 3, lastAt: now - AUTO_RETRY_RESET_MS + 1 }, now)).toEqual({ delayMs: null, tries: 3 });
  });

  /** the boundary outside React: setState applied at once */
  function boundary(autoRetry: boolean): RootErrorBoundary {
    const b = new RootErrorBoundary({ autoRetry, children: null });
    b.setState = ((update: unknown) => {
      const patch = typeof update === 'function' ? (update as (s: typeof b.state) => Partial<typeof b.state>)(b.state) : update;
      b.state = { ...b.state, ...(patch as Partial<typeof b.state>) };
    }) as typeof b.setState;
    return b;
  }

  function fail(b: RootErrorBoundary): void {
    b.state = { ...b.state, ...RootErrorBoundary.getDerivedStateFromError() };
    b.componentDidCatch(new TypeError('x'), { componentStack: '' });
  }

  it('the panel goes away by itself and the page mounts again; after three tries in a row it stays', () => {
    vi.useFakeTimers();
    try {
      const b = boundary(true);
      for (const delay of AUTO_RETRY_DELAYS_MS) {
        fail(b);
        expect(b.state.failed).toBe(true);
        vi.advanceTimersByTime(delay - 1);
        expect(b.state.failed).toBe(true);
        vi.advanceTimersByTime(1);
        expect(b.state.failed).toBe(false);
      }
      expect(b.state.generation).toBe(3);
      fail(b);
      vi.advanceTimersByTime(60 * 60_000);
      expect(b.state.failed).toBe(true);
      // "重试" by hand: someone is there, the count starts again
      (b as unknown as { retryByHand: () => void }).retryByHand();
      expect(b.state.failed).toBe(false);
      fail(b);
      vi.advanceTimersByTime(AUTO_RETRY_DELAYS_MS[0]!);
      expect(b.state.failed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the main window (no autoRetry) keeps the panel until "重试"', () => {
    vi.useFakeTimers();
    try {
      const b = boundary(false);
      fail(b);
      vi.advanceTimersByTime(60 * 60_000);
      expect(b.state.failed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
