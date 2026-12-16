/**
 * Localized one-liners derived from agent snapshots and feed items (pure; unit-tested).
 */
import type { AgentActivity, AgentSnapshot, FeedItem, Locale, WaitingReason } from '@shared/types';
import { activityLabel } from '@shared/tools';
import { formatDuration } from './format';
import { translate, type MessageKey } from './index';

/** Last path segment for file-ish summaries ("…/ui/App.tsx" → "App.tsx"). */
export function shortTarget(activity: AgentActivity, summary: string): string {
  if (activity === 'writing' || activity === 'reading') {
    const parts = summary.split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] ?? summary;
  }
  return summary;
}

const PHRASE_KEY: Partial<Record<AgentActivity, MessageKey>> = {
  writing: 'phrase.writing',
  reading: 'phrase.reading',
  searching: 'phrase.searching',
  running: 'phrase.running',
  browsing: 'phrase.browsing',
  delegating: 'phrase.delegating',
  planning: 'phrase.planning',
  asking: 'phrase.asking',
  tooling: 'phrase.tooling'
};

/** "正在编辑 App.tsx" — phrase for an activity + tool summary. */
export function activityPhrase(activity: AgentActivity, summary: string | undefined, locale: Locale): string {
  const key = PHRASE_KEY[activity];
  if (!key) return activity === 'none' ? '' : translate(locale, 'phrase.thinking');
  const target = summary ? shortTarget(activity, summary) : '';
  if (!target) return activityLabel(activity, locale);
  return translate(locale, key, { target });
}

/**
 * A guessed wait, worded as a guess: "可能等你授权" / "Maybe needs your approval" (the English
 * phrase loses its capital after "Maybe").
 */
export function maybePhrase(what: string, locale: Locale): string {
  const w = locale === 'en' ? what.charAt(0).toLowerCase() + what.slice(1) : what;
  return translate(locale, 'wdg.maybe', { what: w });
}

export function waitingPhrase(reason: WaitingReason, tool: string | undefined, locale: Locale): string {
  switch (reason) {
    case 'permission':
      return tool
        ? translate(locale, 'phrase.waitingPermission', { tool })
        : translate(locale, 'phrase.waitingPermissionNoTool');
    case 'question':
      return translate(locale, 'phrase.waitingQuestion');
    case 'input':
      return translate(locale, 'phrase.waitingInput');
    default:
      return translate(locale, 'phrase.waitingUnknown');
  }
}

/**
 * (WP9) What an agent was last seen doing, for "unconfirmed" texts: "运行 npm test" / "思考" —
 * a plain verb, never the progressive "正在 …" (nothing says it still does it).
 */
export function lastSeenPhrase(a: AgentSnapshot, locale: Locale): string {
  const tool = a.currentTool && !a.currentTool.endedAt && a.activity !== 'thinking' ? a.currentTool : undefined;
  if (!tool || tool.activity === 'thinking' || tool.activity === 'none') return translate(locale, 'phrase.lastThinking');
  const verb = translate(locale, `last.${tool.activity}` as MessageKey);
  const target = tool.summary ? shortTarget(tool.activity, tool.summary) : '';
  return target ? `${verb} ${target}` : verb;
}

function clip(s: string | undefined, max = 40): string | undefined {
  const t = s?.replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  const chars = [...t];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : t;
}

/** The one-line "what is this agent doing" text used in lists, tooltips and the widget. */
export function agentPhrase(a: AgentSnapshot, locale: Locale): string {
  // (WP9) no evidence for minutes: never claim it is doing something (TRUST.md §2.3)
  if (a.status === 'working' && a.unconfirmedSince !== undefined) {
    return translate(locale, 'phrase.unconfirmed', { last: lastSeenPhrase(a, locale) });
  }
  // an unseen delivery outranks "idle" / "napping": the agent finished work the user has not
  // looked at (TRUST.md §2.6, the same level the dot, the top bar and the widget show)
  if (a.delivery && (a.status === 'done' || a.status === 'idle' || a.status === 'resting')) {
    const what = a.title ?? a.delivery.items?.[0]?.name ?? clip(a.delivery.summary);
    return what ? translate(locale, 'phrase.delivered', { what }) : translate(locale, 'phrase.deliveredNoTitle');
  }
  switch (a.status) {
    case 'working':
      if (a.currentTool && a.activity !== 'thinking') {
        return activityPhrase(a.currentTool.activity, a.currentTool.summary, locale);
      }
      return a.activity === 'thinking' || a.activity === 'none'
        ? translate(locale, 'phrase.thinking')
        : activityPhrase(a.activity, undefined, locale);
    case 'waiting': {
      const w = a.waiting;
      const tool = w?.approval?.toolName ?? a.currentTool?.name;
      const what = waitingPhrase(w?.reason ?? 'unknown', tool, locale);
      // (WP9) a guess says it is a guess (TRUST.md §2.4)
      return w && !w.certain ? maybePhrase(what, locale) : what;
    }
    // a finished turn with no unseen delivery (seen, interrupted, empty, still being checked, an
    // intern's report) is calm: "空闲" like the pill, the name tag, the widget and the tray —
    // never "刚完成" (TRUST.md §2.6)
    case 'done':
    case 'idle':
      return translate(locale, 'phrase.idle');
    case 'resting':
      return translate(locale, 'phrase.resting');
    case 'error':
      return translate(locale, 'phrase.error');
    case 'offline':
      return translate(locale, 'phrase.offline');
  }
}

function param(item: FeedItem, key: string): string | undefined {
  const v = item.params?.[key];
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return s.length > 0 ? s : undefined;
}

function numParam(item: FeedItem, key: string): number | undefined {
  const v = item.params?.[key];
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Localize a feed item from `kind` + `params` (see the param table above `FeedItem` in
 * shared/types.ts). Falls back to the English `text` for unknown kinds.
 */
export function localizeFeed(item: FeedItem, locale: Locale): string {
  const name = item.agentName;
  const t = (key: MessageKey, extra: Record<string, string | number> = {}): string =>
    translate(locale, key, { name, ...extra });
  switch (item.kind) {
    case 'arrived': {
      const project = param(item, 'project');
      return project ? t('feed.arrived', { project }) : t('feed.arrivedNoProject');
    }
    case 'left':
      return t('feed.left');
    case 'finished': {
      const sec = numParam(item, 'durationSec');
      const title = param(item, 'title');
      if (sec === undefined) return t('feed.finishedNoDuration');
      const duration = formatDuration(sec * 1000, locale);
      return title ? t('feed.finishedTitle', { title, duration }) : t('feed.finished', { duration });
    }
    case 'waiting': {
      const reason = param(item, 'reason');
      const tool = param(item, 'tool');
      // (WP9) a guessed wait says it is a guess (TRUST.md §2.4)
      if (numParam(item, 'certain') === 0) return tool ? t('feed.maybeWaitingPermission', { tool }) : t('feed.maybeWaiting');
      switch (reason) {
        case 'permission':
          return tool ? t('feed.waitingPermission', { tool }) : t('feed.waitingPermissionNoTool');
        case 'question':
          return t('feed.waitingQuestion');
        case 'input':
          return t('feed.waitingInput');
        default:
          return t('feed.waitingUnknown');
      }
    }
    case 'error': {
      const message = param(item, 'message');
      return message ? t('feed.error', { message }) : t('feed.errorNoMessage');
    }
    case 'subagent': {
      const child = param(item, 'child') ?? '?';
      const description = param(item, 'description');
      return description ? t('feed.subagent', { child, description }) : t('feed.subagentNoDescription', { child });
    }
    case 'tool': {
      const tool = param(item, 'tool') ?? '?';
      const summary = param(item, 'summary');
      const activity = (param(item, 'activity') ?? 'tooling') as AgentActivity;
      if (activity === 'writing' && summary) return t('feed.toolWriting', { target: shortTarget('writing', summary) });
      return summary ? t('feed.tool', { tool, target: summary }) : t('feed.toolNoTarget', { tool });
    }
    case 'prompt': {
      const text = param(item, 'text');
      return text ? t('feed.prompt', { text }) : t('feed.promptNoText');
    }
    default:
      return item.text;
  }
}
