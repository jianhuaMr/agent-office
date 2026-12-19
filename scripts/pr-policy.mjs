#!/usr/bin/env node
/**
 * PR approval policy check (docs/APPROVALS.md). Used by .github/workflows/pr-policy.yml.
 *
 *   node scripts/pr-policy.mjs        (in GitHub Actions, on a pull_request event)
 *
 * Reads the paths and label names from .github/approval-policy.json and the pull request from the
 * GitHub REST API (GITHUB_TOKEN, read-only). The run fails when:
 *   - the PR is a draft;
 *   - the PR adds a skipped / focused test (`it.skip(`, `test.only(`, `describe.skip`, `test.fixme`,
 *     `xit(` ...) under tests/;
 *   - the PR changes a class-A path and does not carry the label `人工已批`;
 *   - it carries the label, but commits made after the label was (last) added touch class-A paths
 *     that no commit before the label touched: those need the label again.
 * A PR that changes the approval check itself (POLICY_SELF_FILES) is class A anyway; the summary and
 * the error say so explicitly, because under `pull_request` the workflow file that runs this check
 * comes from the PR.
 * A class-C (shared) path that another open PR also changes is a warning only.
 * The result is written to the job summary ($GITHUB_STEP_SUMMARY) in Chinese.
 *
 * Runs under `pull_request` with only the base commit checked out: this script and the policy file
 * come from the base branch, and nothing from the PR is imported or executed by it. The PR (files,
 * patches, commits, labels) is only read as data through the REST API. The workflow file itself
 * comes from the PR, which is why changes to the check are called out (POLICY_SELF_FILES).
 *
 * Everything that decides is a pure, exported function (unit-tested in
 * tests/unit/scripts/prPolicy.test.ts); only main() does I/O. Node built-ins only.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const POLICY_FILE = join(root, '.github', 'approval-policy.json');

/**
 * The files that make up the approval check. Fixed here rather than in the policy file, so that the
 * rule does not depend on anything the PR can change in the workflow.
 */
export const POLICY_SELF_FILES = ['.github/workflows/pr-policy.yml', 'scripts/pr-policy.mjs', '.github/approval-policy.json'];

/**
 * @typedef {{ group: string, paths: string[] }} PathGroup
 * @typedef {{ labels: { approved: string, product: string }, a: PathGroup[], c: PathGroup[] }} Policy
 * @typedef {{ filename: string, previous_filename?: string, patch?: string }} PrFile
 * @typedef {{ sha: string, date: string, files: string[] }} PrCommit
 * @typedef {{ number: number, files: string[] }} OtherPr
 * @typedef {{ file: string, line: string }} AddedSkip
 * @typedef {{ file: string, prs: number[] }} Overlap
 * @typedef {{
 *   draft: boolean,
 *   labels: string[],
 *   files: PrFile[],
 *   commits?: PrCommit[],
 *   labelTime?: string | null,
 *   otherPrs?: OtherPr[]
 * }} PrFacts
 * @typedef {{
 *   level: 'A' | 'B',
 *   aFiles: string[],
 *   cFiles: string[],
 *   approved: boolean,
 *   product: boolean,
 *   reapprove: string[],
 *   selfFiles: string[],
 *   skips: AddedSkip[],
 *   overlaps: Overlap[],
 *   errors: string[],
 *   warnings: string[]
 * }} Verdict
 */

/** @param {string} s */
const escapeRe = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/**
 * A glob as an anchored RegExp. `**` matches any number of path segments (also none), `*` any
 * characters within one segment, `?` one character within a segment. Paths use `/`.
 * @param {string} glob
 * @returns {RegExp}
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; ) {
    if (glob.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 3;
    } else if (glob.startsWith('/**', i) && i + 3 === glob.length) {
      re += '/.*';
      i += 3;
    } else if (glob.startsWith('**', i)) {
      re += '.*';
      i += 2;
    } else {
      const ch = glob[i] ?? '';
      re += ch === '*' ? '[^/]*' : ch === '?' ? '[^/]' : escapeRe(ch);
      i += 1;
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * @param {string} glob
 * @param {string} path
 * @returns {boolean}
 */
export function matchGlob(glob, path) {
  return globToRegExp(glob).test(path.replace(/\\/g, '/').replace(/^\.\//, ''));
}

/**
 * @param {PathGroup[]} groups
 * @param {string} path
 * @returns {string[]}  the names of the groups whose globs match the path
 */
export function groupsOf(groups, path) {
  return groups.filter((g) => g.paths.some((p) => matchGlob(p, path))).map((g) => g.group);
}

/** @param {string} [file] @returns {Policy} */
export function loadPolicy(file = POLICY_FILE) {
  return /** @type {Policy} */ (JSON.parse(readFileSync(file, 'utf8')));
}

/**
 * The class-A and class-C files among the changed files (a renamed file counts under both its old
 * and its new name). Every file that is not class A is class B; class C is orthogonal to A / B.
 * @param {Array<string | PrFile>} files
 * @param {Policy} policy
 * @returns {{ aFiles: string[], cFiles: string[] }}  sorted, without duplicates
 */
export function classify(files, policy) {
  /** @type {Set<string>} */
  const a = new Set();
  /** @type {Set<string>} */
  const c = new Set();
  for (const f of files) {
    const names = typeof f === 'string' ? [f] : [f.filename, f.previous_filename ?? ''];
    for (const name of names) {
      if (!name) continue;
      if (groupsOf(policy.a, name).length) a.add(name);
      if (groupsOf(policy.c, name).length) c.add(name);
    }
  }
  return { aFiles: [...a].sort(), cFiles: [...c].sort() };
}

/**
 * The class-A files that need the label again: touched by a commit made after the label was (last)
 * added and not touched by any commit before it. Commit dates are the committer dates; a commit at
 * the very moment of the label counts as before it.
 * @param {PrCommit[]} commits
 * @param {string} labelTime  ISO time of the latest `labeled` event
 * @param {Policy} policy
 * @returns {string[]}  sorted
 */
export function reapproval(commits, labelTime, policy) {
  const t = Date.parse(labelTime);
  /** @type {Set<string>} */
  const before = new Set();
  /** @type {Set<string>} */
  const after = new Set();
  for (const commit of commits) {
    const { aFiles } = classify(commit.files, policy);
    const target = Date.parse(commit.date) > t ? after : before;
    for (const f of aFiles) target.add(f);
  }
  return [...after].filter((f) => !before.has(f)).sort();
}

// a test turned off or focused: it.skip( / test.only( / describe.skip / test.describe.only( /
// test.fixme / xit( / xdescribe( / xtest(. Conditional skips at run time (`ctx.skip()`,
// `describe.skipIf(cond)`) are not matched: they keep the test running where it can run.
const SKIP_RE =
  /\b(?:it|test|describe|suite|bench)(?:\.\w+)*\.(?:skip|only)\b|\b(?:it|test|describe)(?:\.\w+)*\.fixme\b|\bx(?:it|test|describe)\s*\(/;

/**
 * Lines a PR adds under tests/ that skip or focus a test (from the files' `patch`).
 * @param {PrFile[]} files
 * @returns {AddedSkip[]}
 */
export function findAddedSkips(files) {
  /** @type {AddedSkip[]} */
  const out = [];
  for (const f of files) {
    if (!f.filename.startsWith('tests/') || !f.patch) continue;
    for (const line of f.patch.split('\n')) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const text = line.slice(1);
      if (SKIP_RE.test(text)) out.push({ file: f.filename, line: text.trim() });
    }
  }
  return out;
}

/**
 * The changed files (old or new name) that belong to the approval check itself.
 * @param {Array<string | PrFile>} files
 * @returns {string[]}  sorted, without duplicates
 */
export function findSelfFiles(files) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const f of files) {
    const names = typeof f === 'string' ? [f] : [f.filename, f.previous_filename ?? ''];
    for (const name of names) {
      const n = name.replace(/\\/g, '/').replace(/^\.\//, '');
      if (POLICY_SELF_FILES.includes(n)) out.add(n);
    }
  }
  return [...out].sort();
}

/**
 * The class-C files of this PR that other open PRs also change.
 * @param {string[]} cFiles
 * @param {OtherPr[]} others
 * @returns {Overlap[]}
 */
export function findOverlaps(cFiles, others) {
  /** @type {Overlap[]} */
  const out = [];
  for (const file of cFiles) {
    const prs = others.filter((o) => o.files.includes(file)).map((o) => o.number).sort((x, y) => x - y);
    if (prs.length) out.push({ file, prs });
  }
  return out;
}

/**
 * The whole decision for one PR (pure).
 * @param {PrFacts} pr
 * @param {Policy} policy
 * @returns {Verdict}
 */
export function evaluate(pr, policy) {
  const { aFiles, cFiles } = classify(pr.files, policy);
  const approved = pr.labels.includes(policy.labels.approved);
  const product = pr.labels.includes(policy.labels.product);
  const skips = findAddedSkips(pr.files);
  const selfFiles = findSelfFiles(pr.files);
  const overlaps = findOverlaps(cFiles, pr.otherPrs ?? []);
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {string[]} */
  let reapprove = [];

  if (pr.draft) errors.push('草稿不能合并，先标记为可评审（Ready for review）。');
  if (skips.length) {
    errors.push(
      `不能用跳过或只跑部分测试的办法让检查变绿，请去掉：${skips.map((s) => `${s.file}: ${s.line}`).join('；')}`
    );
  }
  if (aFiles.length && !approved) {
    errors.push(`改动了必须人工审批的路径（A 类），需要维护者读过风险卡后加标签「${policy.labels.approved}」：${aFiles.join('、')}`);
  }
  if (selfFiles.length && !approved) {
    errors.push(
      `本 PR 修改了审批检查本身（${selfFiles.join('、')}）。这次运行的工作流文件取自 PR，检查结果不能单独作为依据，必须由维护者读过风险卡后加标签「${policy.labels.approved}」。`
    );
  }
  if (selfFiles.length && approved) {
    warnings.push(`本 PR 修改了审批检查本身（${selfFiles.join('、')}），已由维护者加标签「${policy.labels.approved}」批准。`);
  }
  if (aFiles.length && approved && pr.labelTime) {
    const current = new Set(aFiles);
    reapprove = reapproval(pr.commits ?? [], pr.labelTime, policy).filter((f) => current.has(f));
    if (reapprove.length) {
      errors.push(
        `加了「${policy.labels.approved}」之后的提交改动了批准时没有改过的 A 类路径，需要维护者重新批准（去掉标签再加上）：${reapprove.join('、')}`
      );
    }
  }
  for (const o of overlaps) {
    warnings.push(`共享路径 ${o.file} 也在其他进行中的 PR 里改动：${o.prs.map((n) => `#${n}`).join('、')}。按 docs/APPROVALS.md 排队合并。`);
  }
  return { level: aFiles.length || selfFiles.length ? 'A' : 'B', aFiles, cFiles, approved, product, reapprove, selfFiles, skips, overlaps, errors, warnings };
}

/**
 * The job summary (Markdown, Chinese).
 * @param {Verdict} v
 * @param {Policy} policy
 * @returns {string}
 */
export function summaryMarkdown(v, policy) {
  const list = (/** @type {string[]} */ xs, /** @type {(x: string) => string} */ note = () => '') =>
    xs.length ? xs.map((x) => `- \`${x}\`${note(x)}`).join('\n') : '- 无';
  const lines = [
    '## PR 审批策略',
    '',
    `**级别**：${v.level === 'A' ? 'A 类（必须人工审批）' : 'B 类（检查全绿即可合并）'}`,
    `**标签**：${v.approved ? `已有「${policy.labels.approved}」` : `没有「${policy.labels.approved}」`}${v.product ? `，「${policy.labels.product}」` : ''}`,
    ...(v.selfFiles.length ? ['', `**本 PR 修改了审批检查本身**：${v.selfFiles.map((f) => `\`${f}\``).join('、')}`] : []),
    '',
    '### A 类文件',
    list(v.aFiles, (f) => `（${groupsOf(policy.a, f).join('、')}）`),
    '',
    '### 共享路径（C 类）',
    list(v.cFiles),
    '',
    '### 与其他进行中 PR 的重叠',
    v.overlaps.length ? v.overlaps.map((o) => `- \`${o.file}\`：${o.prs.map((n) => `#${n}`).join('、')}`).join('\n') : '- 无',
    '',
    '### 结果',
    v.errors.length ? `**不通过**\n\n${v.errors.map((e) => `- ${e}`).join('\n')}` : '**通过**',
    ...(v.warnings.length ? ['', '### 提醒', v.warnings.map((w) => `- ${w}`).join('\n')] : []),
    ''
  ];
  return lines.join('\n');
}

/**
 * A message as the data of a workflow command (`::error::<data>`): `%`, CR and LF encoded, so text
 * from the PR stays on one line and cannot start another command.
 * @param {string} s
 * @returns {string}
 */
export function escapeCommand(s) {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

// ---------------------------------------------------------------------------------------------
// I/O: GitHub REST (read-only)

/**
 * @param {string} path  e.g. `/repos/o/r/pulls/1`
 * @returns {Promise<unknown>}
 */
async function gh(path) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GITHUB_TOKEN ?? ''}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'pr-policy-check'
    }
  });
  if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
  return res.json();
}

/**
 * Every page of a list endpoint (per_page=100&page=N until a short page).
 * @param {string} path
 * @returns {Promise<unknown[]>}
 */
async function ghAll(path) {
  /** @type {unknown[]} */
  const out = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= 100; page++) {
    const items = await gh(`${path}${sep}per_page=100&page=${page}`);
    if (!Array.isArray(items)) throw new Error(`GET ${path}: not a list`);
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

/** @returns {Promise<number>} */
async function main() {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const event = /** @type {{ pull_request?: { number?: number } }} */ (
    JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8'))
  );
  const number = event.pull_request?.number;
  if (!repo || !number) {
    console.error('::error::not a pull_request event (GITHUB_REPOSITORY / pull_request.number missing)');
    return 1;
  }
  const policy = loadPolicy();
  const base = `/repos/${repo}`;

  const pr = /** @type {{ draft?: boolean, labels?: Array<{ name: string }> }} */ (await gh(`${base}/pulls/${number}`));
  const labels = (pr.labels ?? []).map((l) => l.name);
  const files = /** @type {PrFile[]} */ (await ghAll(`${base}/pulls/${number}/files`));
  const { aFiles, cFiles } = classify(files, policy);

  /** @type {PrFacts} */
  const facts = { draft: Boolean(pr.draft), labels, files };

  if (aFiles.length && labels.includes(policy.labels.approved)) {
    const events = /** @type {Array<{ event: string, created_at: string, label?: { name: string } }>} */ (
      await ghAll(`${base}/issues/${number}/events`)
    );
    const times = events
      .filter((e) => e.event === 'labeled' && e.label?.name === policy.labels.approved)
      .map((e) => e.created_at)
      .sort();
    facts.labelTime = times.at(-1) ?? null;
    const list = /** @type {Array<{ sha: string, commit: { committer?: { date?: string } } }>} */ (
      await ghAll(`${base}/pulls/${number}/commits`)
    );
    /** @type {PrCommit[]} */
    const commits = [];
    for (const c of list) {
      const detail = /** @type {{ files?: PrFile[] }} */ (await gh(`${base}/commits/${c.sha}`));
      commits.push({
        sha: c.sha,
        date: c.commit.committer?.date ?? '',
        files: (detail.files ?? []).flatMap((f) => [f.filename, f.previous_filename ?? '']).filter(Boolean)
      });
    }
    facts.commits = commits;
  }

  if (cFiles.length) {
    const open = /** @type {Array<{ number: number }>} */ (await ghAll(`${base}/pulls?state=open`));
    /** @type {OtherPr[]} */
    const otherPrs = [];
    for (const o of open) {
      if (o.number === number) continue;
      const of = /** @type {PrFile[]} */ (await ghAll(`${base}/pulls/${o.number}/files`));
      otherPrs.push({ number: o.number, files: of.flatMap((f) => [f.filename, f.previous_filename ?? '']).filter(Boolean) });
    }
    facts.otherPrs = otherPrs;
  }

  const verdict = evaluate(facts, policy);
  const summary = summaryMarkdown(verdict, policy);
  // File names and test lines come from the PR: in the log they only ever appear escaped inside
  // one workflow command, so they cannot start a command of their own.
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  else console.log(escapeCommand(summary));
  for (const w of verdict.warnings) console.log(`::warning::${escapeCommand(w)}`);
  for (const e of verdict.errors) console.log(`::error::${escapeCommand(e)}`);
  return verdict.errors.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  );
}
