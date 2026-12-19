import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../../../../src/renderer/src/ui/components/Markdown';
import { isKnownCode, localizeError, parseError } from '../../../../src/renderer/src/ui/lib/errors';
import { diffLines, diffStats, hunkHeader, splitLines, toHunks, unifiedDiff, type DiffOp } from '../../../../src/renderer/src/ui/lib/lineDiff';
import { inlineText, parseInline, parseMarkdown } from '../../../../src/renderer/src/ui/lib/markdownLite';
import { otherHooksPaths, prettyPath, resumeCommand, shellQuote } from '../../../../src/renderer/src/ui/lib/platform';
import { latestError } from '../../../../src/renderer/src/ui/lib/timeline';
import { zhCN } from '../../../../src/renderer/src/i18n/zh-CN';

/** Re-apply ops to the old text: must give the new text. */
function apply(ops: DiffOp[]): { before: string[]; after: string[] } {
  return {
    before: ops.filter((o) => o.type !== 'add').map((o) => o.text),
    after: ops.filter((o) => o.type !== 'del').map((o) => o.text)
  };
}

describe('lineDiff', () => {
  it('splitLines handles trailing newline, CRLF and empty input', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\r\nb')).toEqual(['a', 'b']);
    expect(splitLines('a\n\n')).toEqual(['a', '']);
  });

  it('identical texts produce only equal ops and no hunks', () => {
    const ops = diffLines('a\nb\nc\n', 'a\nb\nc\n');
    expect(ops.every((o) => o.type === 'equal')).toBe(true);
    expect(toHunks(ops)).toEqual([]);
    expect(unifiedDiff('x\n', 'x\n')).toBe('');
  });

  it('ops reconstruct both sides and carry 1-based line numbers', () => {
    const before = 'one\ntwo\nthree\nfour\nfive\n';
    const after = 'zero\none\n2\nthree\nfive\nsix\n';
    const ops = diffLines(before, after);
    const r = apply(ops);
    expect(r.before).toEqual(splitLines(before));
    expect(r.after).toEqual(splitLines(after));
    for (const o of ops) {
      if (o.type !== 'add') expect(splitLines(before)[(o.oldLine ?? 0) - 1]).toBe(o.text);
      if (o.type !== 'del') expect(splitLines(after)[(o.newLine ?? 0) - 1]).toBe(o.text);
    }
    expect(diffStats(ops)).toEqual({ added: 3, removed: 2 });
  });

  it('is minimal for a single changed line', () => {
    const ops = diffLines('a\nb\nc\n', 'a\nB\nc\n');
    expect(ops.map((o) => `${o.type}:${o.text}`)).toEqual(['equal:a', 'del:b', 'add:B', 'equal:c']);
  });

  it('creating a file: all adds, hunk starts at 0 on the old side', () => {
    const ops = diffLines('', '{\n  "hooks": {}\n}\n');
    expect(ops.every((o) => o.type === 'add')).toBe(true);
    const [h] = toHunks(ops);
    expect(h && hunkHeader(h)).toBe('@@ -0,0 +1,3 @@');
  });

  it('groups distant changes into separate hunks with context', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const changed = lines.slice();
    changed[2] = 'LINE 3';
    changed[25] = 'LINE 26';
    const hunks = toHunks(diffLines(lines.join('\n'), changed.join('\n')), 3);
    expect(hunks).toHaveLength(2);
    expect(hunkHeader(hunks[0]!)).toBe('@@ -1,6 +1,6 @@');
    expect(hunkHeader(hunks[1]!)).toBe('@@ -23,7 +23,7 @@');
    // close changes merge into one hunk
    const near = lines.slice();
    near[10] = 'X';
    near[14] = 'Y';
    expect(toHunks(diffLines(lines.join('\n'), near.join('\n')), 3)).toHaveLength(1);
  });

  it('unifiedDiff output', () => {
    const out = unifiedDiff('a\nb\nc\n', 'a\nc\nd\n', { fromFile: 'settings.json', toFile: 'settings.json (new)' });
    expect(out).toBe(['--- settings.json', '+++ settings.json (new)', '@@ -1,3 +1,3 @@', ' a', '-b', ' c', '+d', ''].join('\n'));
  });

  it('degrades gracefully on huge inputs', () => {
    const a = Array.from({ length: 2500 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 2500 }, (_, i) => `b${i}`).join('\n');
    const ops = diffLines(a, b);
    expect(diffStats(ops)).toEqual({ added: 2500, removed: 2500 });
  });
});

describe('markdown-lite', () => {
  it('parses inline code, bold, italic and keeps unclosed markers literal', () => {
    const nodes = parseInline('use `npm test` and **bold _it_** or *em* but 2 * 3 and **open');
    expect(nodes.map((n) => n.type)).toContain('code');
    expect(nodes.map((n) => n.type)).toContain('bold');
    expect(nodes.map((n) => n.type)).toContain('italic');
    expect(inlineText(nodes)).toBe('use npm test and bold it or em but 2 * 3 and **open');
  });

  it('does not italicize snake_case identifiers', () => {
    const nodes = parseInline('call my_long_name now');
    expect(nodes).toEqual([{ type: 'text', text: 'call my_long_name now' }]);
  });

  it('parses blocks: heading, list, code fence, quote, paragraph', () => {
    const blocks = parseMarkdown('# Title\n\n- a\n- b\n\n1. one\n2. two\n\n```ts\nconst x = 1;\n```\n> quoted\n\nplain\ntext');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'list', 'list', 'code', 'quote', 'paragraph']);
    const code = blocks[3];
    expect(code?.type === 'code' && code.lang).toBe('ts');
    expect(code?.type === 'code' && code.text).toBe('const x = 1;');
    const ordered = blocks[2];
    expect(ordered?.type === 'list' && ordered.ordered).toBe(true);
  });

  it('never renders agent text as HTML', () => {
    const evil =
      '<img src=x onerror="alert(1)"> **<script>alert(2)</script>** `<b>code</b>`\n\n```html\n<iframe src="javascript:alert(3)"></iframe>\n```\n- <a href="javascript:alert(4)">x</a>';
    const html = renderToStaticMarkup(createElement(Markdown, { text: evil }));
    expect(html).not.toMatch(/<img|<script|<iframe|<a\s|<b>/i);
    expect(html).toContain('&lt;img src=x onerror=');
    expect(html).toContain('&lt;script&gt;alert(2)&lt;/script&gt;');
    expect(html).toContain('&lt;iframe');
    expect(html).toContain('<strong>');
    expect(html).toContain('<code>');
  });

  it('renders newlines inside paragraphs as <br>', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: 'line one\nline two' }));
    expect(html).toContain('<br/>');
  });
});

describe('errors', () => {
  it('parses code prefixes from rejected IPC promises', () => {
    expect(parseError(new Error('NOT_FOUND: no such staff member'))).toEqual({ code: 'NOT_FOUND', detail: 'no such staff member' });
    expect(parseError('Error: CWD_INVALID: /nope')).toEqual({ code: 'CWD_INVALID', detail: '/nope' });
    expect(parseError(new Error('plain failure')).code).toBeNull();
    expect(isKnownCode('BUSY')).toBe(true);
    expect(isKnownCode('WHATEVER')).toBe(false);
  });

  it('localizes known codes and keeps unknown messages', () => {
    expect(localizeError(new Error('CWD_INVALID: x'), 'zh-CN')).toBe(zhCN['error.CWD_INVALID']);
    for (const code of ['CWD_INVALID', 'NOT_FOUND', 'BUSY'] as const) {
      expect(localizeError(new Error(`${code}: detail`), 'en').length).toBeGreaterThan(0);
    }
    expect(localizeError(new Error('disk full'), 'en')).toContain('disk full');
  });

  it('explains CLI_TOO_OLD with the required version in both languages', () => {
    expect(parseError(new Error('CLI_TOO_OLD:2.1.75'))).toEqual({ code: 'CLI_TOO_OLD', detail: '2.1.75' });
    expect(localizeError(new Error('CLI_TOO_OLD:2.1.75'), 'zh-CN')).toBe('精准模式需要 Claude Code ≥ 2.1.75，请先运行 `claude update`。');
    expect(localizeError(new Error('CLI_TOO_OLD:2.1.75'), 'en')).toBe('Precise mode needs Claude Code ≥ 2.1.75. Run `claude update` first.');
  });
});

describe('platform helpers', () => {
  it('builds resume commands with safe quoting', () => {
    const a = { sessionId: 'abc-123', project: { key: 'k', cwd: "/Users/mia/it's here", name: 'x' } };
    expect(resumeCommand(a, 'darwin')).toBe(`cd '/Users/mia/it'\\''s here' && claude --resume abc-123`);
    expect(resumeCommand({ ...a, project: { ...a.project, cwd: 'C:\\code\\app' } }, 'win32')).toBe("Set-Location -LiteralPath 'C:\\code\\app'; claude --resume abc-123");
    expect(resumeCommand({ ...a, project: { ...a.project, cwd: "C:\\Bob's code" } }, 'win32')).toBe(
      "Set-Location -LiteralPath 'C:\\Bob''s code'; claude --resume abc-123"
    );
    expect(shellQuote('/plain/path', 'linux')).toBe("'/plain/path'");
  });

  it('otherHooksPaths: the other settings files with office hooks, shortened like settingsPath, once each', () => {
    expect(otherHooksPaths(undefined)).toEqual([]);
    expect(otherHooksPaths({ settingsPath: '/Users/mia/.claude-work/settings.json' })).toEqual([]);
    expect(
      otherHooksPaths({
        settingsPath: '/Users/mia/.claude-work/settings.json',
        otherSettingsPaths: ['/Users/mia/.claude/settings.json', '/Users/mia/.claude/settings.json', '/Users/mia/.claude-work/settings.json', '']
      })
    ).toEqual([{ path: '/Users/mia/.claude/settings.json', display: '~/.claude/settings.json' }]);
    expect(otherHooksPaths({ settingsPath: 'C:\\Users\\mia\\w\\settings.json', otherSettingsPaths: ['C:\\Users\\mia\\.claude\\settings.json'] })[0]!.display).toBe(
      '~\\.claude\\settings.json'
    );
  });

  it('prettyPath shortens home directories', () => {
    expect(prettyPath('/Users/mia/code/app')).toBe('~/code/app');
    expect(prettyPath('/home/dev/x')).toBe('~/x');
    expect(prettyPath('/opt/tool')).toBe('/opt/tool');
  });
});

describe('latestError', () => {
  it('picks the newest error entry or failed tool call', () => {
    expect(latestError(null)).toBeUndefined();
    expect(
      latestError([
        { id: '1', at: 1, kind: 'error', text: 'old' },
        { id: '2', at: 3, kind: 'tool', text: 'Bash failed', tool: { id: 't', name: 'Bash', activity: 'running', summary: 'x', startedAt: 3, isError: true } },
        { id: '3', at: 2, kind: 'error', text: 'middle' },
        { id: '4', at: 4, kind: 'text', text: 'not an error' }
      ])
    ).toBe('Bash failed');
  });
});

describe('heartbeatMs (the widget and the board beat to the main process)', () => {
  it('the default, unless an E2E page asks for a shorter one', async () => {
    const { heartbeatMs } = await import('../../../../src/renderer/src/ui/lib/heartbeat');
    const { RENDERER_HEARTBEAT_MS } = await import('@shared/ipc');
    expect(heartbeatMs('?e2e=1&hb=300', true)).toBe(300);
    expect(heartbeatMs('?hb=300', false)).toBe(RENDERER_HEARTBEAT_MS);
    expect(heartbeatMs('?e2e=1&hb=1', true)).toBe(RENDERER_HEARTBEAT_MS);
    expect(heartbeatMs('', true)).toBe(RENDERER_HEARTBEAT_MS);
    // well inside the main process's limit (several beats)
    expect(RENDERER_HEARTBEAT_MS).toBeLessThanOrEqual(10_000);
  });
});
