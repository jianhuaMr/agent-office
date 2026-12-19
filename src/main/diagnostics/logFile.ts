/**
 * (v0.3.0) The local log file: `<userData>/logs/agent-office.log`, size-capped with rotation
 * (`agent-office.log` → `agent-office.1.log` → `agent-office.2.log`; LOG_MAX_BYTES each, LOG_FILES
 * files in all), plus a per-minute line limit so a fault that repeats in a loop cannot rotate the
 * first report of it away within seconds.
 *
 * Every line is `<ISO time> <level> <event> <detail>`; the detail has been through
 * redactLogText / redactError (./logRedact.ts) before it gets here. Writes are synchronous
 * (appendFileSync): the line of a crash must be on disk before the process can go away. A file
 * that cannot be written never throws: logging is turned off for the run.
 *
 * No Electron imports (unit-tested with a temp directory).
 */
import { appendFileSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export const LOG_FILE_NAME = 'agent-office.log';
export const LOG_MAX_BYTES = 1024 * 1024;
/** the current file and the rotated ones */
export const LOG_FILES = 3;
/** lines per minute; past it lines are counted and one `log.suppressed` line says how many */
export const LOG_LINES_PER_MINUTE = 300;

export type LogLevel = 'info' | 'warn' | 'error';

/** `agent-office.log`, `agent-office.1.log`, `agent-office.2.log` */
export function logFileName(index: number): string {
  return index === 0 ? LOG_FILE_NAME : LOG_FILE_NAME.replace(/\.log$/, `.${index}.log`);
}

/** event types are short machine tokens (`renderer.gone`, `startup.failed`, `console.shell`) */
export function cleanEventType(event: string): string {
  const e = String(event).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 48);
  return e || 'event';
}

export function formatLogLine(at: number, level: LogLevel, event: string, detail: string): string {
  const time = Number.isFinite(at) ? new Date(at).toISOString() : 'unknown-time';
  return `${time} ${level} ${cleanEventType(event)}${detail ? ` ${detail}` : ''}\n`;
}

export interface RotatingLogOptions {
  dir: string;
  maxBytes?: number;
  files?: number;
  linesPerMinute?: number;
  now?: () => number;
}

export class RotatingLogFile {
  readonly dir: string;
  private readonly maxBytes: number;
  private readonly files: number;
  private readonly linesPerMinute: number;
  private readonly now: () => number;
  private size = 0;
  private broken = false;
  private windowStart = 0;
  private windowLines = 0;
  private suppressed = 0;

  constructor(opts: RotatingLogOptions) {
    this.dir = opts.dir;
    this.maxBytes = opts.maxBytes ?? LOG_MAX_BYTES;
    this.files = Math.max(1, opts.files ?? LOG_FILES);
    this.linesPerMinute = opts.linesPerMinute ?? LOG_LINES_PER_MINUTE;
    this.now = opts.now ?? (() => Date.now());
    try {
      mkdirSync(this.dir, { recursive: true });
      this.size = statSync(this.path).size;
    } catch (err) {
      if ((err as { code?: string }).code !== 'ENOENT') this.broken = true;
      this.size = 0;
    }
  }

  get path(): string {
    return join(this.dir, logFileName(0));
  }

  /** false once a write failed (logging is off for the rest of the run) */
  get writable(): boolean {
    return !this.broken;
  }

  write(level: LogLevel, event: string, detail: string): void {
    if (this.broken) return;
    const now = this.now();
    if (now - this.windowStart >= 60_000 || now < this.windowStart) {
      const dropped = this.suppressed;
      this.windowStart = now;
      this.windowLines = 0;
      this.suppressed = 0;
      if (dropped > 0) this.append(formatLogLine(now, 'warn', 'log.suppressed', `${dropped} lines over the limit of ${this.linesPerMinute} per minute`));
    }
    if (this.windowLines >= this.linesPerMinute) {
      this.suppressed++;
      return;
    }
    this.windowLines++;
    this.append(formatLogLine(now, level, event, detail));
  }

  private append(line: string): void {
    const bytes = Buffer.byteLength(line, 'utf8');
    try {
      if (this.size > 0 && this.size + bytes > this.maxBytes) this.rotate();
      appendFileSync(this.path, line, 'utf8');
      this.size += bytes;
    } catch {
      this.broken = true;
    }
  }

  private rotate(): void {
    const oldest = join(this.dir, logFileName(this.files - 1));
    try {
      unlinkSync(oldest);
    } catch {
      /* not there yet */
    }
    for (let i = this.files - 2; i >= 0; i--) {
      try {
        renameSync(join(this.dir, logFileName(i)), join(this.dir, logFileName(i + 1)));
      } catch {
        /* not there yet */
      }
    }
    this.size = 0;
  }
}
