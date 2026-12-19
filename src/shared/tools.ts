/**
 * Tool classification shared by main (registry) and renderer (engine/UI).
 * Owned by the architect; implementers may extend the tables (keep functions pure).
 */
import type { AgentActivity, AgentStatus, Locale } from './types';

const ACTIVITY_BY_TOOL: Record<string, AgentActivity> = {
  Edit: 'writing',
  MultiEdit: 'writing',
  Write: 'writing',
  NotebookEdit: 'writing',
  Read: 'reading',
  NotebookRead: 'reading',
  Grep: 'searching',
  Glob: 'searching',
  LS: 'searching',
  ToolSearch: 'searching',
  LSP: 'searching',
  Bash: 'running',
  PowerShell: 'running',
  BashOutput: 'running',
  KillShell: 'running',
  KillBash: 'running',
  Monitor: 'running',
  WebFetch: 'browsing',
  WebSearch: 'browsing',
  Agent: 'delegating',
  Task: 'delegating',
  SendMessage: 'delegating',
  TodoWrite: 'planning',
  TaskCreate: 'planning',
  TaskUpdate: 'planning',
  TaskList: 'planning',
  TaskGet: 'planning',
  EnterPlanMode: 'planning',
  ExitPlanMode: 'planning',
  AskUserQuestion: 'asking'
};

/**
 * (WP9) Does a failed tool_result say the tool was refused (never ran), rather than that it ran
 * and failed? The one place these texts live (docs/TRUST.md §2.1). Texts as written by Claude Code
 * (checked in the CLI bundled with the Agent SDK) and by the in-office approvals of releases up to
 * 0.2.1 (still found in the transcripts of sessions those releases started):
 *   "The user doesn't want to proceed with this tool use. The tool use was rejected …"
 *   "The user doesn't want to take this action right now."
 *   "Permission to use <Tool> has been denied…" / "Permission for this tool use was denied…"
 *   "Permission for this command / action was denied…", "User rejected tool use"
 *   "The user denied this action in Agent Office." / "The request was cancelled." (0.2.1 and older)
 * Only meaningful for results flagged `is_error`.
 */
const DENIED_RESULT = [
  /^The user doesn't want to (?:proceed with this tool use|take this action)/i,
  /^Permission to use \S+(?: with [^\n]*?)? (?:has been|was) denied/i,
  /^Permission for this (?:tool use|command|action) (?:has been|was) denied/i,
  /^User rejected tool use/i,
  /^The user denied this action in Agent Office/i,
  /^The request was cancelled\./i
];

export function isDeniedToolResult(text: string): boolean {
  const t = text.trimStart();
  return DENIED_RESULT.some((re) => re.test(t));
}

/** (v0.3.0) the result text of a call the person stopped while it ran (Esc) */
export function isInterruptedToolResult(text: string): boolean {
  return text.trimStart().startsWith('[Request interrupted by user');
}

export function classifyTool(name: string): AgentActivity {
  const direct = ACTIVITY_BY_TOOL[name];
  if (direct) return direct;
  return 'tooling';
}

/** Tools that commonly require a permission prompt in default mode. */
export function mayNeedPermission(name: string): boolean {
  return (
    name === 'Bash' ||
    name === 'PowerShell' ||
    name === 'Edit' ||
    name === 'MultiEdit' ||
    name === 'Write' ||
    name === 'NotebookEdit' ||
    name === 'WebFetch' ||
    name === 'WebSearch' ||
    name.startsWith('mcp__')
  );
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function shortPath(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return parts.join('/');
  return '…/' + parts.slice(-2).join('/');
}

function clip(s: string, n = 120): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

/** Short human summary of a tool call input (<= 120 chars). Never throws. */
export function summarizeToolInput(name: string, input: unknown): string {
  try {
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const file = str(o.file_path) ?? str(o.notebook_path) ?? str(o.path);
    switch (classifyTool(name)) {
      case 'writing':
      case 'reading':
        return file ? shortPath(file) : name;
      case 'searching':
        return clip(str(o.pattern) ?? str(o.query) ?? (file ? shortPath(file) : name));
      case 'running':
        return clip(str(o.description) ?? str(o.command) ?? name);
      case 'browsing':
        return clip(str(o.url) ?? str(o.query) ?? name);
      case 'delegating':
        return clip(str(o.description) ?? str(o.subagent_type) ?? str(o.prompt) ?? name);
      case 'planning': {
        if (Array.isArray(o.todos)) return `${o.todos.length} todos`;
        return clip(str(o.subject) ?? str(o.description) ?? name);
      }
      case 'asking': {
        const qs = o.questions;
        if (Array.isArray(qs) && qs[0] && typeof qs[0] === 'object') {
          return clip(str((qs[0] as Record<string, unknown>).question) ?? name);
        }
        return name;
      }
      default: {
        if (name.startsWith('mcp__')) {
          const [, server, tool] = name.split('__');
          return clip(`${server ?? ''}.${tool ?? ''}`);
        }
        return clip(file ? shortPath(file) : name);
      }
    }
  } catch {
    return name;
  }
}

const ACTIVITY_LABEL: Record<Locale, Record<AgentActivity, string>> = {
  'zh-CN': {
    thinking: '思考中',
    writing: '写代码',
    reading: '读文件',
    searching: '搜索中',
    running: '跑命令',
    browsing: '查资料',
    delegating: '派子任务',
    planning: '做计划',
    asking: '提问中',
    tooling: '用工具',
    none: ''
  },
  en: {
    thinking: 'Thinking',
    writing: 'Writing',
    reading: 'Reading',
    searching: 'Searching',
    running: 'Running',
    browsing: 'Browsing',
    delegating: 'Delegating',
    planning: 'Planning',
    asking: 'Asking',
    tooling: 'Using tool',
    none: ''
  }
};

const STATUS_LABEL: Record<Locale, Record<AgentStatus, string>> = {
  'zh-CN': {
    working: '工作中',
    waiting: '等你处理',
    done: '刚完成',
    idle: '空闲',
    resting: '休息中',
    error: '出错了',
    offline: '已下班'
  },
  en: {
    working: 'Working',
    waiting: 'Needs you',
    done: 'Just finished',
    idle: 'Idle',
    resting: 'Resting',
    error: 'Error',
    offline: 'Offline'
  }
};

export function activityLabel(a: AgentActivity, locale: Locale): string {
  return ACTIVITY_LABEL[locale][a];
}

export function statusLabel(s: AgentStatus, locale: Locale): string {
  return STATUS_LABEL[locale][s];
}
