/**
 * (WP8) Engine-side copy (zh-CN default, en) and pure text helpers for the widget's bubbles and
 * caption strip and the office's speech bubbles. Pure: no DOM, unit-tested.
 *
 * The engine draws its own words (it cannot reach the React i18n layer), so its strings live
 * here, in both locales, next to the rules that shorten them.
 */
import type { AttentionLevel } from '../../../shared/attention';
import type { AgentActivity, AgentSnapshot, Locale, WaitingReason } from '../../../shared/types';

interface Strings {
  /** short verbs for "what is this agent doing" (bubble / caption), keyed by activity */
  verb: Record<AgentActivity, string>;
  thinking: string;
  /** (WP9) plain verbs for "last seen …" in unconfirmed texts (the widget's `last.*` words) */
  lastVerb: Record<AgentActivity, string>;
  /** "{s} 秒" etc. */
  sec: (s: number) => string;
  min: (m: number) => string;
  hour: (h: number, m: number) => string;
  /** caption separator after a name: "小橙：…" */
  colon: string;
  waitReason: Record<WaitingReason, string>;
  maybeWaiting: string;
  /** (WP9) unconfirmed: head, "no new activity for {d}", "(last: {x})", "process still running" */
  unconfirmed: string;
  silentFor: (d: string) => string;
  lastAt: (x: string) => string;
  error: string;
  delivered: string;
  /** (v0.2.0) name tag word for an unseen delivery: the legend's word (wdg.level.delivered) */
  toReview: string;
  /** (WP9) name tag word for a calm agent that is not resting: the legend's word (wdg.level.calm) */
  idle: string;
  calm: string;
  empty: string;
  /** "+N" chip suffix when folded agents need the user */
  foldedNeed: (n: number) => string;
  /** (WP9) "+N" chip: folded agents that only may be waiting */
  foldedMaybe: (n: number) => string;
  /** (WP9) "+N" chip: folded agents in error (not "waiting for you") */
  foldedError: (n: number) => string;
  /** (v0.3.0) the name tag's word for a subagent (docs/OFFICE.md §8.1) */
  helper: string;
  /** (v0.3.0) the name tag of a person without a session */
  unbound: string;
}

const STRINGS: Record<Locale, Strings> = {
  'zh-CN': {
    verb: {
      thinking: '思考中',
      writing: '编辑',
      reading: '阅读',
      searching: '搜索',
      running: '运行',
      browsing: '查阅',
      delegating: '找帮手',
      planning: '规划',
      asking: '提问',
      tooling: '使用',
      none: '思考中'
    },
    thinking: '思考中',
    lastVerb: {
      thinking: '思考',
      writing: '编辑',
      reading: '阅读',
      searching: '搜索',
      running: '运行',
      browsing: '查阅',
      delegating: '找帮手',
      planning: '规划',
      asking: '提问',
      tooling: '使用',
      none: '思考'
    },
    sec: (s) => `${s} 秒`,
    min: (m) => `${m} 分钟`,
    hour: (h, m) => (m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`),
    colon: '：',
    waitReason: { permission: '等你授权', question: '有问题问你', input: '等你回复', unknown: '在等你' },
    maybeWaiting: '可能在等你',
    unconfirmed: '暂时无法确认',
    silentFor: (d) => `已 ${d}没有新动静`,
    lastAt: (x) => `（最后在：${x}）`,
    error: '出错了',
    delivered: '交付了',
    toReview: '已交付',
    idle: '空闲',
    calm: '大家都在休息',
    empty: '办公室空着',
    foldedNeed: (n) => `${n} 人等你`,
    foldedMaybe: (n) => `${n} 人可能在等你`,
    foldedError: (n) => `${n} 人出错`,
    helper: '帮手',
    unbound: '没有接上任务'
  },
  en: {
    verb: {
      thinking: 'Thinking',
      writing: 'Editing',
      reading: 'Reading',
      searching: 'Searching',
      running: 'Running',
      browsing: 'Browsing',
      delegating: 'Delegating',
      planning: 'Planning',
      asking: 'Asking',
      tooling: 'Using',
      none: 'Thinking'
    },
    thinking: 'Thinking',
    lastVerb: {
      thinking: 'thinking',
      writing: 'editing',
      reading: 'reading',
      searching: 'searching',
      running: 'running',
      browsing: 'browsing',
      delegating: 'delegating',
      planning: 'planning',
      asking: 'asking',
      tooling: 'using',
      none: 'thinking'
    },
    sec: (s) => `${s}s`,
    min: (m) => `${m}m`,
    hour: (h, m) => (m > 0 ? `${h}h ${m}m` : `${h}h`),
    colon: ': ',
    waitReason: { permission: 'needs approval', question: 'has a question', input: 'awaits your reply', unknown: 'is waiting for you' },
    maybeWaiting: 'may need you',
    unconfirmed: 'Unconfirmed',
    silentFor: (d) => `no new activity for ${d}`,
    lastAt: (x) => ` (last: ${x})`,
    error: 'hit an error',
    delivered: 'delivered',
    toReview: 'Delivered',
    idle: 'Idle',
    calm: 'Everyone is taking a break',
    empty: 'The office is empty',
    foldedNeed: (n) => `${n} need you`,
    foldedMaybe: (n) => `${n} may need you`,
    foldedError: (n) => (n === 1 ? '1 error' : `${n} errors`),
    helper: 'Helper',
    unbound: 'No session'
  }
};

export function engineStrings(locale: Locale): Strings {
  return STRINGS[locale] ?? STRINGS['zh-CN'];
}

// ------------------------------------------------------------------ width-aware truncation

/** wide (CJK / full-width) characters count 2 units, everything else 1 */
export function charUnits(ch: string): number {
  const c = ch.codePointAt(0) ?? 0;
  if (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1faff) ||
    (c >= 0x20000 && c <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function textUnits(s: string): number {
  let n = 0;
  for (const ch of s) n += charUnits(ch);
  return n;
}

/** collapse whitespace to single spaces and trim */
export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Shorten to at most `max` width units (see `charUnits`), ending with "…" when cut. The "…"
 * counts 1 unit. Never splits a surrogate pair.
 */
export function clipUnits(s: string, max: number): string {
  const one = oneLine(s);
  if (textUnits(one) <= max) return one;
  let n = 0;
  let out = '';
  for (const ch of one) {
    const u = charUnits(ch);
    if (n + u > max - 1) break;
    out += ch;
    n += u;
  }
  return out.trimEnd() + '…';
}

/**
 * Bubble budgets (WIDGET.md §1.2 / WP8b): widget ≈ 14 CJK characters (28 units) or ≈ 24 Latin
 * characters; the office allows ≈ 20 CJK characters (40 units) or ≈ 34 Latin characters.
 */
export function bubbleBudget(scene: 'widget' | 'office', locale: Locale): number {
  if (scene === 'widget') return locale === 'en' ? 24 : 28;
  return locale === 'en' ? 34 : 40;
}

// ------------------------------------------------------------------ phrases

/** elapsed time, coarse: "42 秒", "3 分钟", "1 小时 5 分" / "42s", "3m", "1h 5m" */
export function shortDuration(ms: number, locale: Locale): string {
  const S = engineStrings(locale);
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return S.sec(s);
  const m = Math.floor(s / 60);
  if (m < 60) return S.min(m);
  return S.hour(Math.floor(m / 60), m % 60);
}

/** last path segment for file-ish tool summaries ("src/ui/App.tsx" → "App.tsx") */
function shortTarget(activity: AgentActivity, summary: string): string {
  if (activity === 'writing' || activity === 'reading') {
    const parts = summary.split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] ?? summary;
  }
  return summary;
}

/** "运行 npm test · 42 秒" / "思考中 · 12 秒": what a working agent does when it has no live text */
export function activityLine(a: AgentSnapshot, nowMs: number, locale: Locale): string {
  const S = engineStrings(locale);
  const tool = a.currentTool;
  const act = tool && a.activity !== 'thinking' ? tool.activity : a.activity;
  const since = tool && a.activity !== 'thinking' ? tool.startedAt : (a.turnStartedAt ?? a.statusSince);
  const dur = shortDuration(nowMs - since, locale);
  if (act === 'thinking' || act === 'none' || !tool) return `${S.verb[act] || S.thinking} · ${dur}`;
  const target = oneLine(shortTarget(act, tool.summary || tool.name));
  return target ? `${S.verb[act]} ${target} · ${dur}` : `${S.verb[act]} · ${dur}`;
}

/** (WP9) what the agent was last seen doing, without a duration: "运行 npm test" / "思考中" */
export function lastActivityPhrase(a: AgentSnapshot, locale: Locale): string {
  const S = engineStrings(locale);
  const tool = a.currentTool;
  if (!tool || a.activity === 'thinking') return S.lastVerb.thinking;
  const target = oneLine(shortTarget(tool.activity, tool.summary || tool.name));
  return target ? `${S.lastVerb[tool.activity]} ${target}` : S.lastVerb[tool.activity];
}

/**
 * (WP9) docs/TRUST.md §2.3 — an unconfirmed agent, honestly:
 *   short  "暂时无法确认 · 已 6 分钟没有新动静"
 *   full   "暂时无法确认 · 已 6 分钟没有新动静（最后在：运行 npm test） · 进程仍在运行"
 * The process clause is only added for office agents whose process the office knows runs.
 * Never "正在 X": nothing here claims work is happening.
 */
export function unconfirmedLine(a: AgentSnapshot, nowMs: number, locale: Locale, full = false): string {
  const S = engineStrings(locale);
  const m = Math.max(1, Math.floor((nowMs - a.lastActivityAt) / 60_000));
  let line = `${S.unconfirmed} · ${S.silentFor(S.min(m))}`;
  if (!full) return line;
  line += S.lastAt(lastActivityPhrase(a, locale));
  return line;
}

/** live text if there is any, else the activity line — never a bare "…" */
export function workingLine(a: AgentSnapshot, nowMs: number, locale: Locale): string {
  const live = a.liveText?.text ? oneLine(a.liveText.text) : '';
  return live || activityLine(a, nowMs, locale);
}

/** what the agent waits for: waiting.message, else the current tool summary, else '' */
export function waitingDetail(a: AgentSnapshot): string {
  return oneLine(a.waiting?.message || a.currentTool?.summary || '');
}

/**
 * The line describing an agent at a given attention level, without its name:
 *   waiting       "等你授权：Bash npm publish"
 *   maybeWaiting  "可能在等你：npm publish"
 *   error         "出错了：<lastError>"
 *   delivered     "交付了：<summary>"
 *   unconfirmed   "暂时无法确认 · 已 6 分钟没有新动静"
 *   working/calm  live text or activity line
 * `who` is the snapshot the level came from (a subagent when it escalated its parent).
 */
export function levelLine(level: AttentionLevel, who: AgentSnapshot, nowMs: number, locale: Locale): string {
  const S = engineStrings(locale);
  const join = (head: string, detail: string): string => (detail ? `${head}${S.colon}${detail}` : head);
  switch (level) {
    case 'waiting':
      return join(S.waitReason[who.waiting?.reason ?? 'unknown'], waitingDetail(who));
    case 'maybeWaiting':
      return join(S.maybeWaiting, waitingDetail(who));
    case 'error':
      return join(S.error, oneLine(who.lastError ?? ''));
    case 'delivered':
      return join(S.delivered, oneLine(who.delivery?.summary ?? ''));
    case 'unconfirmed':
      return unconfirmedLine(who, nowMs, locale);
    default:
      return workingLine(who, nowMs, locale);
  }
}

/**
 * (v0.3.0) The wall time (epoch ms) at which `levelLine(level, who, nowMs)` next reads
 * differently because of the clock alone ("42 秒" → "43 秒", "已 6 分钟" → "已 7 分钟");
 * Infinity for a line that does not depend on the time. The frame loop repaints then.
 */
export function levelLineChangesAt(level: AttentionLevel, who: AgentSnapshot, nowMs: number): number {
  if (level === 'unconfirmed') {
    // "已 N 分钟没有新动静", N = max(1, whole minutes)
    const m = Math.max(1, Math.floor((nowMs - who.lastActivityAt) / 60_000));
    return who.lastActivityAt + (m + 1) * 60_000;
  }
  if (level === 'waiting' || level === 'maybeWaiting' || level === 'error' || level === 'delivered') return Infinity;
  if (who.liveText?.text && oneLine(who.liveText.text)) return Infinity;
  // activityLine's duration (shortDuration): whole seconds below a minute, then whole minutes
  const tool = who.currentTool;
  const since = tool && who.activity !== 'thinking' ? tool.startedAt : (who.turnStartedAt ?? who.statusSince);
  const ms = nowMs - since;
  if (ms < 60_000) return since + (Math.max(0, Math.floor(ms / 1000)) + 1) * 1000;
  return since + (Math.floor(ms / 60_000) + 1) * 60_000;
}

/** caption strip text: "阿蓝 等你授权：Bash npm publish" for needs-me levels, "小橙：<live text>" otherwise */
export function captionLine(name: string, level: AttentionLevel, who: AgentSnapshot, nowMs: number, locale: Locale): string {
  const S = engineStrings(locale);
  const line = levelLine(level, who, nowMs, locale);
  if (level === 'working' || level === 'calm') return `${name}${S.colon}${line}`;
  return `${name} ${line}`;
}
