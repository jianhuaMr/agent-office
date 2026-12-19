/**
 * OS notifications from the live feed (pure logic; the Electron `Notification` is injected
 * as `show`, see shell/index.ts).
 *
 * (v0.3.0) Only what certainly needs the person notifies (`notifyVerdict`, the policy table):
 * - `waiting` (settings.notifications.waiting): a certain wait for a permission or a question.
 *   Heuristic waits (`params.certain === 0`, inferred from a silent transcript) never notify:
 *   they may be false alarms, the office shows them with a "?" instead. "Waiting for your input"
 *   and waits of unknown reason do not notify either: the session is idle, nothing is blocked.
 * - `error` with `params.errorKind === 'auth'` (same setting as waiting): the login expired,
 *   only the person can fix it. Every other error is shown in the office, not notified.
 * - `finished` (settings.notifications.finished, default off; turns >= 30s, not while the main
 *   window is focused): an unseen delivery is never a to-do.
 * - do-not-disturb (`meSource.ts`): notifications are held (not shown, not queued); when it
 *   ends, one summary "勿扰期间：等你 N · 完成 M" with the away digest's data, none when both are 0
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
  kind: 'waiting' | 'finished' | 'authError';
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

/* ------------------------------------ policy ------------------------------------ */

/** What a feed item would notify about (before the person's settings and do-not-disturb). */
export type NotifyKind = 'waiting' | 'finished' | 'authError';

export interface PolicyInput {
  /** null: this feed item is never a notification (a guess, input, a plain error, a tool…) */
  kind: NotifyKind | null;
  prefs: Settings['notifications'];
  dnd: boolean;
  demo: boolean;
  mainFocused: boolean;
  /** finished: the turn's length */
  durationSec?: number;
  minFinishedSeconds?: number;
}

/** 'show' now · 'hold' (do-not-disturb: counted in its end summary, never shown itself) · 'skip' */
export type NotifyVerdict = 'show' | 'hold' | 'skip';

/** The policy table: each kind × do-not-disturb × setting (tests/unit/shell/notifications.test.ts). */
export function notifyVerdict(p: PolicyInput): NotifyVerdict {
  if (!p.kind || p.demo) return 'skip';
  if (p.kind === 'finished') {
    if (!p.prefs.finished || p.mainFocused) return 'skip';
    if (p.durationSec !== undefined && p.durationSec < (p.minFinishedSeconds ?? 30)) return 'skip';
  } else if (!p.prefs.waiting) return 'skip';
  return p.dnd ? 'hold' : 'show';
}

/** What a feed item is, for the policy: only certain needs-me (and finished turns) are anything. */
export function notifyKindOf(feed: FeedItem): NotifyKind | null {
  const params = feed.params ?? {};
  if (feed.kind === 'waiting') {
    if (params.certain === 0) return null; // inferred, maybe wrong: UI-only ("?")
    return params.reason === 'permission' || params.reason === 'question' ? 'waiting' : null;
  }
  if (feed.kind === 'error') return params.errorKind === 'auth' ? 'authError' : null;
  if (feed.kind === 'finished') return 'finished';
  return null;
}

/** The do-not-disturb summary's numbers: the away digest's lists for the time it was on. */
export interface DndDigest {
  waiting: number;
  finished: number;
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
  /** (v0.3.0) do-not-disturb is on now (meSource.ts) */
  dnd?: () => boolean;
  /** (v0.3.0) the away digest since `since` (shared `awayDigestIds`, demo people left out) */
  digest?: (since: number) => DndDigest;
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
  /** when do-not-disturb began (null: off) */
  private dndSince: number | null = null;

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

  /** The policy's verdict for a feed item (with the item to show, unless skipped). */
  judge(feed: FeedItem): { verdict: NotifyVerdict; item: NotifyItem | null } {
    const params = feed.params ?? {};
    const kind = notifyKindOf(feed);
    const verdict = notifyVerdict({
      kind,
      prefs: this.deps.settings().notifications,
      dnd: this.deps.dnd?.() ?? false,
      demo: this.deps.isDemo?.(feed.agentId) ?? false,
      mainFocused: kind === 'finished' ? this.deps.isMainFocused() : false,
      ...(typeof params.durationSec === 'number' ? { durationSec: params.durationSec } : {}),
      ...(this.deps.minFinishedSeconds !== undefined ? { minFinishedSeconds: this.deps.minFinishedSeconds } : {})
    });
    if (verdict === 'skip' || !kind) return { verdict: 'skip', item: null };
    return { verdict, item: this.build(feed, kind) };
  }

  /** Builds the notification for a feed item, or null when it should not notify now. */
  describe(feed: FeedItem): NotifyItem | null {
    const j = this.judge(feed);
    return j.verdict === 'show' ? j.item : null;
  }

  private build(feed: FeedItem, kind: NotifyKind): NotifyItem {
    const locale = this.deps.locale();
    const params = feed.params ?? {};
    const name = feed.agentName || feed.agentId.slice(0, 8);
    if (kind === 'waiting') {
      const tool = typeof params.tool === 'string' && params.tool ? params.tool : undefined;
      const body =
        params.reason === 'question'
          ? t(locale, 'notify.waiting.question')
          : tool
            ? t(locale, 'notify.waiting.permission', { tool })
            : t(locale, 'notify.waiting.permissionNoTool');
      return { key: `${feed.agentId}:waiting`, agentId: feed.agentId, agentName: name, kind, title: t(locale, 'notify.waiting.title', { name }), body };
    }
    if (kind === 'authError') {
      return { key: `${feed.agentId}:authError`, agentId: feed.agentId, agentName: name, kind, title: t(locale, 'notify.waiting.title', { name }), body: t(locale, 'notify.authError.body') };
    }
    const seconds = typeof params.durationSec === 'number' ? params.durationSec : undefined;
    const duration = formatDuration(seconds ?? 0, locale);
    const title = typeof params.title === 'string' && params.title ? clip(params.title, 60) : undefined;
    const body =
      seconds === undefined
        ? (title ?? '')
        : title
          ? t(locale, 'notify.finished.bodyTitled', { title, duration })
          : t(locale, 'notify.finished.body', { duration });
    return { key: `${feed.agentId}:finished`, agentId: feed.agentId, agentName: name, kind, title: t(locale, 'notify.finished.title', { name }), body };
  }

  /**
   * (v0.3.0) Do-not-disturb changed (meSource.ts). While it is on nothing is shown; when it ends,
   * one summary with the away digest's numbers for the time it was on — none when both are 0.
   */
  setDnd(active: boolean): void {
    if (this.disposed) return;
    const now = this.now();
    if (active) {
      this.dndSince ??= now;
      return;
    }
    const since = this.dndSince;
    this.dndSince = null;
    if (since === null || !this.deps.digest) return;
    const prefs = this.deps.settings().notifications;
    if (!prefs.waiting && !prefs.finished) return;
    const d = this.deps.digest(since);
    if (d.waiting + d.finished === 0) return;
    const locale = this.deps.locale();
    this.deps.show({ title: t(locale, 'notify.dnd.title'), body: t(locale, 'notify.dnd.body', { waiting: d.waiting, finished: d.finished }) });
  }

  handle(feed: FeedItem): void {
    if (this.disposed) return;
    const item = this.describe(feed); // held (do-not-disturb) and skipped items are not shown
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
    if (this.deps.dnd?.()) return; // queued before do-not-disturb began: held like the rest
    if (d.type === 'single') {
      this.deps.show({ title: d.item.title, body: d.item.body, agentId: d.item.agentId });
      return;
    }
    const locale = this.deps.locale();
    const allWaiting = d.items.every((i) => i.kind !== 'finished');
    const agents = [...new Set(d.items.map((i) => i.agentId))];
    const names = [...new Set(d.items.map((i) => i.agentName))];
    const focus = d.items.find((i) => i.kind !== 'finished') ?? d.items[0];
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
