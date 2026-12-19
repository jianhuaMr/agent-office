/**
 * Where a "user" message came from: the one rule deciding whether the person asked for something
 * (docs/STATE-TABLE.md §4). Pure; shared by the transcript parser and the hook mapping, so both
 * sources agree on what counts as a prompt.
 *
 * Only `human` becomes a `user.prompt` (a new turn "from me", counted, clears a wait). Everything
 * else — tool results, text the harness or a hook injected, slash commands and their expansions,
 * a subagent's task, compaction summaries, scheduled / looped / polled wake-ups, messages from
 * other sessions — is not the person asking, and an unrecognised source is not either: a guess is
 * never drawn as certain.
 *
 * Shapes (synthetic fixtures under fixtures/transcripts, recorded from Claude Code 2.1.x):
 *   human prompt         `origin: { kind: 'human' }`, `promptSource: 'cli'`, `turnOrigin: 'human'`
 *   background task      `origin: { kind: 'task-notification' }`, `promptSource: 'system'`, text `<task-notification>…`
 *   other session        `isMeta: true`, `origin: { kind: 'peer' }`, `promptSource: 'system'`
 *   tool-made text       `isMeta: true`, `sourceToolUseID`
 *   subagent task        first user record of `agent-<id>.jsonl`, `isSidechain: true`
 *   compaction summary   `isCompactSummary: true`, `isVisibleInTranscriptOnly: true`
 *   slash command        `<command-name>/x</command-name>…`, its expansion `isMeta: true`
 *   hook UserPromptSubmit `source`: 'user' | 'sdk' (an SDK host, e.g. the desktop app's Code page,
 *                         typed by a person) | 'system' | 'loop_wakeup' | 'schedule_wakeup' | 'poll_event'
 */

export type PromptKind =
  /** typed by a person: the only kind that starts a turn "from me" */
  | 'human'
  /** "[Request interrupted by user…]": handled as an interruption, not a prompt */
  | 'interrupt'
  /** text that travels with a tool result, or was produced by a tool */
  | 'tool_result'
  /** written by the harness, a hook or the system (system reminders, meta records, caveats) */
  | 'injected'
  /** a slash command / bash-mode command, not a request to the model */
  | 'command'
  /** a subagent's task, written by its parent */
  | 'sidechain'
  /** a context compaction summary */
  | 'compaction'
  /** scheduled / looped / polled wake-ups, background task notifications, other sessions */
  | 'automation'
  /** a source we do not recognise */
  | 'unknown'
  /** no text */
  | 'empty';

/** What is known about one candidate prompt (any field may be missing). */
export interface PromptSignal {
  /** where it was read: a transcript user record, a queued-command attachment, a hook */
  via: 'transcript' | 'queued' | 'hook';
  text: string;
  /** transcript: the file is a subagent's (agent-<id>.jsonl) */
  inSubagentFile?: boolean;
  /** transcript record flags */
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isVisibleInTranscriptOnly?: boolean;
  isSidechain?: boolean;
  /** the record also carries tool_result blocks */
  withToolResult?: boolean;
  /** the record was produced by a tool call (`sourceToolUseID`) */
  sourceToolUseId?: string;
  /** transcript `origin.kind` */
  originKind?: string;
  /** transcript `turnOrigin` */
  turnOrigin?: string;
  /** transcript `promptSource` */
  promptSource?: string;
  /** queued-command attachment `commandMode` */
  commandMode?: string;
  /** hook UserPromptSubmit `source` */
  hookSource?: string;
}

const INTERRUPT_PREFIX = '[Request interrupted by user';

/** Text the harness writes into user records (never typed by the person). */
const INJECTED_PREFIXES = [
  '<local-command-stdout>',
  '<local-command-stderr>',
  '<local-command-caveat>',
  '<system-reminder>',
  '<user-memory-input>',
  'Caveat:'
];
/** Commands, not requests to the model. */
const COMMAND_PREFIXES = ['<command-name>', '<command-message>', '<command-args>', '<bash-input>', '<bash-stdout>', '<bash-stderr>'];
const AUTOMATION_PREFIXES = ['<task-notification>'];

/**
 * Origins and hook sources a person types into. 'sdk' is an SDK host (the desktop app's Code page,
 * an IDE): its prompts are typed by a person as far as can be verified, and dropping them would
 * hide every task given there.
 */
const HUMAN_ORIGINS = new Set(['human', 'user', 'sdk']);
const HUMAN_HOOK_SOURCES = new Set(['user', 'sdk']);
/** Known automated origins (transcript `origin.kind` / `turnOrigin`, hook `source`). */
const AUTOMATION_SOURCES = new Set([
  'peer',
  'task-notification',
  'task_notification',
  'loop_wakeup',
  'schedule_wakeup',
  'poll_event',
  'scheduled',
  'schedule',
  'cron',
  'loop',
  'poll'
]);
const INJECTED_SOURCES = new Set(['system', 'hook', 'harness', 'meta']);

/** A hook prompt "/name …": a slash command (the transcript writes it as <command-name>). */
const SLASH_COMMAND = /^\/[A-Za-z][\w:.-]*(?:\s|$)/;

function sourceKind(v: string | undefined): PromptKind | undefined {
  if (!v) return undefined;
  const s = v.toLowerCase();
  if (HUMAN_ORIGINS.has(s)) return 'human';
  if (AUTOMATION_SOURCES.has(s)) return 'automation';
  if (INJECTED_SOURCES.has(s)) return 'injected';
  return 'unknown';
}

/** Context an IDE extension adds to a prompt as its own text block (open file, selection, ...). */
const IDE_CONTEXT_BLOCK = /^<ide_[a-z_]+>/;

/**
 * (v0.3.0) A text block of a user record that the harness or an IDE added around the typed text
 * (`<ide_opened_file>`, `<ide_selection>`, `<system-reminder>`, ...): it is not part of what the
 * person asked. Judged per block, so a tag typed inside the person's own text is not affected.
 */
export function isContextBlock(text: string): boolean {
  const t = text.trimStart();
  return IDE_CONTEXT_BLOCK.test(t) || INJECTED_PREFIXES.some((x) => t.startsWith(x));
}

export function classifyPrompt(p: PromptSignal): PromptKind {
  const t = p.text.trimStart();
  if (!t.trim()) return 'empty';
  if (t.startsWith(INTERRUPT_PREFIX)) return 'interrupt';
  if (p.isCompactSummary || p.isVisibleInTranscriptOnly) return 'compaction';
  if (p.via !== 'hook' && (p.inSubagentFile || p.isSidechain)) return 'sidechain';
  if (p.withToolResult || p.sourceToolUseId) return 'tool_result';
  if (p.isMeta) return 'injected';
  if (AUTOMATION_PREFIXES.some((x) => t.startsWith(x))) return 'automation';
  if (COMMAND_PREFIXES.some((x) => t.startsWith(x))) return 'command';
  if (INJECTED_PREFIXES.some((x) => t.startsWith(x))) return 'injected';

  if (p.via === 'hook') {
    const s = p.hookSource;
    if (s && !HUMAN_HOOK_SOURCES.has(s)) return sourceKind(s) ?? 'unknown';
    if (SLASH_COMMAND.test(t)) return 'command';
    return 'human';
  }
  if (p.via === 'queued') {
    const m = p.commandMode;
    if (m === undefined || m === 'prompt') return 'human';
    if (m === 'bash') return 'command';
    return AUTOMATION_SOURCES.has(m.toLowerCase()) ? 'automation' : 'unknown';
  }
  // transcript user record: the recorded origin first, then the prompt source
  const origin = sourceKind(p.originKind) ?? sourceKind(p.turnOrigin);
  if (origin) return origin;
  if (p.promptSource && p.promptSource.toLowerCase() === 'system') return 'injected';
  return 'human';
}

/** Does this kind mean the person asked for something (a new turn "from me")? */
export function isHumanPrompt(kind: PromptKind): boolean {
  return kind === 'human';
}
