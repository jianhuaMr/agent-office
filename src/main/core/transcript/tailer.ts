/**
 * Per-file incremental line reader for append-only jsonl transcripts.
 *
 * - initial read: whole file if small, else head (64KB) + tail (512KB); the partial first
 *   line of the tail window is dropped
 * - incremental reads from the last offset; an incomplete trailing line is carried over
 *   (as bytes, so multi-byte UTF-8 characters split across reads stay intact)
 * - truncation (size < offset) or rotation (inode change) resets the reader
 * - async fs.promises IO only; large appends are consumed in bounded slices
 */
import { open, stat } from 'node:fs/promises';

export const HEAD_BYTES = 64 * 1024;
export const TAIL_BYTES = 512 * 1024;

export interface TailerOptions {
  headBytes?: number;
  tailBytes?: number;
  /** max bytes consumed by one `readNew` call (default 8MB); the rest is read next time */
  maxReadBytes?: number;
}

export interface FileStatLike {
  size: number;
  ino?: number;
  mtimeMs?: number;
}

export interface ReadResult {
  /** complete lines, in file order (without the trailing newline) */
  lines: string[];
  /** bytes were consumed */
  grew: boolean;
  /** the file was truncated/replaced and has been re-read from the start */
  reset: boolean;
  /** part of the file was skipped (head + tail initial read) */
  skipped: boolean;
  /** file size seen by this read */
  size: number;
  /** more data remains to be read (maxReadBytes reached) */
  more: boolean;
}

const NL = 0x0a;
const SLICE = 1024 * 1024;

function looksLikeCompleteJson(buf: Buffer): boolean {
  const s = buf.toString('utf8').trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return false;
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

/** Split a buffer into complete lines; returns the trailing incomplete bytes separately. */
export function splitLines(buf: Buffer): { lines: string[]; rest: Buffer } {
  const lines: string[] = [];
  let start = 0;
  for (;;) {
    const idx = buf.indexOf(NL, start);
    if (idx < 0) break;
    let end = idx;
    if (end > start && buf[end - 1] === 0x0d) end--; // CRLF
    if (end > start) lines.push(buf.toString('utf8', start, end));
    start = idx + 1;
  }
  return { lines, rest: buf.subarray(start) };
}

export class FileTailer {
  readonly path: string;
  private readonly headBytes: number;
  private readonly tailBytes: number;
  private readonly maxReadBytes: number;

  /** bytes consumed so far (including the carried partial line) */
  offset = 0;
  private carry: Buffer = Buffer.alloc(0);
  private ino: number | undefined;
  private started = false;

  constructor(path: string, opts: TailerOptions = {}) {
    this.path = path;
    this.headBytes = opts.headBytes ?? HEAD_BYTES;
    this.tailBytes = opts.tailBytes ?? TAIL_BYTES;
    this.maxReadBytes = Math.max(SLICE, opts.maxReadBytes ?? 8 * 1024 * 1024);
  }

  get hasStarted(): boolean {
    return this.started;
  }

  /** Bytes of an incomplete trailing line currently carried over. */
  get pendingBytes(): number {
    return this.carry.length;
  }

  /**
   * First read of the file. Small files are read whole; big ones as head + tail.
   * Subsequent calls should use `readNew`.
   */
  async initialRead(st?: FileStatLike): Promise<ReadResult> {
    const s = st ?? (await stat(this.path));
    this.started = true;
    this.ino = s.ino;
    this.carry = Buffer.alloc(0);
    const size = s.size;
    if (size <= this.headBytes + this.tailBytes) {
      const buf = await this.readRange(0, size);
      const { lines, rest } = splitLines(buf);
      this.offset = size;
      this.takeRest(rest, lines);
      return { lines, grew: size > 0, reset: false, skipped: false, size, more: false };
    }
    const head = await this.readRange(0, this.headBytes);
    const headLines = splitLines(head).lines; // drop the incomplete last head line
    const tailStart = size - this.tailBytes;
    const tail = await this.readRange(tailStart, size);
    const firstNl = tail.indexOf(NL);
    const tailBody = firstNl >= 0 ? tail.subarray(firstNl + 1) : Buffer.alloc(0);
    const { lines: tailLines, rest } = splitLines(tailBody);
    this.offset = size;
    this.takeRest(rest, tailLines);
    return { lines: [...headLines, ...tailLines], grew: true, reset: false, skipped: true, size, more: false };
  }

  /** Read whatever was appended since the last read. */
  async readNew(st?: FileStatLike): Promise<ReadResult> {
    if (!this.started) return this.initialRead(st);
    const s = st ?? (await stat(this.path));
    const rotated = this.ino !== undefined && s.ino !== undefined && s.ino !== 0 && s.ino !== this.ino;
    if (rotated || s.size < this.offset) {
      const r = await this.initialRead(s);
      return { ...r, reset: true };
    }
    if (s.size === this.offset) {
      return { lines: [], grew: false, reset: false, skipped: false, size: s.size, more: false };
    }
    const end = Math.min(s.size, this.offset + this.maxReadBytes);
    const fresh = await this.readRange(this.offset, end);
    // the file may have shrunk between stat and read
    const buf = this.carry.length ? Buffer.concat([this.carry, fresh]) : fresh;
    const { lines, rest } = splitLines(buf);
    this.offset += fresh.length;
    this.carry = Buffer.alloc(0);
    this.takeRest(rest, lines);
    return { lines, grew: fresh.length > 0, reset: false, skipped: false, size: s.size, more: end < s.size };
  }

  /** Forget everything (next read is an initial read). */
  reset(): void {
    this.offset = 0;
    this.carry = Buffer.alloc(0);
    this.ino = undefined;
    this.started = false;
  }

  private takeRest(rest: Buffer, lines: string[]): void {
    if (rest.length === 0) return;
    // A final line without '\n' that is already a complete JSON object is taken as-is
    // (hand-written files); otherwise it is a line still being written: carry it over.
    if (looksLikeCompleteJson(rest)) {
      lines.push(rest.toString('utf8').trim());
      this.carry = Buffer.alloc(0);
    } else {
      this.carry = Buffer.from(rest);
    }
  }

  private async readRange(start: number, end: number): Promise<Buffer> {
    const len = Math.max(0, end - start);
    if (len === 0) return Buffer.alloc(0);
    const fh = await open(this.path, 'r');
    try {
      const out = Buffer.allocUnsafe(len);
      let got = 0;
      while (got < len) {
        const { bytesRead } = await fh.read(out, got, Math.min(SLICE, len - got), start + got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      return got === len ? out : out.subarray(0, got);
    } finally {
      await fh.close();
    }
  }
}
