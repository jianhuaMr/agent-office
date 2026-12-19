/**
 * Small pure helpers of the registry layers: text clipping, tool inputs, usage sums, local days,
 * project keys, a bounded id set. PURE TS.
 */
import type { ProjectInfo, TokenUsage } from '@shared/types';
import { DELIVERY_SUMMARY_MAX } from './config';

export const EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
export const DELEGATION_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task']);
export const TODO_STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'completed']);

export function clip(s: string, n: number): string {
  const t = s.trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

export function clipLine(s: string, n: number): string {
  return clip(s.replace(/\s+/g, ' '), n);
}

/** Basename of a file path (either separator). */
export function baseName(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

/** File a writing tool touches (Edit / Write / MultiEdit: file_path, NotebookEdit: notebook_path). */
export function editedFile(name: string, input: unknown): string | undefined {
  if (!EDIT_TOOLS.has(name) || !input || typeof input !== 'object') return undefined;
  const r = input as Record<string, unknown>;
  const p = str(r.file_path) ?? str(r.notebook_path) ?? str(r.path);
  return p ? baseName(p.trim()) : undefined;
}

/** Non-empty lines of an assistant text without markdown line markers (headings, bullets, fences). */
export function plainLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)/, '').trim())
    .filter((l) => l.length > 0 && !/^(?:```.*|~~~.*|---+|\*\*\*+)$/.test(l));
}

/** The first lines of the final assistant message, as one line (<= DELIVERY_SUMMARY_MAX). */
export function deliverySummary(text: string): string | undefined {
  const one = plainLines(text).slice(0, 3).join(' ').replace(/\s+/g, ' ').trim();
  return one ? clip(one, DELIVERY_SUMMARY_MAX) : undefined;
}

export function zeroUsage(): TokenUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

export function addUsage(into: TokenUsage, u: TokenUsage): void {
  into.input += safeNum(u.input);
  into.output += safeNum(u.output);
  into.cacheRead += safeNum(u.cacheRead);
  into.cacheWrite += safeNum(u.cacheWrite);
}

export function safeNum(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

export function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v : undefined;
}

/** Local midnight (start of the day containing `t`). */
export function localMidnight(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function nextLocalMidnight(t: number): number {
  const d = new Date(localMidnight(t));
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Normalize a cwd into ProjectInfo (key: no trailing slash; on win32 lower-case, backslashes only). */
export function projectFromCwd(cwd: string, platform = 'linux'): ProjectInfo {
  let c = cwd.trim();
  while (c.length > 1 && /[\\/]$/.test(c) && !/^[A-Za-z]:[\\/]$/.test(c)) c = c.slice(0, -1);
  const key = platform === 'win32' ? c.replace(/\//g, '\\').toLowerCase() : c;
  const parts = c.split(/[\\/]+/).filter(Boolean);
  const name = parts[parts.length - 1] ?? c;
  return { key, cwd: c, name };
}

/** FIFO-bounded set (for idempotency bookkeeping). */
export class BoundedSet {
  private readonly set = new Set<string>();
  constructor(private readonly max: number) {}
  has(v: string): boolean {
    return this.set.has(v);
  }
  delete(v: string): void {
    this.set.delete(v);
  }
  add(v: string): void {
    if (this.set.has(v)) return;
    this.set.add(v);
    if (this.set.size > this.max) {
      const first = this.set.values().next();
      if (!first.done) this.set.delete(first.value);
    }
  }
}
