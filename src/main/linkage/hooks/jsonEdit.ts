/**
 * Minimal text edits to a JSON document: turn `text` (which parses to `before`) into a text that
 * parses to `after`, touching only the parts that differ. Everything else — the user's own
 * entries, their spacing, blank lines, key order, inline arrays, escapes — stays byte for byte.
 *
 * Used by the hooks installer so that installing, repairing or removing our entries in
 * `settings.json` changes only the lines of our entries (the preview then shows exactly those
 * lines), and removing them gives back the file as it was.
 *
 * - objects: removed members are cut out together with their separator; changed members are
 *   edited recursively; new members are appended after the last member, in the style of the
 *   member before them (same line break + indentation, or inline)
 * - arrays: elements are matched by deep equality (longest common subsequence); unmatched
 *   elements of the same kind (object/object, array/array) between two matches are edited in
 *   place, the rest removed / inserted where they belong
 * - new values are written with `JSON.stringify(v, null, indent)`, re-indented to where they go
 *
 * The result is always checked: it must parse to a value deep-equal to `after`. If it does not
 * (or the text cannot be read precisely, e.g. duplicate keys), `fallback()` is returned instead,
 * so a mistake here can only cost formatting, never content. Pure, no I/O.
 */

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

interface ValueNode {
  kind: 'value';
  start: number;
  end: number;
}
interface ArrayNode {
  kind: 'array';
  start: number;
  end: number;
  items: Node[];
}
interface Member {
  key: string;
  keyStart: number;
  keyEnd: number;
  value: Node;
}
interface ObjectNode {
  kind: 'object';
  start: number;
  end: number;
  members: Member[];
}
type Node = ValueNode | ArrayNode | ObjectNode;

interface Edit {
  start: number;
  end: number;
  text: string;
}

class Unsupported extends Error {}

const WS = new Set([' ', '\t', '\n', '\r']);

/** Parses `text` from `pos` into a tree of positions (strict JSON). Throws on anything else. */
class Reader {
  pos: number;
  constructor(
    readonly text: string,
    start: number
  ) {
    this.pos = start;
  }

  ws(): void {
    while (this.pos < this.text.length && WS.has(this.text[this.pos] as string)) this.pos++;
  }

  value(): Node {
    this.ws();
    const c = this.text[this.pos];
    const start = this.pos;
    if (c === '{') return this.object();
    if (c === '[') return this.array();
    if (c === '"') {
      this.string();
      return { kind: 'value', start, end: this.pos };
    }
    const m = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(this.text.slice(this.pos, this.pos + 400));
    if (!m) throw new Unsupported(`unexpected character at ${this.pos}`);
    this.pos += m[0].length;
    return { kind: 'value', start, end: this.pos };
  }

  string(): string {
    const start = this.pos;
    if (this.text[this.pos] !== '"') throw new Unsupported('string expected');
    this.pos++;
    while (this.pos < this.text.length) {
      const c = this.text[this.pos];
      if (c === '\\') this.pos += 2;
      else if (c === '"') {
        this.pos++;
        return JSON.parse(this.text.slice(start, this.pos)) as string;
      } else this.pos++;
    }
    throw new Unsupported('unterminated string');
  }

  object(): ObjectNode {
    const start = this.pos++;
    const members: Member[] = [];
    const seen = new Set<string>();
    this.ws();
    if (this.text[this.pos] === '}') {
      this.pos++;
      return { kind: 'object', start, end: this.pos, members };
    }
    for (;;) {
      this.ws();
      const keyStart = this.pos;
      const key = this.string();
      const keyEnd = this.pos;
      if (seen.has(key)) throw new Unsupported('duplicate key'); // JSON.parse keeps the last one: not ours to guess
      seen.add(key);
      this.ws();
      if (this.text[this.pos] !== ':') throw new Unsupported('colon expected');
      this.pos++;
      const value = this.value();
      members.push({ key, keyStart, keyEnd, value });
      this.ws();
      const c = this.text[this.pos++];
      if (c === '}') return { kind: 'object', start, end: this.pos, members };
      if (c !== ',') throw new Unsupported('comma expected');
    }
  }

  array(): ArrayNode {
    const start = this.pos++;
    const items: Node[] = [];
    this.ws();
    if (this.text[this.pos] === ']') {
      this.pos++;
      return { kind: 'array', start, end: this.pos, items };
    }
    for (;;) {
      items.push(this.value());
      this.ws();
      const c = this.text[this.pos++];
      if (c === ']') return { kind: 'array', start, end: this.pos, items };
      if (c !== ',') throw new Unsupported('comma expected');
    }
  }
}

function isPlainObject(v: unknown): v is Record<string, Json> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Structural equality of JSON values (object key order ignored). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && jsonEqual(a[k], b[k]));
  }
  return false;
}

export interface JsonEditStyle {
  /** one level of indentation ('  ', '    ', '\t') */
  indent: string;
  eol: '\n' | '\r\n';
}

class Editor {
  readonly edits: Edit[] = [];
  constructor(
    readonly text: string,
    readonly style: JsonEditStyle,
    private colon: string
  ) {}

  /** Leading whitespace of the line `pos` is on. */
  lineIndent(pos: number): string {
    const lineStart = this.text.lastIndexOf('\n', pos - 1) + 1;
    let i = lineStart;
    while (i < pos && (this.text[i] === ' ' || this.text[i] === '\t')) i++;
    return this.text.slice(lineStart, i);
  }

  /** Whitespace right before `pos` (back to the previous non-blank character). */
  wsBefore(pos: number): string {
    let i = pos;
    while (i > 0 && WS.has(this.text[i - 1] as string)) i--;
    return this.text.slice(i, pos);
  }

  /** `v` written for a place whose line is indented by `indent` (multi-line), or compactly. */
  format(v: unknown, indent: string, multiline: boolean): string {
    if (!multiline) return JSON.stringify(v);
    return JSON.stringify(v, null, this.style.indent).replace(/\n/g, this.style.eol + indent);
  }

  formatEntry(key: string | undefined, v: unknown, indent: string, multiline: boolean): string {
    const value = this.format(v, indent, multiline);
    return key === undefined ? value : `${JSON.stringify(key)}${this.colon}${value}`;
  }

  /** The text of `node` turned from `before` into `after`. */
  diff(node: Node, before: unknown, after: unknown): void {
    if (jsonEqual(before, after)) return;
    if (node.kind === 'object' && isPlainObject(before) && isPlainObject(after)) return this.diffObject(node, before, after);
    if (node.kind === 'array' && Array.isArray(before) && Array.isArray(after)) return this.diffArray(node, before, after);
    const indent = this.lineIndent(node.start);
    this.edits.push({ start: node.start, end: node.end, text: this.format(after, indent, this.isMultiline(node)) });
  }

  /** A replaced value is written over several lines only in a multi-line document. */
  private isMultiline(node: Node): boolean {
    if (node.kind !== 'value' && (node.kind === 'object' ? node.members.length : node.items.length) > 0) {
      return this.text.slice(node.start, node.end).includes('\n');
    }
    return this.text.includes('\n');
  }

  private diffObject(node: ObjectNode, before: Record<string, Json>, after: Record<string, Json>): void {
    const kept: boolean[] = node.members.map((m) => Object.prototype.hasOwnProperty.call(after, m.key));
    node.members.forEach((m, i) => {
      if (kept[i]) this.diff(m.value, before[m.key], after[m.key]);
    });
    const added = Object.keys(after).filter((k) => !Object.prototype.hasOwnProperty.call(before, k));
    // new members use this object's own key/value separator when it has one
    const outer = this.colon;
    this.colon = ownColon(this.text, node) ?? outer;
    this.splice(
      node,
      node.members.map((m) => ({ start: m.keyStart, end: m.value.end })),
      kept,
      added.length > 0 ? [{ before: -1, entries: added.map((k) => ({ key: k, value: after[k] })) }] : []
    );
    this.colon = outer;
  }

  private diffArray(node: ArrayNode, before: Json[], after: Json[]): void {
    // longest common subsequence by deep equality
    const n = before.length;
    const m = after.length;
    const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i]![j] = jsonEqual(before[i], after[j]) ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
      }
    }
    const pairOf: number[] = new Array<number>(m).fill(-1); // after index → before index
    let i = 0;
    let j = 0;
    const anchors: Array<[number, number]> = [];
    while (i < n && j < m) {
      if (jsonEqual(before[i], after[j])) {
        anchors.push([i, j]);
        i++;
        j++;
      } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) i++;
      else j++;
    }
    for (const [bi, aj] of anchors) pairOf[aj] = bi;
    // between two anchors: pair unmatched elements of the same kind, in order, and edit them in place
    const kind = (v: unknown): string => (Array.isArray(v) ? 'array' : isPlainObject(v) ? 'object' : 'value');
    let pb = 0;
    let pa = 0;
    for (const [bi, aj] of [...anchors, [n, m] as [number, number]]) {
      const freeB: number[] = [];
      for (let x = pb; x < bi; x++) freeB.push(x);
      for (let y = pa; y < aj; y++) {
        const k = kind(after[y]);
        if (k === 'value') continue;
        const idx = freeB.findIndex((x) => kind(before[x]) === k);
        if (idx === -1) continue;
        const x = freeB[idx] as number;
        freeB.splice(0, idx + 1); // keep the order: later after-elements pair with later before-elements
        pairOf[y] = x;
        this.diff(node.items[x] as Node, before[x], after[y]);
      }
      pb = bi + 1;
      pa = aj + 1;
    }
    const kept: boolean[] = before.map(() => false);
    for (const x of pairOf) if (x >= 0) kept[x] = true;
    // new elements go right before the next kept element (in after order), or at the end
    const inserts: Array<{ before: number; entries: Array<{ key?: string; value: unknown }> }> = [];
    for (let y = 0; y < m; y++) {
      if (pairOf[y] !== -1) continue;
      let next = -1;
      for (let z = y + 1; z < m; z++) {
        if (pairOf[z] !== -1) {
          next = pairOf[z] as number;
          break;
        }
      }
      const last = inserts[inserts.length - 1];
      if (last && last.before === next) last.entries.push({ value: after[y] });
      else inserts.push({ before: next, entries: [{ value: after[y] }] });
    }
    this.splice(node, node.items, kept, inserts);
  }

  /**
   * Removes the elements of a container that are not `kept` and inserts new ones: right before
   * the kept element `before` (an index into `elems`), or after the last element when -1.
   */
  private splice(
    node: ObjectNode | ArrayNode,
    elems: ReadonlyArray<{ start: number; end: number }>,
    kept: readonly boolean[],
    inserts: ReadonlyArray<{ before: number; entries: ReadonlyArray<{ key?: string; value: unknown }> }>
  ): void {
    const n = elems.length;
    const anyKept = kept.some(Boolean);
    if (!anyKept) {
      // nothing of the old content stays: rewrite the inside of the brackets
      if (n === 0 && inserts.length === 0) return;
      const entries = inserts.flatMap((g) => g.entries);
      const inner = node.start + 1;
      const close = node.end - 1;
      if (entries.length === 0) {
        this.edits.push({ start: inner, end: close, text: '' });
        return;
      }
      const multiline = n === 0 ? this.text.includes('\n') : this.text.slice(node.start, node.end).includes('\n');
      const base = this.lineIndent(node.start);
      const ind = base + this.style.indent;
      const parts = entries.map((e) => this.formatEntry(e.key, e.value, ind, multiline));
      const text = multiline
        ? `${this.style.eol}${ind}${parts.join(`,${this.style.eol}${ind}`)}${this.style.eol}${base}`
        : parts.join(',');
      this.edits.push({ start: inner, end: close, text });
      return;
    }
    // removals: runs of removed elements
    for (let i = 0; i < n; ) {
      if (kept[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < n && !kept[j + 1]) j++;
      if (j + 1 < n) this.edits.push({ start: elems[i]!.start, end: elems[j + 1]!.start, text: '' });
      else this.edits.push({ start: elems[i - 1]!.end, end: elems[j]!.end, text: '' });
      i = j + 1;
    }
    // insertions
    let lastKept = -1;
    for (let i = 0; i < n; i++) if (kept[i]) lastKept = i;
    for (const g of inserts) {
      if (g.before >= 0) {
        const at = elems[g.before]!.start;
        const sep = this.wsBefore(at);
        const multiline = sep.includes('\n');
        const ind = multiline ? sep.slice(sep.lastIndexOf('\n') + 1) : '';
        const text = g.entries.map((e) => this.formatEntry(e.key, e.value, ind, multiline) + ',' + sep).join('');
        this.edits.push({ start: at, end: at, text });
      } else {
        const ref = elems[lastKept]!;
        const sep = this.wsBefore(ref.start);
        const multiline = sep.includes('\n');
        const ind = multiline ? sep.slice(sep.lastIndexOf('\n') + 1) : '';
        // one line break + the indentation (a blank line before the reference is not repeated)
        const lead = multiline ? this.style.eol + ind : sep === '' ? '' : ' ';
        const text = g.entries.map((e) => `,${lead}${this.formatEntry(e.key, e.value, ind, multiline)}`).join('');
        this.edits.push({ start: ref.end, end: ref.end, text });
      }
    }
  }
}

function apply(text: string, edits: Edit[]): string {
  // from the end backwards; at the same position a removal goes before an insertion
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - b.start - (a.end - a.start));
  let out = text;
  let floor = Infinity;
  for (const e of sorted) {
    if (e.end > floor) throw new Unsupported('overlapping edits');
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    floor = e.start;
  }
  return out;
}

function ownColon(text: string, node: ObjectNode): string | undefined {
  for (const m of node.members) {
    const between = text.slice(m.keyEnd, m.value.start);
    if (/^[ \t]*:[ \t]*$/.test(between)) return between;
  }
  return undefined;
}

/** The separator between a key and its value, as the document writes it (": " if unknown). */
function detectColon(text: string, node: Node): string {
  const visit = (n: Node): string | undefined => {
    if (n.kind === 'object') {
      for (const m of n.members) {
        const between = text.slice(m.keyEnd, m.value.start);
        if (/^[ \t]*:[ \t]*$/.test(between)) return between;
      }
      for (const m of n.members) {
        const r = visit(m.value);
        if (r) return r;
      }
    } else if (n.kind === 'array') {
      for (const it of n.items) {
        const r = visit(it);
        if (r) return r;
      }
    }
    return undefined;
  };
  return visit(node) ?? ': ';
}

/**
 * `text` (parsing to `before`) edited to parse to `after`, changing only what differs; when that
 * cannot be done safely, `fallback()`.
 */
export function editJsonText(text: string, before: unknown, after: unknown, style: JsonEditStyle, fallback: () => string): string {
  if (jsonEqual(before, after)) return text;
  try {
    const bom = text.startsWith('\uFEFF') ? 1 : 0;
    const reader = new Reader(text, bom);
    const root = reader.value();
    reader.ws();
    if (reader.pos !== text.length) throw new Unsupported('trailing content');
    const editor = new Editor(text, style, detectColon(text, root));
    editor.diff(root, before, after);
    const out = apply(text, editor.edits);
    if (!jsonEqual(JSON.parse(out.slice(bom)), after)) throw new Unsupported('result differs');
    return out;
  } catch {
    return fallback();
  }
}
