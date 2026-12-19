/**
 * (v0.3.0) The app's local log (main process). `initLog` opens `<userData>/logs/` once at
 * start; `logEvent` writes one structured line; `mirrorConsole` copies the main process's own
 * console lines (`[shell] …`, `[core] …`) into it. Everything goes through the redaction of
 * ./logRedact.ts first: no conversation text, prompts, file contents, user or computer names;
 * paths shortened. Before `initLog` (and when the file cannot be written) logging is a no-op.
 *
 * Console arguments are reduced the same way an error is: strings are redacted, an Error becomes
 * its name and redacted first message line, any other object only its kind (`[object]`) — an
 * object logged by a module (an event, a parsed transcript line) never reaches the file.
 */
import { RotatingLogFile, type LogLevel, type RotatingLogOptions } from './logFile';
import { redactError, redactLogText, type RedactContext } from './logRedact';

let file: RotatingLogFile | null = null;
let ctx: RedactContext = {};

export function initLog(opts: RotatingLogOptions & { context: RedactContext }): void {
  ctx = opts.context;
  file = new RotatingLogFile(opts);
}

/** the folder of the log files (undefined before initLog) */
export function logDir(): string | undefined {
  return file?.dir;
}

/** (tests) forget the log file */
export function resetLogForTests(): void {
  file = null;
  ctx = {};
}

/** One line: `event` is a short machine token; `detail` a message, an Error or a value (redacted). */
export function logEvent(level: LogLevel, event: string, detail?: unknown): void {
  if (!file) return;
  try {
    const text = detail === undefined ? '' : typeof detail === 'string' ? redactLogText(detail, ctx) : redactError(detail, ctx);
    file.write(level, event, text);
  } catch {
    /* logging never breaks the app */
  }
}

/** a console call's arguments → the redacted detail (see the file comment) */
export function consoleDetail(args: readonly unknown[]): { tag: string | null; detail: string } {
  let tag: string | null = null;
  const parts: string[] = [];
  args.forEach((a, i) => {
    if (typeof a === 'string') {
      let s = a;
      if (i === 0) {
        const m = /^\[([a-z][a-z0-9-]{0,24})\]\s*/i.exec(s);
        if (m) {
          tag = m[1]!.toLowerCase();
          s = s.slice(m[0].length);
        }
      }
      // printf-style placeholders are not expanded with the other arguments (they may be objects)
      parts.push(redactLogText(s, ctx));
    } else {
      parts.push(redactError(a, ctx));
    }
  });
  return { tag, detail: redactLogText(parts.filter(Boolean).join(' '), ctx) };
}

let mirrored = false;

/**
 * Copy console.log / info (as info), console.warn (warn) and console.error (error) of tagged lines
 * (`[tag] …`, every line of this app's own modules) into the log as event `console.<tag>`.
 * Untagged console.log lines (third-party chatter) are not copied; untagged warnings and errors are.
 */
export function mirrorConsole(): void {
  if (mirrored) return;
  mirrored = true;
  const levels: [keyof Console & ('log' | 'info' | 'warn' | 'error'), LogLevel][] = [
    ['log', 'info'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error']
  ];
  for (const [method, level] of levels) {
    const original = console[method].bind(console) as (...args: unknown[]) => void;
    console[method] = (...args: unknown[]) => {
      original(...args);
      if (!file) return;
      try {
        const { tag, detail } = consoleDetail(args);
        if (!tag && level === 'info') return;
        file.write(level, tag ? `console.${tag}` : 'console', detail);
      } catch {
        /* never */
      }
    };
  }
}
