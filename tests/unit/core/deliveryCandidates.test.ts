/**
 * (WP10) Candidate paths of a finished turn (docs/OFFICE.md §2.4): write tools, shell commands,
 * the final reply. Pure string work; synthetic data only.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_CANDIDATES,
  collectCandidates,
  isDocumentPath,
  replyPaths,
  shellCommandPaths,
  tokenizeShell,
  writeToolPath,
  type DeliveryCandidate
} from '../../../src/main/core/delivery/candidates';

describe('writeToolPath (source 1)', () => {
  it('takes the target of Edit / Write / MultiEdit / NotebookEdit, whatever its type', () => {
    expect(writeToolPath('Write', { file_path: '/work/demo-finance/报表.md' })).toBe('/work/demo-finance/报表.md');
    expect(writeToolPath('Edit', { file_path: 'src/app.ts' })).toBe('src/app.ts');
    expect(writeToolPath('MultiEdit', { file_path: 'C:\\w\\a.ts' })).toBe('C:\\w\\a.ts');
    expect(writeToolPath('NotebookEdit', { notebook_path: '/w/n.ipynb' })).toBe('/w/n.ipynb');
  });
  it('ignores other tools and malformed input', () => {
    expect(writeToolPath('Read', { file_path: '/w/a.md' })).toBeUndefined();
    expect(writeToolPath('Bash', { command: 'ls' })).toBeUndefined();
    expect(writeToolPath('Write', null)).toBeUndefined();
    expect(writeToolPath('Write', { file_path: 42 })).toBeUndefined();
    expect(writeToolPath('Write', { file_path: '   ' })).toBeUndefined();
  });
});

describe('isDocumentPath', () => {
  it('accepts sheets, docs, slides and images; rejects code, no extension and URLs', () => {
    for (const p of ['a.xlsx', 'b.CSV', 'c.docx', 'd.md', 'e.pdf', 'f.pptx', 'g.png', '目录/报表.xlsx']) expect(isDocumentPath(p), p).toBe(true);
    for (const p of ['a.ts', 'gen.py', 'Makefile', 'run.sh', 'https://example.com/a.pdf', '']) expect(isDocumentPath(p), p).toBe(false);
    expect(isDocumentPath('file:///work/a.pdf')).toBe(true);
  });
});

describe('tokenizeShell', () => {
  it('keeps quoted words whole and marks words needing expansion', () => {
    const t = tokenizeShell(`python gen.py --out "12月 对账表.xlsx" > '汇总.csv' && cp $SRC x.csv`);
    const words = t.filter((x) => !x.op).map((x) => x.text);
    expect(words).toEqual(['python', 'gen.py', '--out', '12月 对账表.xlsx', '汇总.csv', 'cp', '$SRC', 'x.csv']);
    expect(t.find((x) => x.text === '$SRC')?.unsafe).toBe(true);
    expect(t.filter((x) => x.op).map((x) => x.text)).toEqual(['>', '&&']);
  });
  it('attaches heredoc bodies to their operator', () => {
    const t = tokenizeShell(`cat > notes.md << 'EOF'\n# Title\nsee old.pdf\nEOF\necho done`);
    const here = t.find((x) => x.text === '<<');
    expect(here?.heredoc).toBe('# Title\nsee old.pdf');
    expect(t.filter((x) => !x.op).map((x) => x.text)).toEqual(['cat', 'notes.md', 'echo', 'done']);
  });
});

describe('shellCommandPaths (source 2)', () => {
  it('option values, = values, redirections and positional arguments', () => {
    expect(shellCommandPaths('python gen.py --out 报表.xlsx')).toEqual(['报表.xlsx']);
    expect(shellCommandPaths('python gen.py --out=out/报表.xlsx -o summary.pdf')).toEqual(['out/报表.xlsx', 'summary.pdf']);
    expect(shellCommandPaths('node build.js > 汇总.csv 2>/dev/null')).toEqual(['汇总.csv']);
    expect(shellCommandPaths('echo row >> log.md; pandoc in.md -o "final report.docx"')).toEqual(['log.md', 'in.md', 'final report.docx']);
    expect(shellCommandPaths('OUT=chart.png python plot.py')).toEqual(['chart.png']);
    expect(shellCommandPaths('soffice --convert-to pdf deck.pptx')).toEqual(['deck.pptx']);
  });
  it('never expands: variables, globs, ~user, command substitution are skipped', () => {
    expect(shellCommandPaths('python gen.py --out $OUT/报表.xlsx')).toEqual([]);
    expect(shellCommandPaths('cp *.xlsx backup/')).toEqual([]);
    expect(shellCommandPaths('cp ~bob/a.xlsx .')).toEqual([]);
    expect(shellCommandPaths('python gen.py --out "$(date).csv"')).toEqual([]);
    expect(shellCommandPaths('python gen.py --out "`date`.csv"')).toEqual([]);
  });
  it('code and unknown extensions are not candidates; ~/ paths are kept as written', () => {
    expect(shellCommandPaths('python make_report.py data.json')).toEqual([]);
    expect(shellCommandPaths('cp a.ts b.ts && ./run.sh')).toEqual([]);
    expect(shellCommandPaths('cp report.pdf ~/Desktop/report.pdf')).toEqual(['report.pdf', '~/Desktop/report.pdf']);
  });
  it('string literals of an inline script or a heredoc body', () => {
    expect(shellCommandPaths(`python -c "import pandas as pd; pd.DataFrame().to_excel('月报.xlsx')"`)).toEqual(['月报.xlsx']);
    const heredoc = `python3 << 'EOF'\nimport openpyxl\nwb = openpyxl.Workbook()\nwb.save("out/对账.xlsx")\nEOF`;
    expect(shellCommandPaths(heredoc)).toEqual(['out/对账.xlsx']);
    // a heredoc written into a file: the target counts, words of the body do not
    expect(shellCommandPaths(`cat > notes.md <<EOF\nsee old.pdf for details\nEOF`)).toEqual(['notes.md']);
  });
  it('2>&1 is a descriptor, URLs are not files, comments are ignored', () => {
    expect(shellCommandPaths('make 2>&1 | tee build.txt')).toEqual(['build.txt']);
    expect(shellCommandPaths('curl -o page.pdf https://example.com/x.pdf')).toEqual(['page.pdf']);
    expect(shellCommandPaths('ls # old.xlsx')).toEqual([]);
  });
  it('empty / non-string input', () => {
    expect(shellCommandPaths('')).toEqual([]);
    expect(shellCommandPaths(undefined as unknown as string)).toEqual([]);
  });
});

describe('replyPaths (source 3)', () => {
  it('backticks, markdown links and bare paths', () => {
    const text = [
      '已完成，生成了 `out/12月对账表.xlsx`。',
      '详见 [说明](docs/说明.docx) 和 /work/demo-finance/图表.png',
      'Also see report.md:12 and https://example.com/a.pdf'
    ].join('\n');
    expect(replyPaths(text)).toEqual(['docs/说明.docx', 'out/12月对账表.xlsx', '/work/demo-finance/图表.png', 'report.md']);
  });
  it('a bare name glued to Chinese prose also yields its suffixes (only clues)', () => {
    const got = replyPaths('已生成报表.xlsx，请查看。');
    expect(got[0]).toBe('已生成报表.xlsx');
    expect(got).toContain('报表.xlsx');
  });
  it('a path glued to Chinese prose starts at its first path character', () => {
    expect(replyPaths('保存到/work/demo-finance/汇总.csv。')).toEqual(['保存到/work/demo-finance/汇总.csv', '/work/demo-finance/汇总.csv']);
  });
  it('ignores code files, fenced code blocks and plain prose', () => {
    expect(replyPaths('Edited `src/app.ts` and ran tests.')).toEqual([]);
    expect(replyPaths('```\nwb.save("x.xlsx")\n```\nDone.')).toEqual([]);
    expect(replyPaths('All good. Version 1.2 released.')).toEqual([]);
    expect(replyPaths('')).toEqual([]);
  });
  it('trailing sentence punctuation and file:// links', () => {
    expect(replyPaths('Wrote summary.pdf.')).toEqual(['summary.pdf']);
    expect(replyPaths('[open](file:///work/a%20b.pdf)')).toEqual(['/work/a b.pdf']);
  });
});

describe('collectCandidates', () => {
  it('document kinds first, then strongest source, then newest; one entry per path; at most 50', () => {
    const c = (path: string, source: 1 | 2 | 3, at: number): DeliveryCandidate => ({ path, source, at });
    const got = collectCandidates([[c('a.md', 3, 5), c('b.xlsx', 3, 6)], [c('a.md', 1, 1), c('c.ts', 1, 2)], [c('d.csv', 2, 9)]]);
    expect(got.map((x) => [x.path, x.source])).toEqual([
      ['d.csv', 2],
      ['b.xlsx', 3],
      ['a.md', 1],
      ['c.ts', 1]
    ]);
    const many = Array.from({ length: 80 }, (_, i) => c(`f${i}.md`, 3, i));
    expect(collectCandidates([many])).toHaveLength(MAX_CANDIDATES);
  });

  it('(WP10) 60 edited source files never crowd out the workbook a script generated', () => {
    const c = (path: string, source: 1 | 2 | 3, at: number): DeliveryCandidate => ({ path, source, at });
    const edits = Array.from({ length: 60 }, (_, i) => c(`src/m${i}.ts`, 1, 100 + i));
    const got = collectCandidates([edits, [c('out/报表.xlsx', 2, 1)], [c('notes.md', 3, 0)]]);
    expect(got).toHaveLength(MAX_CANDIDATES);
    expect(got.slice(0, 2).map((x) => x.path)).toEqual(['out/报表.xlsx', 'notes.md']);
    // within a kind: the strongest source, then the newest
    expect(got[2]?.path).toBe('src/m59.ts');
  });
});
