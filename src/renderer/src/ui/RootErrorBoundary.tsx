/**
 * (v0.3.0) The error boundary at the root of each window (main, widget, board). A render error
 * no longer unmounts the whole page into an empty window: a small panel says in plain words that
 * this part could not be shown, with "重试" (mounts the page again). Only the error's type
 * (`TypeError`, …) is sent to the main process for the local log — never its message or stack,
 * which can quote names and text from the office. The other windows are separate pages and are
 * not affected.
 *
 * Uncaught errors and unhandled promise rejections of the page are reported the same way
 * (type only, each kind at most once a minute).
 *
 * E2E (`?e2e=1`): `window.__aoForceRenderError()` makes the next render inside the boundary throw
 * once, so a test can see the panel and "重试".
 *
 * (v0.3.0) `autoRetry` (the widget and the board, which nobody may click for hours): the panel
 * retries by itself after 5 s, 30 s and 2 min, then stays with its "重试" button. A page that then
 * stays up for AUTO_RETRY_RESET_MS starts the count again.
 */
import { Component, Fragment, useSyncExternalStore, type ErrorInfo, type ReactNode } from 'react';
import type { RendererErrorWhere } from '@shared/ipc';
import { translate } from '../i18n';
import { officeStore } from '../store/store';
import { IS_E2E } from './lib/e2e';

const REPORT_INTERVAL_MS = 60_000;
const lastReported = new Map<string, number>();

/** the error's type only: its class name when it is a plain identifier, else 'Error' */
export function errorTypeName(err: unknown): string {
  if (err instanceof Error) return /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(err.name) ? err.name : 'Error';
  return err === null ? 'null' : typeof err;
}

/** send the error type to the main process (throttled per kind) */
export function reportRendererError(where: RendererErrorWhere, err: unknown, now: number = Date.now()): void {
  const name = errorTypeName(err);
  const key = `${where}:${name}`;
  const last = lastReported.get(key);
  if (last !== undefined && now - last < REPORT_INTERVAL_MS) return;
  lastReported.set(key, now);
  try {
    window.office?.reportRendererError?.(where, name);
  } catch {
    /* reporting never throws */
  }
}

let installed = false;
/** window-level uncaught errors and unhandled rejections → the local log (type only) */
export function installRendererErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (e) => reportRendererError('window', e.error ?? new Error('ErrorEvent')));
  window.addEventListener('unhandledrejection', (e) => reportRendererError('promise', e.reason));
}

/* ------------------------------ E2E: forced render error ------------------------------ */

let forceError = false;
const forceListeners = new Set<() => void>();
const subscribeForce = (cb: () => void): (() => void) => {
  forceListeners.add(cb);
  return () => forceListeners.delete(cb);
};

if (IS_E2E && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__aoForceRenderError = () => {
    forceError = true;
    for (const cb of [...forceListeners]) cb();
  };
}

/** throws once when a test asked for it (E2E only; renders nothing) */
function ForcedErrorProbe(): null {
  const force = useSyncExternalStore(subscribeForce, () => forceError);
  // keeps throwing until "重试" clears it (React renders a failed tree more than once)
  if (force) throw new TypeError('forced render error (E2E)');
  return null;
}

/* ------------------------------------- automatic retry ------------------------------------- */

/** pauses before the 1st, 2nd and 3rd automatic retry in a row; after that the panel stays */
export const AUTO_RETRY_DELAYS_MS: readonly number[] = [5_000, 30_000, 120_000];
/** an automatic retry this long ago that held: the next error starts the count again */
export const AUTO_RETRY_RESET_MS = 10 * 60_000;

export interface AutoRetryState {
  /** automatic retries in a row so far */
  tries: number;
  /** when the last one ran (0: never) */
  lastAt: number;
}

/** An error was caught at `now`: the pause before retrying by itself (null: keep the panel), and the count. */
export function autoRetryStep(s: AutoRetryState, now: number, delays: readonly number[] = AUTO_RETRY_DELAYS_MS): { delayMs: number | null; tries: number } {
  const tries = s.lastAt > 0 && now - s.lastAt >= AUTO_RETRY_RESET_MS ? 0 : s.tries;
  const delayMs = delays[tries];
  return delayMs === undefined ? { delayMs: null, tries } : { delayMs, tries: tries + 1 };
}

/* ------------------------------------- the panel ------------------------------------- */

interface Props {
  /** the widget's panel is compact and makes the widget take clicks while it is shown */
  compact?: boolean;
  /** (v0.3.0) retry by itself (AUTO_RETRY_DELAYS_MS): windows nobody clicks (widget, board) */
  autoRetry?: boolean;
  /** called when the panel appears (the widget sizes its window for it) */
  onPanel?: () => void;
  children: ReactNode;
}

interface State {
  failed: boolean;
  /** bumped by "重试": the page below mounts again from scratch */
  generation: number;
}

export class RootErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, generation: 0 };
  private auto: AutoRetryState = { tries: 0, lastAt: 0 };
  private autoTimer: ReturnType<typeof setTimeout> | null = null;

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, _info: ErrorInfo): void {
    reportRendererError('render', error);
    this.props.onPanel?.();
    if (this.props.autoRetry && this.autoTimer === null) {
      const step = autoRetryStep(this.auto, Date.now());
      this.auto = { ...this.auto, tries: step.tries };
      if (step.delayMs !== null) {
        this.autoTimer = setTimeout(() => {
          this.autoTimer = null;
          this.auto = { ...this.auto, lastAt: Date.now() };
          this.retry();
        }, step.delayMs);
      }
    }
  }

  override componentWillUnmount(): void {
    this.clearAutoRetry();
  }

  private clearAutoRetry(): void {
    if (this.autoTimer !== null) clearTimeout(this.autoTimer);
    this.autoTimer = null;
  }

  private retry = (): void => {
    this.clearAutoRetry();
    forceError = false;
    this.setState((s) => ({ failed: false, generation: s.generation + 1 }));
  };

  /** "重试" clicked: someone is there, the automatic count starts again */
  private retryByHand = (): void => {
    this.auto = { tries: 0, lastAt: 0 };
    this.retry();
  };

  override render(): ReactNode {
    if (this.state.failed) return <ErrorPanel compact={this.props.compact === true} onRetry={this.retryByHand} />;
    return (
      <Fragment key={this.state.generation}>
        {IS_E2E ? <ForcedErrorProbe /> : null}
        {this.props.children}
      </Fragment>
    );
  }
}

function ErrorPanel({ compact, onRetry }: { compact: boolean; onRetry: () => void }): React.JSX.Element {
  const locale = officeStore.getState().locale;
  return (
    <div
      role="alert"
      data-testid="render-error"
      style={{
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: compact ? 6 : 12,
        width: compact ? 'calc(100vw - 8px)' : '100%',
        height: compact ? 'calc(100vh - 8px)' : '100vh',
        margin: compact ? 4 : 0,
        padding: compact ? '8px 10px' : 24,
        borderRadius: compact ? 10 : 0,
        background: '#1b1820',
        color: '#e8e2f0',
        font: `${compact ? 12 : 14}px/1.5 system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif`,
        textAlign: 'center'
      }}
    >
      <strong style={{ fontSize: compact ? 13 : 18 }}>{translate(locale, 'renderError.title')}</strong>
      {compact ? null : <span style={{ color: '#b9b0c6', maxWidth: 420 }}>{translate(locale, 'renderError.body')}</span>}
      <button
        type="button"
        data-testid="render-error-retry"
        onClick={onRetry}
        style={{
          padding: compact ? '3px 12px' : '6px 18px',
          border: 0,
          borderRadius: 6,
          background: '#6f5bd6',
          color: '#fff',
          font: 'inherit',
          fontWeight: 600,
          cursor: 'pointer'
        }}
      >
        {translate(locale, 'renderError.retry')}
      </button>
    </div>
  );
}
