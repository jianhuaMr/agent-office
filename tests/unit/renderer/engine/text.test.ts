import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { activityLine, bubbleBudget, captionLine, clipUnits, levelLine, textUnits, workingLine } from '../../../../src/renderer/src/engine/text';

const NOW = 1_765_000_000_000;

function snap(patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id: 'a',
    sessionId: 'a',
    kind: 'main',
    origin: 'cli',
    displayName: 'A',
    avatarSeed: 1,
    project: { key: '/p/a', cwd: '/p/a', name: 'a' },
    status: 'working',
    activity: 'thinking',
    statusSince: NOW - 12_000,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: NOW - 100_000,
    lastActivityAt: NOW,
    capabilities: { canMessage: false, canInterrupt: false, canApprove: false },
    ...patch
  };
}

describe('width-aware truncation', () => {
  it('counts CJK as 2 units and Latin as 1', () => {
    expect(textUnits('abc')).toBe(3);
    expect(textUnits('测试')).toBe(4);
    expect(textUnits('测试 ok')).toBe(7);
  });

  it('cuts to the budget with "…" (≈ 14 CJK / ≈ 24 Latin characters in the widget)', () => {
    const zh = '先把解析器的错误分支拆出来再补上对应的单元测试';
    const cut = clipUnits(zh, bubbleBudget('widget', 'zh-CN'));
    expect(cut.endsWith('…')).toBe(true);
    expect(textUnits(cut)).toBeLessThanOrEqual(28);
    expect([...cut].length - 1).toBe(13);
    const en = 'Splitting the parser error branches out first, then the tests';
    const cutEn = clipUnits(en, bubbleBudget('widget', 'en'));
    expect(cutEn.endsWith('…')).toBe(true);
    expect(textUnits(cutEn)).toBeLessThanOrEqual(24);
    expect(clipUnits('short', 24)).toBe('short');
  });

  it('collapses whitespace and never splits a surrogate pair', () => {
    expect(clipUnits('a\n\n  b', 10)).toBe('a b');
    const s = clipUnits('😀😀😀😀', 5);
    expect(s).toBe('😀😀…');
  });
});

describe('phrases', () => {
  it('describes work without live text as activity + elapsed time — never a bare "…"', () => {
    const running = snap({ activity: 'running', currentTool: { id: 't', name: 'Bash', activity: 'running', summary: 'npm test', startedAt: NOW - 42_000 } });
    expect(activityLine(running, NOW, 'zh-CN')).toBe('运行 npm test · 42 秒');
    expect(workingLine(snap(), NOW, 'zh-CN')).toBe('思考中 · 12 秒');
    expect(workingLine(snap(), NOW, 'en')).not.toMatch(/^…$/);
  });

  it('prefers the live text', () => {
    const a = snap({ liveText: { text: '先看一下  测试\n失败的原因', kind: 'thinking', at: NOW } });
    expect(workingLine(a, NOW, 'zh-CN')).toBe('先看一下 测试 失败的原因');
  });

  it('names what a waiting agent needs, and pins it in the caption', () => {
    const w = snap({ status: 'waiting', waiting: { reason: 'permission', certain: true, message: 'Bash npm publish' } });
    expect(levelLine('waiting', w, NOW, 'zh-CN')).toBe('等你授权：Bash npm publish');
    expect(captionLine('阿蓝', 'waiting', w, NOW, 'zh-CN')).toBe('阿蓝 等你授权：Bash npm publish');
    expect(captionLine('小橙', 'working', snap({ liveText: { text: '在写测试', kind: 'text', at: NOW } }), NOW, 'zh-CN')).toBe('小橙：在写测试');
    expect(levelLine('error', snap({ status: 'error', lastError: 'API Error: 529' }), NOW, 'en')).toMatch(/529/);
  });
});
