/**
 * (v0.3.0) Keeps a window's page alive (main window, desktop widget, board): a crashed, hung or
 * failed page is loaded again with backoff, and after repeated failures a static fallback page
 * with "重新打开" is shown instead (the policy is pure, in ./recovery.ts). Every step is logged
 * (`renderer.*` events in the local log: window kind, reason, attempt; nothing else).
 *
 * The guard never acts once the window is closing (app quit, the window destroyed on purpose).
 */
import type { BrowserWindow, WebContents } from 'electron';
import type { Locale } from '@shared/types';
import { logEvent } from '../diagnostics/log';
import { loadRendererPage } from '../paths';
import {
  HEARTBEAT_CHECK_MS,
  HEARTBEAT_LIMIT_MS,
  heartbeatTimingFromEnv,
  heartbeatVerdict,
  isReopenUrl,
  loadFailureNeedsRecovery,
  recoveryDelaysFromEnv,
  recoveryPlan,
  recentFailures,
  UNRESPONSIVE_GRACE_MS
} from './recovery';

export type GuardedWindowKind = 'main' | 'widget' | 'board';

export interface RendererGuardDeps {
  win: BrowserWindow;
  kind: GuardedWindowKind;
  /** loads the window's real page */
  load: () => Promise<void>;
  locale: () => Locale;
  /** the app is quitting / the owner destroyed the window on purpose: do nothing */
  closing: () => boolean;
  /** the fallback page is shown (the widget makes itself clickable and sizes itself for it) */
  onFallback?: () => void;
  /** the real page is being loaded again after the fallback ("重新打开") */
  onReopen?: () => void;
  /**
   * (v0.3.0) the page sends 'shell:heartbeat' (widget, board): one that stops beating while it is
   * shown is restarted (recovery.ts heartbeatVerdict)
   */
  heartbeat?: boolean;
  log?: (line: string) => void;
}

/** (v0.3.0) the guard of each page that beats ('shell:heartbeat' finds it by its sender) */
const beating = new WeakMap<WebContents, RendererGuard>();

/** (v0.3.0) 'shell:heartbeat' from `sender` */
export function rendererHeartbeat(sender: WebContents): void {
  beating.get(sender)?.beat();
}

/** (v0.3.0) E2E: shorter heartbeat timing (recovery.ts heartbeatTimingFromEnv), else null */
export const HEARTBEAT_E2E = heartbeatTimingFromEnv(process.env);

export class RendererGuard {
  private failures: number[] = [];
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private hangTimer: ReturnType<typeof setTimeout> | null = null;
  private onFallbackPage = false;
  private disposed = false;
  private readonly delays = recoveryDelaysFromEnv(process.env);
  private readonly log: (line: string) => void;
  /** (v0.3.0) heartbeat: the last beat (null: not armed), the last look, the look's timer */
  private lastBeatAt: number | null = null;
  private lastCheckAt = 0;
  private beatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly checkMs = HEARTBEAT_E2E?.checkMs ?? HEARTBEAT_CHECK_MS;
  private readonly limitMs = HEARTBEAT_E2E?.limitMs ?? HEARTBEAT_LIMIT_MS;

  constructor(private readonly deps: RendererGuardDeps) {
    this.log = deps.log ?? ((line) => console.log(`[shell] ${line}`));
    const { win } = deps;
    const wc = win.webContents;
    wc.on('render-process-gone', (_e, details) => {
      this.clearHang();
      logEvent('error', 'renderer.gone', `${deps.kind} ${details.reason} exit ${details.exitCode}`);
      this.failed(`page gone (${details.reason})`);
    });
    wc.on('did-fail-load', (_e, errorCode, _desc, _url, isMainFrame) => {
      if (!loadFailureNeedsRecovery({ errorCode, isMainFrame, onFallback: this.onFallbackPage })) return;
      logEvent('error', 'renderer.load-failed', `${deps.kind} code ${errorCode}`);
      this.failed(`page failed to load (${errorCode})`);
    });
    win.on('unresponsive', () => {
      if (this.inactive() || this.hangTimer) return;
      logEvent('warn', 'renderer.unresponsive', deps.kind);
      this.hangTimer = setTimeout(() => {
        this.hangTimer = null;
        if (this.inactive()) return;
        logEvent('error', 'renderer.hung', `${deps.kind} unresponsive for ${UNRESPONSIVE_GRACE_MS} ms: restarting its page`);
        // a hung page cannot be reloaded from the outside: crash it, then recover as from a crash
        wc.forcefullyCrashRenderer();
      }, UNRESPONSIVE_GRACE_MS);
    });
    win.on('responsive', () => this.clearHang());
    if (deps.heartbeat) {
      beating.set(wc, this);
      // armed once a page has loaded (not the fallback page, which does not beat); a page that is
      // loading or gone is not judged
      wc.on('did-finish-load', () => {
        this.lastBeatAt = this.onFallbackPage ? null : Date.now();
      });
      wc.on('did-start-loading', () => {
        this.lastBeatAt = null;
      });
      wc.on('render-process-gone', () => {
        this.lastBeatAt = null;
      });
      this.lastCheckAt = Date.now();
      this.beatTimer = setInterval(() => this.checkHeartbeat(), this.checkMs);
    }
    // the fallback page's "重新打开" link
    wc.on('will-navigate', (event, url) => {
      if (!isReopenUrl(url)) return;
      event.preventDefault();
      this.reopen();
    });
    win.on('closed', () => this.dispose());
  }

  /** shown the fallback page (E2E observability) */
  get showingFallback(): boolean {
    return this.onFallbackPage;
  }

  /** "重新打开": forget the failures and load the real page. */
  reopen(): void {
    if (this.inactive()) return;
    logEvent('info', 'renderer.reopen', this.deps.kind);
    this.failures = [];
    this.loadReal();
    this.deps.onReopen?.();
  }

  /** (v0.3.0) 'shell:heartbeat' from this page */
  beat(): void {
    if (this.inactive() || this.onFallbackPage) return;
    this.lastBeatAt = Date.now();
  }

  private checkHeartbeat(): void {
    if (this.inactive()) return;
    const { win } = this.deps;
    const wc = win.webContents;
    const now = Date.now();
    const verdict = heartbeatVerdict({
      now,
      lastBeatAt: this.lastBeatAt,
      lastCheckAt: this.lastCheckAt,
      // shown and running at full speed: a hidden or throttled page's timers may be held back
      watching: win.isVisible() && !win.isMinimized() && !wc.getBackgroundThrottling() && !wc.isLoading() && !wc.isDevToolsOpened(),
      checkMs: this.checkMs,
      limitMs: this.limitMs
    });
    this.lastCheckAt = now;
    if (verdict === 'rearm' && this.lastBeatAt !== null) this.lastBeatAt = now;
    if (verdict !== 'hung') return;
    this.lastBeatAt = null;
    logEvent('error', 'renderer.hung', `${this.deps.kind} no heartbeat for ${Math.round(this.limitMs / 1000)} s: restarting its page`);
    this.log(`${this.deps.kind} window: no heartbeat for ${this.limitMs} ms; restarting its page`);
    // a hung page cannot be reloaded from the outside: crash it, then recover as from a crash
    wc.forcefullyCrashRenderer();
  }

  dispose(): void {
    this.disposed = true;
    this.clearHang();
    if (this.beatTimer) clearInterval(this.beatTimer);
    this.beatTimer = null;
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
  }

  private inactive(): boolean {
    return this.disposed || this.deps.win.isDestroyed() || this.deps.closing();
  }

  private clearHang(): void {
    if (this.hangTimer) clearTimeout(this.hangTimer);
    this.hangTimer = null;
  }

  private failed(what: string): void {
    if (this.inactive()) return;
    if (this.reloadTimer) return; // a reload is already on its way
    if (this.onFallbackPage) {
      // the static page itself went: show it again after the longest pause (never in a tight loop)
      logEvent('error', 'renderer.fallback-gone', this.deps.kind);
      const delay = Math.max(0, ...this.delays);
      this.reloadTimer = setTimeout(() => {
        this.reloadTimer = null;
        if (!this.inactive()) this.showFallback();
      }, delay);
      return;
    }
    const now = Date.now();
    const plan = recoveryPlan(this.failures, now, this.delays);
    this.failures = [...recentFailures(this.failures, now), now];
    if (plan.action === 'fallback') {
      logEvent('error', 'renderer.fallback', `${this.deps.kind} after ${this.failures.length} failures within a minute`);
      this.log(`${this.deps.kind} window: ${what}; showing the fallback page`);
      this.showFallback();
      return;
    }
    logEvent('warn', 'renderer.reload', `${this.deps.kind} attempt ${plan.attempt} in ${plan.delayMs} ms`);
    this.log(`${this.deps.kind} window: ${what}; reloading in ${plan.delayMs} ms (attempt ${plan.attempt})`);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      if (!this.inactive()) this.loadReal();
    }, plan.delayMs);
  }

  private loadReal(): void {
    this.onFallbackPage = false;
    void this.deps.load().catch(() => {
      /* did-fail-load reports it */
    });
  }

  private showFallback(): void {
    this.onFallbackPage = true;
    this.deps.onFallback?.();
    const lang = this.deps.locale() === 'en' ? 'en' : 'zh-CN';
    void loadRendererPage(this.deps.win, 'fallback', { kind: this.deps.kind, lang }).catch((err: unknown) => {
      logEvent('error', 'renderer.fallback-failed', err);
    });
  }
}
