/**
 * OS notifications from the live feed (pure logic; the Electron `Notification` is injected
 * as `show`, see shell/index.ts).
 *
 * - `waiting` (settings.notifications.waiting) and `finished` (settings.notifications.finished,
 *   turns >= 30s, not while the main window is focused) → one notification each
 * - heuristic waits (`params.certain === 0`, inferred from a silent transcript) never notify:
 *   they may be false alarms, the office shows them with a "?" instead
 * - per agent+kind at most one every 30s; globally at most one every 3s — notifications
 *   arriving inside the global window are coalesced ("3 agents need you")
 * - demo people (`isDemo`) never notify: an OS notification cannot say "this is not real"
 */
import type { FeedItem, Locale, Settings } from '@shared/types';
import { formatDuration, joinNames, t } from './i18n';

export interface NotifyItem {
  key: string;
  agentId: string;
  agentName: string;
  kind: 'waiting' | 'finished';
  title: string;
  body: string;
}

export type Delivery = { type: 'single'; item: NotifyItem } | { type: 'coalesced'; items: NotifyItem[] };

export class NotificationLimiter {
  private readonly lastByKey = new Map<string, number>();
  private lastShownAt = Number.NEGATIVE_INFINITY;
  private pending: NotifyItem[] = [];

  constructor(
    private readonly perKeyMs = 30_000,
    private readonly globalMs = 3_000
  ) {}

  /** 'show': deliver now · 'queued': deliver at `flushAt()` via `flush()` · 'dropped' */
  offer(item: NotifyItem, now: number): 'show' | 'queued' | 'dropped' {
    const last = this.lastByKey.get(item.key);
    if (last !== undefined && now - last < this.perKeyMs) return 'dropped';
    const idx = this.pending.findIndex((p) => p.key === item.key);
    if (idx >= 0) {
      this.pending[idx] = item; // newest wins
      return 'queued';
    }
    if (this.pending.length === 0 && now - this.lastShownAt >= this.globalMs) {
      this.mark([item], now);
      return 'show';
    }
    this.pending.push(item);
    return 'queued';
  }

  /** When the queued items may be delivered (epoch ms), or null when nothing is queued. */
  flushAt(): number | null {
    return this.pending.length ? this.lastShownAt + this.globalMs : null;
  }

  flush(now: number): Delivery | null {
    if (this.pending.length === 0 || now - this.lastShownAt < this.globalMs) return null;
    const items = this.pending.splice(0);
    this.mark(items, now);
    const first = items[0];
    if (items.length === 1 && first) return { type: 'single', item: first };
    return { type: 'coalesced', items };
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  private mark(items: NotifyItem[], now: number): void {
    this.lastShownAt = now;
    for (const i of items) this.lastByKey.set(i.key, now);
    if (this.lastByKey.size > 500) {
      for (const [k, at] of this.lastByKey) if (now - at >= this.perKeyMs) this.lastByKey.delete(k);
    }
  }
}

export interface ShownNotification {
  title: string;
  body: string;
  agentId?: string;
}

export interface NotifierDeps {
  settings: () => Pick<Settings, 'notifications'>;
  locale: () => Locale;
  isMainFocused: () => boolean;
  show: (n: ShownNotification) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => () => void;
  /** `finished` turns shorter than this are not notified (default 30s) */
  minFinishedSeconds?: number;
  /** true for a demo agent (origin 'demo'): never notified */
  isDemo?: (agentId: string) => boolean;
  perAgentMs?: number;
  globalMs?: number;
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

export class FeedNotifier {
  private readonly limiter: NotificationLimiter;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => () => void;
  private cancelTimer: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly deps: NotifierDeps) {
    this.limiter = new NotificationLimiter(deps.perAgentMs ?? 30_000, deps.globalMs ?? 3_000);
    this.now = deps.now ?? Date.now;
    this.setTimer =
      deps.setTimer ??
      ((fn, ms) => {
        const h = setTimeout(fn, ms);
        h.unref?.();
        return () => clearTimeout(h);
      });
  }

  /** Builds the notification for a feed item, or null when it should not notify. */
  describe(feed: FeedItem): NotifyItem | null {
    const prefs = this.deps.settings().notifications;
    const locale = this.deps.locale();
    const params = feed.params ?? {};
    const name = feed.agentName || feed.agentId.slice(0, 8);
    if (this.deps.isDemo?.(feed.agentId)) return null;
    if (feed.kind === 'waiting') {
      if (!prefs.waiting) return null;
      if (params.certain === 0) return null; // inferred, maybe wrong: UI-only ("?")
      const reason = String(params.reason ?? 'unknown');
      const tool = typeof params.tool === 'string' && params.tool ? params.tool : undefined;
      const message = typeof params.message === 'string' && params.message ? params.message : undefined;
      let body: string;
      if (reason === 'permission') body = tool ? t(locale, 'notify.waiting.permission', { tool }) : t(locale, 'notify.waiting.permissionNoTool');
      else if (reason === 'question') body = t(locale, 'notify.waiting.question');
      else if (reason === 'input') body = t(locale, 'notify.waiting.input');
      else body = message ? clip(message, 120) : t(locale, 'notify.waiting.unknown');
      return { key: `${feed.agentId}:waiting`, agentId: feed.agentId, agentName: name, kind: 'waiting', title: t(locale, 'notify.waiting.title', { name }), body };
    }
    if (feed.kind === 'finished') {
      if (!prefs.finished || this.deps.isMainFocused()) return null;
      const seconds = typeof params.durationSec === 'number' ? params.durationSec : undefined;
      if (seconds !== undefined && seconds < (this.deps.minFinishedSeconds ?? 30)) return null;
      const duration = formatDuration(seconds ?? 0, locale);
      const title = typeof params.title === 'string' && params.title ? clip(params.title, 60) : undefined;
      const body =
        seconds === undefined
          ? (title ?? '')
          : title
            ? t(locale, 'notify.finished.bodyTitled', { title, duration })
            : t(locale, 'notify.finished.body', { duration });
      return { key: `${feed.agentId}:finished`, agentId: feed.agentId, agentName: name, kind: 'finished', title: t(locale, 'notify.finished.title', { name }), body };
    }
    return null;
  }

  handle(feed: FeedItem): void {
    if (this.disposed) return;
    const item = this.describe(feed);
    if (!item) return;
    const verdict = this.limiter.offer(item, this.now());
    if (verdict === 'show') this.deliver({ type: 'single', item });
    else if (verdict === 'queued') this.schedule();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private schedule(): void {
    if (this.cancelTimer) return;
    const at = this.limiter.flushAt();
    if (at === null) return;
    this.cancelTimer = this.setTimer(() => {
      this.cancelTimer = null;
      if (this.disposed) return;
      const delivery = this.limiter.flush(this.now());
      if (delivery) this.deliver(delivery);
      if (this.limiter.pendingCount > 0) this.schedule();
    }, Math.max(0, at - this.now()));
  }

  private deliver(d: Delivery): void {
    if (d.type === 'single') {
      this.deps.show({ title: d.item.title, body: d.item.body, agentId: d.item.agentId });
      return;
    }
    const locale = this.deps.locale();
    const allWaiting = d.items.every((i) => i.kind === 'waiting');
    const agents = [...new Set(d.items.map((i) => i.agentId))];
    const names = [...new Set(d.items.map((i) => i.agentName))];
    const focus = d.items.find((i) => i.kind === 'waiting') ?? d.items[0];
    this.deps.show({
      title: t(locale, allWaiting ? 'notify.coalesced.titleWaiting' : 'notify.coalesced.title', { n: agents.length }),
      body: t(locale, 'notify.coalesced.body', { names: joinNames(names, locale) }),
      ...(focus ? { agentId: focus.agentId } : {})
    });
  }
}

/**
 * (v0.3.0) Log line for a notification the OS did not show (Notification 'failed', macOS and
 * Windows). Without it a notification that never appears (e.g. an unsigned or ad-hoc signed
 * macOS build) left no trace. One line, bounded; nothing is shown to the user.
 */
export function notificationFailureLine(error: unknown): string {
  const text = (typeof error === 'string' ? error : error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();
  return `notification not shown: ${text.length > 300 ? `${text.slice(0, 300)}…` : text || 'unknown error'}`;
}
