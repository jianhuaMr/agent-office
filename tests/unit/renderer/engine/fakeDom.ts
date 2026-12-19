/**
 * A minimal stand-in for the browser pieces the engine touches (canvas 2D contexts, document,
 * requestAnimationFrame, timers on a manual clock), so its frame loop can run in a unit test.
 * Nothing is drawn: every context method is a no-op that the test may count.
 */
import { vi } from 'vitest';

export interface FakeLoop {
  /** loop clock (performance.now / rAF timestamps), ms */
  readonly now: number;
  /** pending animation frame callbacks */
  rafs: Map<number, (ts: number) => void>;
  /** context method calls, by name */
  calls: Map<string, number>;
  /** the images passed to drawImage, in order (any context; clear it between frames) */
  drawn: unknown[];
  /** run the pending animation frames at the current loop time */
  frame(): void;
  /** move the loop clock forward by ms, running due timers; no frames */
  advance(ms: number): Promise<void>;
  /** advance by ms, then run the animation frames the timers asked for */
  wakeAfter(ms: number): Promise<void>;
  restore(): void;
}

/** what drawImage was given, by the contexts made from this module */
let drawnSink: unknown[] | null = null;

function fakeContext(calls: Map<string, number>, canvas: unknown): CanvasRenderingContext2D {
  const props: Record<string, unknown> = { canvas };
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      if (key in target) return target[key];
      return (...args: unknown[]) => {
        calls.set(key, (calls.get(key) ?? 0) + 1);
        if (key === 'drawImage') drawnSink?.push(args[0]);
        switch (key) {
          case 'measureText':
            return { width: String(args[0] ?? '').length * 5, actualBoundingBoxAscent: 6, actualBoundingBoxDescent: 2 };
          case 'createImageData':
          case 'getImageData': {
            const w = Math.max(1, Number(key === 'getImageData' ? args[2] : args[0]) || 1);
            const h = Math.max(1, Number(key === 'getImageData' ? args[3] : args[1]) || 1);
            return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
          }
          case 'createLinearGradient':
          case 'createRadialGradient':
            return { addColorStop: () => {} };
          case 'createPattern':
            return {};
          case 'getTransform':
            return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
          case 'isPointInPath':
            return false;
          default:
            return undefined;
        }
      };
    },
    set(target, key, value) {
      if (typeof key === 'string') target[key] = value;
      return true;
    }
  };
  return new Proxy(props, handler) as unknown as CanvasRenderingContext2D;
}

export function fakeCanvas(calls: Map<string, number>, w = 300, h = 150): HTMLCanvasElement {
  const c: Record<string, unknown> = {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    style: {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, x: 0, y: 0, width: c.clientWidth, height: c.clientHeight, right: c.clientWidth, bottom: c.clientHeight }),
    setPointerCapture: () => {},
    releasePointerCapture: () => {}
  };
  let ctx: CanvasRenderingContext2D | null = null;
  c.getContext = () => (ctx ??= fakeContext(calls, c));
  return c as unknown as HTMLCanvasElement;
}

/**
 * installs the fakes; the loop clock is the fake `performance.now()` (starting at 0) and fake
 * timers run with it. `restore()` undoes them.
 */
export function installFakeDom(): FakeLoop {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
  const calls = new Map<string, number>();
  const rafs = new Map<number, (ts: number) => void>();
  const drawn: unknown[] = [];
  drawnSink = drawn;
  let id = 0;
  const loop: FakeLoop = {
    get now() {
      return performance.now();
    },
    rafs,
    calls,
    drawn,
    frame() {
      const due = [...rafs.values()];
      rafs.clear();
      const ts = performance.now();
      for (const cb of due) cb(ts);
    },
    async advance(ms: number) {
      await vi.advanceTimersByTimeAsync(ms);
    },
    async wakeAfter(ms: number) {
      await vi.advanceTimersByTimeAsync(ms);
      loop.frame();
    },
    restore() {
      drawnSink = null;
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  };
  vi.stubGlobal('requestAnimationFrame', (cb: (ts: number) => void) => {
    rafs.set(++id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (h: number) => {
    rafs.delete(h);
  });
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('document', {
    hidden: false,
    fonts: { status: 'loaded' },
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => fakeCanvas(calls)
  });
  return loop;
}
