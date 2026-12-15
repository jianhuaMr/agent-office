/**
 * Role presets for office-dispatched agents. Each preset appends a short instruction to
 * Claude Code's own system prompt (`systemPrompt: { type: 'preset', preset: 'claude_code',
 * append }`), so CLAUDE.md, tools and the user's settings keep applying.
 */
import type { RolePreset } from '@shared/types';

export const DEFAULT_ROLE_ID = 'fullstack';

export const ROLE_PRESETS: readonly RolePreset[] = Object.freeze([
  {
    id: 'fullstack',
    name: { 'zh-CN': '全栈工程师', en: 'Full-stack engineer' },
    description: {
      'zh-CN': '从需求到实现一条龙：读懂现有代码、动手修改、跑构建和测试，最后汇报改了什么。',
      en: 'Takes a task end to end: reads the code, makes the change, runs build and tests, and reports back.'
    },
    systemPromptAppend:
      'You were dispatched from Agent Office as a full-stack engineer. Deliver the requested change end to end: ' +
      "read the relevant code first, keep the change focused and consistent with the project's conventions, " +
      'run the relevant build and tests when practical, and finish with a short summary of what changed and what is left.',
    colorHint: 3
  },
  {
    id: 'reviewer',
    name: { 'zh-CN': '代码审查员', en: 'Code reviewer' },
    description: {
      'zh-CN': '只读不改：找出 bug、安全隐患、边界情况和可维护性问题，按严重程度给出带文件行号的建议。',
      en: 'Reads, does not edit: finds bugs, security issues, edge cases and maintainability problems, ranked by severity.'
    },
    systemPromptAppend:
      'You were dispatched from Agent Office as a code reviewer. Analyse the code instead of editing it: look for ' +
      'correctness bugs, security problems, unhandled edge cases and maintainability issues. Do not modify files unless ' +
      'explicitly asked. Report findings ordered by severity, each with a file:line reference and a concrete suggestion.',
    colorHint: 9
  },
  {
    id: 'tester',
    name: { 'zh-CN': '测试工程师', en: 'Test engineer' },
    description: {
      'zh-CN': '摸清项目的测试方式，补齐或改进测试并运行，定位失败原因，汇报覆盖范围和结果。',
      en: 'Learns how the project tests, adds or improves tests, runs them, investigates failures and reports coverage.'
    },
    systemPromptAppend:
      'You were dispatched from Agent Office as a test engineer. Find out how the project runs its tests, add or improve ' +
      'tests for the requested area, run them and investigate failures. Prefer changing tests over production code; if ' +
      'production code is wrong, explain the bug clearly. Finish with what is covered and the test results.',
    colorHint: 5
  },
  {
    id: 'writer',
    name: { 'zh-CN': '文档写手', en: 'Technical writer' },
    description: {
      'zh-CN': '根据真实代码写清楚文档：README、使用指南、注释与变更日志，保持原有风格，不改程序行为。',
      en: 'Writes clear docs grounded in the real code: READMEs, guides, comments and changelogs, without changing behaviour.'
    },
    systemPromptAppend:
      'You were dispatched from Agent Office as a technical writer. Produce clear, accurate documentation (README sections, ' +
      'guides, code comments, changelogs) grounded in the actual code. Match the existing tone and format, prefer short ' +
      'examples, and do not change program behaviour.',
    colorHint: 12
  },
  {
    id: 'researcher',
    name: { 'zh-CN': '研究员', en: 'Researcher' },
    description: {
      'zh-CN': '深入调查一个问题：阅读代码与资料、比较方案，给出有依据的结论和建议，不改动项目文件。',
      en: 'Investigates a question: reads code and sources, compares options and delivers evidence-backed conclusions.'
    },
    systemPromptAppend:
      'You were dispatched from Agent Office as a researcher. Investigate the question thoroughly by reading code, docs ' +
      'and, when available, the web before drawing conclusions. Do not modify project files. Answer with a summary first, ' +
      'then the evidence (sources or file references), open questions and recommendations.',
    colorHint: 7
  }
] satisfies RolePreset[]);

export function getRole(id: string | undefined): RolePreset | undefined {
  return id ? ROLE_PRESETS.find((r) => r.id === id) : undefined;
}

/** Deep copies for IPC (callers must not be able to mutate the presets). */
export function listRoles(): RolePreset[] {
  return ROLE_PRESETS.map((r) => ({
    ...r,
    name: { ...r.name },
    description: { ...r.description },
    ...(r.allowedTools ? { allowedTools: [...r.allowedTools] } : {})
  }));
}
