import { describe, expect, it } from 'vitest';
import {
  classify,
  escapeCommand,
  evaluate,
  findAddedSkips,
  findSelfFiles,
  findOverlaps,
  loadPolicy,
  matchGlob,
  reapproval,
  summaryMarkdown
} from '../../../scripts/pr-policy.mjs';

const policy = loadPolicy();
const APPROVED = policy.labels.approved;

describe('matchGlob', () => {
  it('`**` spans any number of segments, also none', () => {
    expect(matchGlob('.github/workflows/**', '.github/workflows/ci.yml')).toBe(true);
    expect(matchGlob('.github/workflows/**', '.github/workflows/sub/x.yml')).toBe(true);
    expect(matchGlob('src/**/x.ts', 'src/x.ts')).toBe(true);
    expect(matchGlob('src/**/x.ts', 'src/a/b/x.ts')).toBe(true);
    expect(matchGlob('.github/workflows/**', '.github/workflowsX/ci.yml')).toBe(false);
  });

  it('`*` stays within one segment', () => {
    expect(matchGlob('src/renderer/*.html', 'src/renderer/index.html')).toBe(true);
    expect(matchGlob('src/renderer/*.html', 'src/renderer/src/index.html')).toBe(false);
    expect(matchGlob('src/shared/*', 'src/shared/ipc.ts')).toBe(true);
    expect(matchGlob('src/shared/*', 'src/shared/sub/ipc.ts')).toBe(false);
  });

  it('dots and other characters are literal; exact paths match only themselves', () => {
    expect(matchGlob('package.json', 'package.json')).toBe(true);
    expect(matchGlob('package.json', 'packageXjson')).toBe(false);
    expect(matchGlob('package.json', 'sub/package.json')).toBe(false);
    expect(matchGlob('CLAUDE.md', './CLAUDE.md')).toBe(true);
  });
});

describe('classify against .github/approval-policy.json', () => {
  it('user data is class A', () => {
    expect(classify(['src/main/core/settingsStore.ts'], policy)).toEqual({
      aFiles: ['src/main/core/settingsStore.ts'],
      cFiles: []
    });
  });

  it('a hot stylesheet is class B and shared (C)', () => {
    expect(classify(['src/renderer/src/ui/app.css'], policy)).toEqual({ aFiles: [], cFiles: ['src/renderer/src/ui/app.css'] });
  });

  it('i18n strings are class B and shared (C)', () => {
    expect(classify(['src/renderer/src/i18n/en.ts'], policy)).toEqual({ aFiles: [], cFiles: ['src/renderer/src/i18n/en.ts'] });
  });

  it('CHANGELOG.md is shared (C) only', () => {
    expect(classify(['CHANGELOG.md'], policy)).toEqual({ aFiles: [], cFiles: ['CHANGELOG.md'] });
  });

  it('release, credentials, boundaries, rules and dependencies are class A', () => {
    const files = [
      '.github/workflows/release.yml',
      '.github/approval-policy.json',
      'scripts/pr-policy.mjs',
      'src/main/linkage/hooks/installer.ts',
      'src/preload/index.ts',
      'src/renderer/index.html',
      'src/main/core/staff/store.ts',
      'docs/APPROVALS.md',
      'package-lock.json'
    ];
    expect(classify(files, policy).aFiles).toEqual([...files].sort());
  });

  it('ordinary renderer, tests and design docs are class B, nothing shared', () => {
    expect(
      classify(['src/renderer/src/ui/components/Office.tsx', 'tests/unit/core/acks.test.ts', 'docs/DESIGN.md', 'README.md'], policy)
    ).toEqual({ aFiles: [], cFiles: [] });
  });

  it('a file renamed out of a class-A path still counts under its old name', () => {
    expect(classify([{ filename: 'src/main/core/other.ts', previous_filename: 'src/main/core/acks.ts' }], policy).aFiles).toEqual([
      'src/main/core/acks.ts'
    ]);
  });
});

describe('reapproval', () => {
  const label = '2026-01-02T00:00:00Z';
  it('needs the label again only for class-A paths first touched after it', () => {
    const commits = [
      { sha: '1', date: '2026-01-01T00:00:00Z', files: ['src/main/core/acks.ts', 'src/renderer/src/ui/app.css'] },
      { sha: '2', date: '2026-01-03T00:00:00Z', files: ['src/main/core/acks.ts'] },
      { sha: '3', date: '2026-01-04T00:00:00Z', files: ['src/main/ipc.ts', 'src/renderer/src/ui/app.css'] }
    ];
    expect(reapproval(commits, label, policy)).toEqual(['src/main/ipc.ts']);
  });

  it('a commit at the moment of the label counts as before it', () => {
    expect(reapproval([{ sha: '1', date: label, files: ['src/main/ipc.ts'] }], label, policy)).toEqual([]);
  });
});

describe('findAddedSkips', () => {
  const patch = (lines: string[]) => lines.join('\n');
  it('finds skipped and focused tests among added lines under tests/', () => {
    const files = [
      {
        filename: 'tests/unit/a.test.ts',
        patch: patch([
          '@@ -1,3 +1,8 @@',
          '+it.skip("x", () => {});',
          '+  test.only("y", () => {});',
          '+describe.skip("z", () => {});',
          '+test.describe.only("w", () => {});',
          '+  test.fixme("v", async () => {});',
          '+xit("u", () => {});',
          '-it.skip("removed", () => {});',
          ' it.only("context line", () => {});'
        ])
      }
    ];
    expect(findAddedSkips(files).map((s) => s.line)).toEqual([
      'it.skip("x", () => {});',
      'test.only("y", () => {});',
      'describe.skip("z", () => {});',
      'test.describe.only("w", () => {});',
      'test.fixme("v", async () => {});',
      'xit("u", () => {});'
    ]);
  });

  it('leaves conditional run-time skips, non-test code and files outside tests/ alone', () => {
    const files = [
      {
        filename: 'tests/unit/b.test.ts',
        patch: patch([
          '+describe.skipIf(!canRun)("posix only", () => {});',
          "+if (process.platform === 'win32') ctx.skip();",
          '+if (v.only && !name.includes(v.only)) continue;'
        ])
      },
      { filename: 'src/x.ts', patch: '+it.skip("not a test file", () => {});' }
    ];
    expect(findAddedSkips(files)).toEqual([]);
  });
});

describe('findOverlaps', () => {
  it('lists the other open PRs that change the same shared file', () => {
    expect(
      findOverlaps(['CHANGELOG.md', 'src/renderer/src/ui/app.css'], [
        { number: 7, files: ['src/renderer/src/ui/app.css'] },
        { number: 3, files: ['src/renderer/src/ui/app.css', 'README.md'] }
      ])
    ).toEqual([{ file: 'src/renderer/src/ui/app.css', prs: [3, 7] }]);
  });
});

describe('evaluate', () => {
  const f = (filename: string, patch = '') => ({ filename, patch });

  it('a draft never passes', () => {
    const v = evaluate({ draft: true, labels: [], files: [f('README.md')] }, policy);
    expect(v.errors).toHaveLength(1);
    expect(v.errors[0]).toContain('草稿');
  });

  it('class B with green checks passes; shared overlaps are warnings only', () => {
    const v = evaluate(
      { draft: false, labels: [], files: [f('src/renderer/src/ui/app.css')], otherPrs: [{ number: 9, files: ['src/renderer/src/ui/app.css'] }] },
      policy
    );
    expect(v.level).toBe('B');
    expect(v.errors).toEqual([]);
    expect(v.warnings).toHaveLength(1);
    expect(v.warnings[0]).toContain('#9');
  });

  it('class A without the label fails and names the files', () => {
    const v = evaluate({ draft: false, labels: [], files: [f('src/main/ipc.ts'), f('README.md')] }, policy);
    expect(v.level).toBe('A');
    expect(v.errors).toHaveLength(1);
    expect(v.errors[0]).toContain(APPROVED);
    expect(v.errors[0]).toContain('src/main/ipc.ts');
    expect(v.errors[0]).not.toContain('README.md');
  });

  it('class A with the label passes unless later commits reach new class-A paths', () => {
    const files = [f('src/main/ipc.ts'), f('src/main/core/acks.ts')];
    const commits = [
      { sha: '1', date: '2026-01-01T00:00:00Z', files: ['src/main/ipc.ts'] },
      { sha: '2', date: '2026-01-03T00:00:00Z', files: ['src/main/ipc.ts'] }
    ];
    const ok = evaluate({ draft: false, labels: [APPROVED], files: [f('src/main/ipc.ts')], commits, labelTime: '2026-01-02T00:00:00Z' }, policy);
    expect(ok.errors).toEqual([]);

    const later = [...commits, { sha: '3', date: '2026-01-04T00:00:00Z', files: ['src/main/core/acks.ts'] }];
    const v = evaluate({ draft: false, labels: [APPROVED], files, commits: later, labelTime: '2026-01-02T00:00:00Z' }, policy);
    expect(v.reapprove).toEqual(['src/main/core/acks.ts']);
    expect(v.errors).toHaveLength(1);
  });

  it('an added skip fails even in class B', () => {
    const v = evaluate({ draft: false, labels: [], files: [f('tests/unit/x.test.ts', '+it.only("x", () => {});')] }, policy);
    expect(v.level).toBe('B');
    expect(v.errors).toHaveLength(1);
  });

  it('the summary states the level, the class-A files and the result in Chinese', () => {
    const v = evaluate({ draft: false, labels: [], files: [f('src/main/core/settingsStore.ts')] }, policy);
    const md = summaryMarkdown(v, policy);
    expect(md).toContain('A 类');
    expect(md).toContain('`src/main/core/settingsStore.ts`（用户数据与迁移）');
    expect(md).toContain('不通过');
  });
});

describe('changes to the approval check itself', () => {
  const f = (filename: string, patch = '') => ({ filename, patch });

  it('finds the workflow, the script and the policy file, also under an old name', () => {
    expect(
      findSelfFiles([
        f('.github/workflows/pr-policy.yml'),
        f('./scripts/pr-policy.mjs'),
        { filename: 'x.json', previous_filename: '.github/approval-policy.json' },
        f('.github/workflows/ci.yml'),
        f('README.md')
      ])
    ).toEqual(['.github/approval-policy.json', '.github/workflows/pr-policy.yml', 'scripts/pr-policy.mjs']);
  });

  it('without the label: fails and says explicitly that the PR changes the check itself', () => {
    const v = evaluate({ draft: false, labels: [], files: [f('.github/workflows/pr-policy.yml')] }, policy);
    expect(v.level).toBe('A');
    expect(v.selfFiles).toEqual(['.github/workflows/pr-policy.yml']);
    expect(v.errors.some((e) => e.includes('本 PR 修改了审批检查本身') && e.includes(APPROVED))).toBe(true);
    const md = summaryMarkdown(v, policy);
    expect(md).toContain('本 PR 修改了审批检查本身');
    expect(md).toContain('不通过');
  });

  it('with the label: passes, and still says so in the summary and a warning', () => {
    const v = evaluate({ draft: false, labels: [APPROVED], files: [f('scripts/pr-policy.mjs')] }, policy);
    expect(v.errors).toEqual([]);
    expect(v.warnings.some((w) => w.includes('本 PR 修改了审批检查本身'))).toBe(true);
    expect(summaryMarkdown(v, policy)).toContain('本 PR 修改了审批检查本身');
  });

  it('other workflows are class A but not the check itself', () => {
    const v = evaluate({ draft: false, labels: [], files: [f('.github/workflows/ci.yml')] }, policy);
    expect(v.selfFiles).toEqual([]);
    expect(v.errors).toHaveLength(1);
    expect(v.errors[0]).not.toContain('审批检查本身');
  });
});

describe('escapeCommand', () => {
  it('keeps text from the PR on one line of one workflow command', () => {
    expect(escapeCommand('a%b\r\n::error::x')).toBe('a%25b%0D%0A::error::x');
  });
});
