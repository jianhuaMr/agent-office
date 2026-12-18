/**
 * Pure logic of the widget UI (docs/WIDGET.md §1–§7): which employees get a card, the "+N"
 * card, the pill text, one-line status / short durations, hover and digest contents, poses.
 * No React / DOM, unit-tested (tests/unit/renderer/ui/widgetModel.test.ts).
 */
import { buildRoster, countAttention, needsMe, type AttentionCounts, type AttentionLevel, type RosterEntry } from '@shared/attention';
import { deliveryKind, type AgentSnapshot, type Delivery, type Locale, type WidgetAnchor, type WidgetForm } from '@shared/types';
import { KIND_PRIORITY, type DeliveryKind } from '@shared/delivery';
import type { FigurePose } from '../../engine/api';
import { activityPhrase, agentPhrase, lastSeenPhrase, maybePhrase, waitingPhrase } from '../../i18n/agentText';
import { formatDuration } from '../../i18n/format';
import { translate, translateCount } from '../../i18n';
import { statusLabel } from '@shared/tools';

export const FORM_ORDER: readonly WidgetForm[] = ['office', 'roster', 'pill'];

/** Double-click on empty space: office → roster → pill → office. */
export function nextForm(form: WidgetForm): WidgetForm {
  return FORM_ORDER[(FORM_ORDER.indexOf(form) + 1) % FORM_ORDER.length] ?? 'office';
}

export function isFocusOn(focusUntil: number | undefined, now: number): boolean {
  return typeof focusUntil === 'number' && focusUntil > now;
}

/* ------------------------------------------------------------------ geometry */

/** Roster card (CSS px at the default size) and pill metrics, docs/WIDGET.md §2. */
export const CARD = { width: 72, height: 92, gap: 4 } as const;
export const PILL = { height: 36, minWidth: 180, hotWidth: 300 } as const;
/** Overlay card widths (CSS px). */
export const OVERLAY_WIDTH = { hover: 248, quick: 272, away: 288, pillList: 300 } as const;

/** Roster / pill zoom per widget size setting (1..3). The office form uses the engine scale. */
export function domZoom(scale: number): number {
  return scale <= 1 ? 0.85 : scale >= 3 ? 1.25 : 1;
}

export function anchorIsBottom(a: WidgetAnchor): boolean {
  return a.startsWith('bottom');
}
export function anchorIsRight(a: WidgetAnchor): boolean {
  return a.endsWith('right');
}

/**
 * Horizontal offset (from the anchored side) of an overlay card of width `cardW` that should
 * sit over a target centred at `targetCenter` (measured from the left of a body `bodyW` wide).
 * Clamped so the card starts at the anchored edge at the latest and does not pass the far
 * edge of the body unless it is wider than the body (then it starts at the anchored edge).
 */
export function overlayOffset(targetCenter: number, cardW: number, bodyW: number, anchor: WidgetAnchor): number {
  const room = Math.max(0, bodyW - cardW);
  const left = Math.min(room, Math.max(0, Math.round(targetCenter - cardW / 2)));
  return anchorIsRight(anchor) ? room - left : left;
}

/* ------------------------------------------------------------------ roster */

export interface MoreCard {
  /** hidden entries */
  count: number;
  /** of which need the user (the card turns amber) */
  needsMe: number;
  /** (WP9) of those, how many only may be waiting (worded apart, TRUST.md §2.4) */
  maybe: number;
  counts: AttentionCounts;
}

export interface RosterLayout {
  shown: RosterEntry[];
  more: MoreCard | null;
}

/**
 * Cards for the roster: entries in attention order (needs-me first, never folded away while
 * there is room), at most `max` cards; when there are more, the last slot becomes a "+N" card
 * (so 20 people with max 8 → 8 cards + "+12").
 */
export function rosterLayout(entries: readonly RosterEntry[], max: number): RosterLayout {
  const cap = Math.max(1, Math.floor(max));
  if (entries.length <= cap) return { shown: [...entries], more: null };
  const shown = entries.slice(0, cap);
  const rest = entries.slice(cap);
  const counts = countAttention(rest);
  return { shown, more: { count: rest.length, needsMe: counts.needsMe, maybe: counts.maybeWaiting, counts } };
}

/**
 * (WP9) The line under "+N": certain waits, errors and guessed waits are worded apart
 * ("含 1 人等你 · 1 人出错 · 1 人可能在等你") — an errored agent is not "waiting for you", and a
 * guess is not a certain wait (TRUST.md §2.4). Without anyone needing the user: what most do.
 */
export function moreLine(more: MoreCard, locale: Locale): string {
  const c = more.counts;
  if (more.needsMe > 0) {
    const parts: string[] = [];
    if (c.waiting > 0) parts.push(translate(locale, c.waiting === more.count ? 'wdg.more.allNeed' : 'wdg.more.needs', { n: c.waiting }));
    if (c.error > 0) parts.push(translateCount(locale, 'wdg.more.error', c.error));
    if (c.maybeWaiting > 0) parts.push(translate(locale, 'wdg.more.maybe', { n: c.maybeWaiting }));
    return parts.join(' · ');
  }
  if (c.working === more.count) return translate(locale, 'wdg.more.working', { n: more.count });
  if (c.calm === more.count) return translate(locale, 'wdg.more.calm', { n: more.count });
  // nobody needs the user: say what else is hidden in there — deliveries and silent people (WIDGET.md §1)
  const parts: string[] = [];
  if (c.working > 0) parts.push(translate(locale, 'wdg.more.working', { n: c.working }));
  if (c.delivered > 0) parts.push(translate(locale, 'wdg.more.delivered', { n: c.delivered }));
  if (c.unconfirmed > 0) parts.push(translate(locale, 'wdg.more.unconfirmed', { n: c.unconfirmed }));
  return parts.length > 0 ? parts.join(' · ') : translate(locale, 'wdg.more.mixed', { n: more.count });
}

/**
 * The colour of the pill and of a hot "+N": the most urgent level among them (TRUST.md §2.6) —
 * a certain wait is amber; else an error is red; only guessed waits are pale amber. Null = calm.
 */
export type HotLevel = 'waiting' | 'error' | 'maybeWaiting';

export function hotLevel(c: Pick<AttentionCounts, 'waiting' | 'error' | 'maybeWaiting'>): HotLevel | null {
  if (c.waiting > 0) return 'waiting';
  if (c.error > 0) return 'error';
  if (c.maybeWaiting > 0) return 'maybeWaiting';
  return null;
}

/**
 * (WP10) The kind that leads the pill's delivery count: by kind priority (sheet, doc, slides,
 * image, code, note) over every unseen delivery, like the desk's primary kind.
 */
export function deliveredKindOf(entries: readonly RosterEntry[]): DeliveryKind | undefined {
  let best: DeliveryKind | undefined;
  for (const e of entries) {
    if (e.level !== 'delivered' || !e.agent.delivery) continue;
    const k = deliveryKind(e.agent.delivery);
    if (best === undefined || kindRank(k) < kindRank(best)) best = k;
  }
  return best;
}

function kindRank(k: DeliveryKind): number {
  return k === 'note' ? KIND_PRIORITY.length : KIND_PRIORITY.indexOf(k);
}

/** Pill: up to 3 raised-hand heads of the people who need the user. */
export function pillHeads(entries: readonly RosterEntry[], max = 3): RosterEntry[] {
  return entries.filter((e) => needsMe(e.level)).slice(0, max);
}

export function needsMeEntries(entries: readonly RosterEntry[]): RosterEntry[] {
  return entries.filter((e) => needsMe(e.level));
}

/* ------------------------------------------------------------------ poses */

export function poseFor(entry: Pick<RosterEntry, 'level' | 'agent' | 'urgentChild'>): { pose: FigurePose; uncertain: boolean; deskItem?: DeliveryKind } {
  const a = entry.agent;
  switch (entry.level) {
    case 'waiting':
      return { pose: 'raiseHand', uncertain: false };
    case 'maybeWaiting':
      return { pose: 'raiseHand', uncertain: true };
    case 'error':
      return { pose: 'error', uncertain: false };
    case 'delivered':
      // (WP10, OFFICE.md §2.6) drawn by what they do now; the work lies on the little desk
      return {
        pose: a.status === 'resting' ? 'sleep' : 'idle',
        uncertain: false,
        deskItem: a.delivery ? deliveryKind(a.delivery) : 'note'
      };
    case 'unconfirmed':
      // (WP9) sits still with a grey "?" (see FigureOptions.uncertain)
      return { pose: 'idle', uncertain: true };
    case 'working':
      return { pose: a.activity === 'thinking' || a.activity === 'none' ? 'think' : 'work', uncertain: false };
    default:
      return { pose: a.status === 'resting' ? 'sleep' : 'idle', uncertain: false };
  }
}

/** Levels that keep moving in focus mode / reduced motion (only "needs me", §3). */
export function animatesInFocus(level: AttentionLevel): boolean {
  return needsMe(level);
}

/* ------------------------------------------------------------------ text */

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** "42秒" / "3分" / "1时5分" — compact durations for 72 px cards. */
export function shortDuration(ms: number, locale: Locale): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return translate(locale, 'wdg.dur.s', { n: s });
  const m = Math.floor(s / 60);
  if (m < 60) return translate(locale, 'wdg.dur.m', { n: m });
  const h = Math.floor(m / 60);
  return translate(locale, 'wdg.dur.h', { h, m: m % 60 });
}

/** "32 分钟" / "1 小时 5 分钟" — minute precision (away digest, long waits). */
export function minutesLabel(ms: number, locale: Locale): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return translate(locale, 'wdg.mins', { n: m });
  return translate(locale, 'wdg.hrs', { h: Math.floor(m / 60), m: m % 60 });
}

/** Who the entry is about: the urgent subagent when it escalated the parent. */
export function refAgent(e: Pick<RosterEntry, 'agent' | 'urgentChild'>): AgentSnapshot {
  return e.urgentChild ?? e.agent;
}

function waitingWhat(a: AgentSnapshot, locale: Locale): string {
  const tool = a.waiting?.approval?.toolName ?? a.currentTool?.name;
  return waitingPhrase(a.waiting?.reason ?? 'unknown', tool, locale);
}

/** What the activity is + how long, for working agents without readable text — never "…". */
export function activityWithElapsed(a: AgentSnapshot, now: number, locale: Locale): string {
  const tool = a.currentTool && !a.currentTool.endedAt ? a.currentTool : undefined;
  const phrase =
    tool && a.activity !== 'thinking'
      ? activityPhrase(tool.activity, tool.summary, locale)
      : translate(locale, 'wdg.thinking');
  const since = tool && a.activity !== 'thinking' ? tool.startedAt : (a.liveText?.at ?? a.turnStartedAt ?? a.statusSince);
  return translate(locale, 'wdg.withElapsed', { what: phrase, time: formatDuration(Math.max(0, now - since), locale) });
}

/**
 * (WP9) docs/TRUST.md §2.3: "暂时无法确认 · 已 6 分钟没有新动静（最后在：运行 npm test）", plus
 * "进程仍在运行" for office agents whose process the office knows still runs. Never "正在 X".
 */
export function unconfirmedText(a: AgentSnapshot, now: number, locale: Locale): string {
  const last = lastSeenPhrase(a, locale);
  const line = translate(locale, 'wdg.unconfirmed', { time: minutesLabel(Math.max(60_000, now - a.lastActivityAt), locale), last });
  return a.processRunning ? `${line} · ${translate(locale, 'wdg.processRunning')}` : line;
}

/** One-line status of a card / list row (docs/WIDGET.md §1.2, §2.2). */
export function statusLine(e: Pick<RosterEntry, 'level' | 'agent' | 'urgentChild'>, now: number, locale: Locale): string {
  const a = e.agent;
  const ref = refAgent(e);
  const prefix = e.urgentChild ? `${e.urgentChild.displayName}${translate(locale, 'wdg.colon')}` : '';
  switch (e.level) {
    case 'waiting':
      return prefix + waitingWhat(ref, locale);
    case 'maybeWaiting':
      return prefix + maybePhrase(waitingWhat(ref, locale), locale);
    case 'error':
      return prefix + (ref.lastError ? clip(ref.lastError, 80) : translate(locale, 'phrase.error'));
    case 'delivered': {
      const title = a.delivery?.summary ?? a.title;
      return title ? translate(locale, 'wdg.doneTitle', { title: clip(title, 80) }) : translate(locale, 'phrase.deliveredNoTitle');
    }
    case 'working':
      return a.liveText?.text ? clip(a.liveText.text, 240) : activityWithElapsed(a, now, locale);
    case 'unconfirmed':
      return unconfirmedText(a, now, locale);
    default:
      return agentPhrase(a, locale);
  }
}

/**
 * (WP9) The level word of a widget tag or an empty roster time row: the legend word, and for a
 * calm person the same word as the name tag, list, detail and tray — 休息中 when resting, else 空闲.
 */
export function levelWord(e: Pick<RosterEntry, 'level' | 'agent'>, locale: Locale): string {
  if (e.level === 'calm' && e.agent.status === 'resting') return statusLabel('resting', locale);
  return translate(locale, `wdg.level.${e.level}`);
}

/**
 * The short line of a 72 px roster card: what matters at a glance (the hover card has the
 * details) — "等你授权" rather than "等你授权 Bash", "遇到了错误" rather than the API message.
 */
export function cardLine(e: Pick<RosterEntry, 'level' | 'agent' | 'urgentChild'>, now: number, locale: Locale): string {
  const ref = refAgent(e);
  switch (e.level) {
    case 'waiting':
      return translate(locale, `wdg.card.${ref.waiting?.reason ?? 'unknown'}` as 'wdg.card.unknown');
    case 'maybeWaiting':
      return translate(locale, 'wdg.card.maybe');
    case 'error':
      return translate(locale, 'wdg.card.error');
    case 'unconfirmed':
      return translate(locale, 'wdg.card.unconfirmed');
    default:
      return statusLine(e, now, locale);
  }
}

/** Card time row: how long it waits / works, or when it delivered. */
export function timeLabel(e: Pick<RosterEntry, 'level' | 'agent' | 'since'>, now: number, locale: Locale): string {
  const a = e.agent;
  switch (e.level) {
    case 'waiting':
    case 'maybeWaiting':
    case 'error':
      return translate(locale, 'wdg.waited', { time: shortDuration(now - e.since, locale) });
    case 'delivered':
      return translate(locale, 'wdg.ago', { time: shortDuration(now - (a.delivery?.at ?? e.since), locale) });
    case 'working':
      return shortDuration(now - (a.turnStartedAt ?? a.statusSince), locale);
    case 'unconfirmed':
      return translate(locale, 'wdg.silent', { time: shortDuration(now - a.lastActivityAt, locale) });
    default:
      return '';
  }
}

/** "完成：重构 parser · 用时 4 分 12 秒 · 改了 3 个文件（parser.ts…）· 跑了 5 次命令" pieces. */
export function deliveryFacts(d: Delivery, locale: Locale): string[] {
  const facts = [translate(locale, 'wdg.took', { time: formatDuration(d.durationSec * 1000, locale) })];
  const files = d.files ?? [];
  if (files.length > 0) {
    const first = files[0] ?? '';
    facts.push(
      files.length > 1
        ? translate(locale, 'wdg.filesMore', { n: files.length, first })
        : translate(locale, 'wdg.filesOne', { first })
    );
  } else if (d.edits > 0) facts.push(translate(locale, 'wdg.edits', { n: d.edits }));
  if (d.commands > 0) facts.push(translate(locale, 'wdg.commands', { n: d.commands }));
  return facts;
}

/** What a waiting agent waits for, in detail ("想运行：npm publish"). */
export function waitingDetail(a: AgentSnapshot, locale: Locale): string | null {
  const want = (tool: string, what: string): string =>
    tool === 'Bash' ? translate(locale, 'wdg.wantsRun', { what: clip(what, 120) }) : translate(locale, 'wdg.wantsTo', { tool, what: clip(what, 120) });
  const ap = a.waiting?.approval;
  if (ap) return want(ap.toolName, ap.summary);
  const tool = a.currentTool;
  if (tool?.summary && a.waiting?.reason === 'permission') return want(tool.name, tool.summary);
  if (a.waiting?.message) return clip(a.waiting.message, 160);
  return null;
}

/* ------------------------------------------------------------------ pill */

export interface PillText {
  hot: boolean;
  /** main text, e.g. "2 人等你 · 1 人出错" or "5 人工作中 · 2 份交付" */
  text: string;
}

export function pillText(c: AttentionCounts, locale: Locale): PillText {
  if (c.needsMe > 0) {
    // (WP9) certain and guessed waits are counted and worded apart (TRUST.md §2.4)
    const parts: string[] = [];
    if (c.waiting > 0) parts.push(translate(locale, 'wdg.pill.waiting', { n: c.waiting }));
    if (c.maybeWaiting > 0) parts.push(translate(locale, 'wdg.pill.maybe', { n: c.maybeWaiting }));
    if (c.error > 0) parts.push(translateCount(locale, 'wdg.pill.error', c.error));
    return { hot: true, text: parts.join(' · ') };
  }
  if (c.total === 0) return { hot: false, text: translate(locale, 'widget.empty') };
  const parts: string[] = [];
  if (c.working > 0) parts.push(translate(locale, 'wdg.pill.working', { n: c.working }));
  if (c.delivered > 0) parts.push(translate(locale, 'wdg.pill.delivered', { n: c.delivered }));
  if (c.unconfirmed > 0) parts.push(translate(locale, 'wdg.pill.unconfirmed', { n: c.unconfirmed }));
  if (parts.length === 0) parts.push(translate(locale, 'wdg.pill.calm', { n: c.calm }));
  return { hot: false, text: parts.join(' · ') };
}

/* ------------------------------------------------------------------ away digest */

export interface AwayDigest {
  awayMs: number;
  delivered: RosterEntry[];
  /** certain waits, longest waiting first */
  waiting: RosterEntry[];
  /** (WP9) guessed waits (maybeWaiting), listed apart from the certain ones */
  maybe: RosterEntry[];
  errors: RosterEntry[];
  working: RosterEntry[];
  /** longest wait among `waiting` (ms; certain waits only) */
  longestWaitMs: number;
}

/**
 * "While you were away" (§7): deliveries made since `since`, everyone who needs the user now,
 * and who is still working. Null when there is nothing to report.
 */
export function awayDigest(agents: readonly AgentSnapshot[], since: number, awayMs: number, now: number): AwayDigest | null {
  const entries = buildRoster(agents);
  const delivered = entries.filter((e) => e.level === 'delivered' && (e.agent.delivery?.at ?? 0) >= since);
  const waiting = entries.filter((e) => e.level === 'waiting');
  const maybe = entries.filter((e) => e.level === 'maybeWaiting');
  const errors = entries.filter((e) => e.level === 'error');
  const working = entries.filter((e) => e.level === 'working');
  if (delivered.length + waiting.length + maybe.length + errors.length + working.length === 0) return null;
  const longestWaitMs = waiting.reduce((m, e) => Math.max(m, now - e.since), 0);
  return { awayMs, delivered, waiting, maybe, errors, working, longestWaitMs };
}

/* ------------------------------------------------------------------ pinned card dismissal */

export const PILL_COLLAPSE_MS = 2000;
export const AWAY_LEAVE_MS = 800;
/** (v0.3.0) quick card, widget window without keyboard focus: see pinnedLeaveDelay */
export const QUICK_LEAVE_MS = 2500;

/**
 * How long after the pointer leaves the widget a pinned card folds (null = it stays).
 * The pill list folds after 2 s, the away card after 0.8 s. The quick card closes on a click
 * elsewhere, which the widget only learns from its window losing focus (blur). When its window
 * never had focus (shown inactive; on macOS a click need not make it key) no blur ever comes,
 * so it then folds after the pointer has been gone for a moment, like the pill list.
 */
export function pinnedLeaveDelay(kind: 'quick' | 'away' | 'pillList', windowFocused: boolean): number | null {
  if (kind === 'pillList') return PILL_COLLAPSE_MS;
  if (kind === 'away') return AWAY_LEAVE_MS;
  return windowFocused ? null : QUICK_LEAVE_MS;
}
