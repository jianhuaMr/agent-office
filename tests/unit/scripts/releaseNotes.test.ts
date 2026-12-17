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
});
