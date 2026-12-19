import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractSection, hasSection, listVersions, previewVersion } from '../../../scripts/release-notes.mjs';

const ROOT = join(__dirname, '..', '..', '..');

const SAMPLE = `# 更新日志

## v0.2.0 — 2027-01-02

### 新功能
- A

\`\`\`
## not a heading inside a fence
\`\`\`

### 开发记录
- abc1234 Something

## v0.1.10 — 2027-01-01

- ten

## v0.1.1 — 2026-12-30

- one

## v0.1.2

`;

describe('release-notes.mjs', () => {
  it('lists the versions in file order', () => {
    expect(listVersions(SAMPLE)).toEqual(['0.2.0', '0.1.10', '0.1.1', '0.1.2']);
  });

  it('extracts a section body without its heading, up to the next ## heading (fences respected)', () => {
    const s = extractSection(SAMPLE, '0.2.0') as string;
    expect(s.startsWith('### 新功能')).toBe(true);
    expect(s).toContain('## not a heading inside a fence');
    expect(s.trimEnd().endsWith('- abc1234 Something')).toBe(true);
    expect(s).not.toContain('v0.1.10');
  });

  it('matches the exact version (0.1.1 is not 0.1.10), with or without "v"', () => {
    expect(extractSection(SAMPLE, '0.1.1')).toBe('- one\n');
    expect(extractSection(SAMPLE, 'v0.1.10')).toBe('- ten\n');
  });

  it('missing or empty sections are absent', () => {
    expect(hasSection(SAMPLE, '0.3.0')).toBe(false);
    expect(hasSection(SAMPLE, '0.1.2')).toBe(false);
    expect(hasSection(SAMPLE, '')).toBe(false);
    expect(extractSection('## v1.0.0\r\n\r\n- crlf\r\n', '1.0.0')).toBe('- crlf\n');
  });

  it('the repository CHANGELOG has a section for package.json version and every published one', () => {
    const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
    const version = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
    expect(hasSection(changelog, version)).toBe(true);
    for (const v of ['0.1.0', '0.1.4']) expect(hasSection(changelog, v)).toBe(true);
    expect(listVersions(changelog)[0]).toBe(version);
  });

  it('CLI: check fails for a missing section, notes prints the body', () => {
    const script = join(ROOT, 'scripts', 'release-notes.mjs');
    expect(() => execFileSync(process.execPath, [script, 'check', '99.99.99'], { stdio: 'pipe' })).toThrow();
    const version = execFileSync(process.execPath, [script, 'version'], { encoding: 'utf8' }).trim();
    expect(execFileSync(process.execPath, [script, 'notes', version], { encoding: 'utf8' })).toContain('### 开发记录');
  });
});

describe('previewVersion (trial builds)', () => {
  it('is the next patch with -preview.<n>', () => {
    expect(previewVersion('0.2.0', 7)).toBe('0.2.1-preview.7');
    expect(previewVersion('v1.9.9', '12')).toBe('1.9.10-preview.12');
    expect(previewVersion('0.2.0-beta.1', 3)).toBe('0.2.1-preview.3');
  });
  it('refuses malformed input', () => {
    expect(previewVersion('0.2', 1)).toBeNull();
    expect(previewVersion('0.2.0', 0)).toBeNull();
    expect(previewVersion('0.2.0', 'x')).toBeNull();
  });

  it('uses a coming version (base) when given', () => {
    expect(previewVersion('0.2.1', 5, '0.3.0')).toBe('0.3.0-preview.5');
    expect(previewVersion('0.2.1', 5, 'v1.0.0')).toBe('1.0.0-preview.5');
    expect(previewVersion('0.2.1', 5, ' 0.2.2 ')).toBe('0.2.2-preview.5');
    expect(previewVersion('0.2.1-beta.1', 5, '0.2.2')).toBe('0.2.2-preview.5');
  });

  it('an empty or missing base keeps the next patch', () => {
    expect(previewVersion('0.2.1', 5, '')).toBe('0.2.2-preview.5');
    expect(previewVersion('0.2.1', 5, '  ')).toBe('0.2.2-preview.5');
    expect(previewVersion('0.2.1', 5, undefined)).toBe('0.2.2-preview.5');
  });

  it('refuses a base that is not a plain x.y.z newer than the version', () => {
    for (const base of ['0.2.1', '0.2.0', '0.1.9', 'v0.2.1', '0.3', '0.3.0-beta.1', '0.3.0+1', '01.0.0', 'x', '0.3.0.0']) {
      expect(previewVersion('0.2.1', 5, base), base).toBeNull();
    }
    expect(previewVersion('0.3.0-beta.1', 5, '0.3.0')).toBeNull();
  });

  it('sorts after the published version and before the coming release (semver)', () => {
    /** semver precedence for x.y.z[-pre] (enough for these cases) */
    const cmp = (a: string, b: string): number => {
      const [ca = '', pa] = a.split('-', 2);
      const [cb = '', pb] = b.split('-', 2);
      const na = ca.split('.').map(Number);
      const nb = cb.split('.').map(Number);
      for (let i = 0; i < 3; i++) if ((na[i] ?? 0) !== (nb[i] ?? 0)) return (na[i] ?? 0) - (nb[i] ?? 0);
      if (pa === undefined || pb === undefined) return pa === pb ? 0 : pa === undefined ? 1 : -1;
      return pa < pb ? -1 : pa > pb ? 1 : 0;
    };
    for (const [published, base] of [
      ['0.2.1', '0.3.0'],
      ['0.2.1', '0.2.2'],
      ['0.2.1', '1.0.0'],
      ['1.9.9', '1.10.0']
    ] as const) {
      const preview = previewVersion(published, 42, base);
      expect(preview).not.toBeNull();
      expect(cmp(published, preview ?? ''), `${published} < ${preview}`).toBeLessThan(0);
      expect(cmp(preview ?? '', base), `${preview} < ${base}`).toBeLessThan(0);
    }
  });

  it('CLI: preview takes an optional base and fails on a bad one', () => {
    const script = join(ROOT, 'scripts', 'release-notes.mjs');
    const out = (...a: string[]): string => execFileSync(process.execPath, [script, 'preview', ...a], { encoding: 'utf8' }).trim();
    expect(out('0.2.1', '7')).toBe('0.2.2-preview.7');
    expect(out('0.2.1', '7', '')).toBe('0.2.2-preview.7');
    expect(out('0.2.1', '7', '0.3.0')).toBe('0.3.0-preview.7');
    expect(() => execFileSync(process.execPath, [script, 'preview', '0.2.1', '7', '0.2.0'], { stdio: 'pipe' })).toThrow();
  });
});
