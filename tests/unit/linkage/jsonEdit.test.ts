/**
 * Minimal JSON text edits (src/main/linkage/hooks/jsonEdit.ts): only what differs is touched,
 * everything else stays byte for byte; the result always parses to `after`.
 */
import { describe, expect, it } from 'vitest';
import { editJsonText, jsonEqual, type JsonEditStyle } from '../../../src/main/linkage/hooks/jsonEdit';

const LF: JsonEditStyle = { indent: '  ', eol: '\n' };

function edit(text: string, after: unknown, style: JsonEditStyle = LF): string {
  const before = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
  const out = editJsonText(text, before, after, style, () => 'FALLBACK');
  if (out !== 'FALLBACK') expect(jsonEqual(JSON.parse(out.replace(/^\uFEFF/, '')), after)).toBe(true);
  return out;
}

describe('jsonEqual', () => {
  it('ignores key order, not array order', () => {
    expect(jsonEqual({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: undefined }, {})).toBe(false);
    expect(jsonEqual(null, {})).toBe(false);
  });
});

describe('editJsonText', () => {
  it('returns the text unchanged when nothing differs', () => {
    const text = '{ "a" :1,\n\n   "b":[1,2] }';
    expect(edit(text, { b: [1, 2], a: 1 })).toBe(text);
  });

  it('appends a member in the style of the member before it (spaces, tabs, CRLF)', () => {
    expect(edit('{\n  "a": 1\n}\n', { a: 1, b: { c: [1] } })).toBe('{\n  "a": 1,\n  "b": {\n    "c": [\n      1\n    ]\n  }\n}\n');
    expect(edit('{\r\n\t"a": 1\r\n}', { a: 1, b: { c: 2 } }, { indent: '\t', eol: '\r\n' })).toBe('{\r\n\t"a": 1,\r\n\t"b": {\r\n\t\t"c": 2\r\n\t}\r\n}');
  });

  it('keeps a one-line document on one line', () => {
    expect(edit('{"a":1}', { a: 1, b: { c: 2 } })).toBe('{"a":1,"b":{"c":2}}');
    expect(edit('{ "a": 1 }', { a: 1, b: [1] })).toBe('{ "a": 1, "b": [1] }');
  });

  it('removes a member with its separator, wherever it is', () => {
    const text = '{\n  "a": 1,\n\n  "b": 2,   \n  "c": 3\n}\n';
    expect(edit(text, { b: 2, c: 3 })).toBe('{\n  "b": 2,   \n  "c": 3\n}\n');
    expect(edit(text, { a: 1, c: 3 })).toBe('{\n  "a": 1,\n\n  "c": 3\n}\n');
    expect(edit(text, { a: 1, b: 2 })).toBe('{\n  "a": 1,\n\n  "b": 2\n}\n');
    expect(edit(text, {})).toBe('{}\n');
  });

  it('edits array elements in place and keeps the others byte for byte', () => {
    const text = '{\n  "list": [ {"keep": "x\\u00e9"},\n    {"ours": 1, "other": true},\n    7 ]\n}';
    expect(edit(text, { list: [{ keep: 'xé' }, { other: true }, 7] })).toBe('{\n  "list": [ {"keep": "x\\u00e9"},\n    {"other": true},\n    7 ]\n}');
    expect(edit(text, { list: [{ keep: 'xé' }, 7] })).toBe('{\n  "list": [ {"keep": "x\\u00e9"},\n    7 ]\n}');
    expect(edit(text, { list: [{ keep: 'xé' }, { ours: 1, other: true }, 7, { n: 1 }] })).toBe(
      '{\n  "list": [ {"keep": "x\\u00e9"},\n    {"ours": 1, "other": true},\n    7,\n    {\n      "n": 1\n    } ]\n}'
    );
  });

  it('inserts before the next kept element when the new one is not last', () => {
    const text = '[\n  1,\n  3\n]';
    expect(edit(text, [1, 2, 3])).toBe('[\n  1,\n  2,\n  3\n]');
    expect(edit(text, [0, 1, 3])).toBe('[\n  0,\n  1,\n  3\n]');
  });

  it('fills an empty container on new lines', () => {
    expect(edit('{\n  "hooks": {}\n}', { hooks: { Stop: [1] } })).toBe('{\n  "hooks": {\n    "Stop": [\n      1\n    ]\n  }\n}');
    expect(edit('{}', { a: 1 })).toBe('{"a": 1}'); // no member to copy the colon from: ": "
  });

  it('replaces a changed scalar only', () => {
    const text = '{\n  "url": "http://127.0.0.1:1/x",  "t": 2\n}';
    expect(edit(text, { url: 'http://127.0.0.1:2/x', t: 2 })).toBe('{\n  "url": "http://127.0.0.1:2/x",  "t": 2\n}');
  });

  it('keeps a BOM', () => {
    expect(edit('\uFEFF{\n  "a": 1\n}', { a: 1, b: 2 })).toBe('\uFEFF{\n  "a": 1,\n  "b": 2\n}');
  });

  it('falls back for duplicate keys (JSON.parse keeps the last one)', () => {
    const text = '{"a": 1, "a": 2}';
    expect(editJsonText(text, { a: 2 }, { a: 2, b: 1 }, LF, () => 'FALLBACK')).toBe('FALLBACK');
  });

  it('falls back when the text is not the JSON it claims to be', () => {
    expect(editJsonText('{"a": 1}', { a: 5 }, { a: 5, b: 1 }, LF, () => 'FALLBACK')).toBe('FALLBACK');
    expect(editJsonText('{"a": 1} x', { a: 1 }, { b: 1 }, LF, () => 'FALLBACK')).toBe('FALLBACK');
  });

  it('round trip: adding then removing gives the original bytes (random documents)', () => {
    let seed = 7;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const ws = (): string => [' ', '', '\n    ', '\t', '\n\n  '][rnd(5)] as string;
    const scalar = (): unknown => [1, 'a"b\\c', true, null, -2.5e3, 'é'][rnd(6)];
    const gen = (depth: number): [unknown, string] => {
      const k = depth > 2 ? 2 : rnd(3);
      if (k === 0) {
        const n = rnd(4);
        const v: Record<string, unknown> = {};
        const parts: string[] = [];
        for (let i = 0; i < n; i++) {
          const [cv, ct] = gen(depth + 1);
          v[`k${i}`] = cv;
          parts.push(`${ws()}"k${i}"${ws()}:${ws()}${ct}${ws()}`);
        }
        return [v, `{${parts.join(',') || ws()}}`];
      }
      if (k === 1) {
        const n = rnd(4);
        const v: unknown[] = [];
        const parts: string[] = [];
        for (let i = 0; i < n; i++) {
          const [cv, ct] = gen(depth + 1);
          v.push(cv);
          parts.push(`${ws()}${ct}${ws()}`);
        }
        return [v, `[${parts.join(',') || ws()}]`];
      }
      const s = scalar();
      return [s, JSON.stringify(s)];
    };
    for (let round = 0; round < 300; round++) {
      const [v, inner] = gen(1);
      const text = `{${ws()}"user"${ws()}:${ws()}${inner}${ws()}}${ws()}`;
      const before = { user: v };
      const withOurs = { user: v, hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/hooks/x' }] }] } };
      const added = editJsonText(text, before, withOurs, LF, () => 'FALLBACK');
      expect(added).not.toBe('FALLBACK');
      expect(added.startsWith(text.slice(0, text.lastIndexOf('}')).trimEnd())).toBe(true);
      const removed = editJsonText(added, withOurs, before, LF, () => 'FALLBACK');
      expect(removed).toBe(text);
    }
  });
});
