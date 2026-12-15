/**
 * Small line-based diff (LCS) + unified-diff hunks. Pure; unit-tested.
 * Good for config files (settings.json): common prefix/suffix are trimmed first, the
 * middle is solved with an O(n·m) LCS table (guarded; huge inputs degrade to del+add).
 */

export type DiffOpType = 'equal' | 'add' | 'del';

export interface DiffOp {
  type: DiffOpType;
  text: string;
  /** 1-based line number in the old text (equal / del) */
  oldLine?: number;
  /** 1-based line number in the new text (equal / add) */
  newLine?: number;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  ops: DiffOp[];
}

const MAX_CELLS = 4_000_000;

/** Split into lines; a single trailing newline does not create an empty last line. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function diffLines(before: string, after: string): DiffOp[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < start; i++) ops.push({ type: 'equal', text: a[i] ?? '', oldLine: i + 1, newLine: i + 1 });

  const n = endA - start;
  const m = endB - start;
  if (n > 0 || m > 0) {
    if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) {
      for (let i = start; i < endA; i++) ops.push({ type: 'del', text: a[i] ?? '', oldLine: i + 1 });
      for (let j = start; j < endB; j++) ops.push({ type: 'add', text: b[j] ?? '', newLine: j + 1 });
    } else {
      // lcs[i][j] = LCS length of a[start+i..endA) and b[start+j..endB)
      const w = m + 1;
      const lcs = new Uint32Array((n + 1) * w);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          lcs[i * w + j] =
            a[start + i] === b[start + j]
              ? (lcs[(i + 1) * w + j + 1] ?? 0) + 1
              : Math.max(lcs[(i + 1) * w + j] ?? 0, lcs[i * w + j + 1] ?? 0);
        }
      }
      let i = 0;
      let j = 0;
      while (i < n || j < m) {
        if (i < n && j < m && a[start + i] === b[start + j]) {
          ops.push({ type: 'equal', text: a[start + i] ?? '', oldLine: start + i + 1, newLine: start + j + 1 });
          i++;
          j++;
        } else if (j >= m || (i < n && (lcs[(i + 1) * w + j] ?? 0) >= (lcs[i * w + j + 1] ?? 0))) {
          ops.push({ type: 'del', text: a[start + i] ?? '', oldLine: start + i + 1 });
          i++;
        } else {
          ops.push({ type: 'add', text: b[start + j] ?? '', newLine: start + j + 1 });
          j++;
        }
      }
    }
  }

  for (let k = 0; k < a.length - endA; k++) {
    ops.push({ type: 'equal', text: a[endA + k] ?? '', oldLine: endA + k + 1, newLine: endB + k + 1 });
  }
  return ops;
}

export function diffStats(ops: DiffOp[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'add') added++;
    else if (op.type === 'del') removed++;
  }
  return { added, removed };
}

/** Group ops into hunks with `context` unchanged lines around each change. */
export function toHunks(ops: DiffOp[], context = 3): DiffHunk[] {
  const changed: number[] = [];
  ops.forEach((op, i) => {
    if (op.type !== 'equal') changed.push(i);
  });
  if (changed.length === 0) return [];

  // ranges [from, to] of op indexes, merged when their context overlaps
  const ranges: [number, number][] = [];
  for (const idx of changed) {
    const from = Math.max(0, idx - context);
    const to = Math.min(ops.length - 1, idx + context);
    const last = ranges[ranges.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  }

  // old/new line counts before each op index
  const oldBefore: number[] = [];
  const newBefore: number[] = [];
  let o = 0;
  let nw = 0;
  for (const op of ops) {
    oldBefore.push(o);
    newBefore.push(nw);
    if (op.type !== 'add') o++;
    if (op.type !== 'del') nw++;
  }

  return ranges.map(([from, to]) => {
    const slice = ops.slice(from, to + 1);
    const oldLines = slice.filter((op) => op.type !== 'add').length;
    const newLines = slice.filter((op) => op.type !== 'del').length;
    const ob = oldBefore[from] ?? 0;
    const nb = newBefore[from] ?? 0;
    return {
      oldStart: oldLines === 0 ? ob : ob + 1,
      oldLines,
      newStart: newLines === 0 ? nb : nb + 1,
      newLines,
      ops: slice
    };
  });
}

export function hunkHeader(h: DiffHunk): string {
  return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
}

/** Classic unified diff text (`---`/`+++` headers + hunks). Empty string when identical. */
export function unifiedDiff(
  before: string,
  after: string,
  opts: { context?: number; fromFile?: string; toFile?: string } = {}
): string {
  const hunks = toHunks(diffLines(before, after), opts.context ?? 3);
  if (hunks.length === 0) return '';
  const out = [`--- ${opts.fromFile ?? 'a'}`, `+++ ${opts.toFile ?? 'b'}`];
  for (const h of hunks) {
    out.push(hunkHeader(h));
    for (const op of h.ops) out.push((op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' ') + op.text);
  }
  return out.join('\n') + '\n';
}
