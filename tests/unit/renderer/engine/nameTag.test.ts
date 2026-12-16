import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { LEGEND_COLOR } from '@shared/legend';
import { fillNameTag } from '../../../../src/renderer/src/engine/engine';
import type { TagText } from '../../../../src/renderer/src/engine/render/overlay';

const NOW = 1_765_000_000_000;

function snap(patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id: 'a',
    sessionId: 'a',
    kind: 'main',
    origin: 'cli',
    displayName: 'A',
    avatarSeed: 1,
    project: { key: '/work/demo', cwd: '/work/demo', name: 'demo' },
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

const tag = (): TagText => ({ name: '', detail: '', status: 'idle' });

describe('office name tag follows the attention level', () => {
  it('a guessed wait is worded as a guess with the light-amber dot', () => {
    const t = fillNameTag(tag(), snap({ status: 'waiting', waiting: { reason: 'unknown', certain: false } }), 'zh-CN');
    expect(t.detail.startsWith('可能在等你')).toBe(true);
    expect(t.detail).not.toContain('等你处理');
    expect(t.dot).toBe(LEGEND_COLOR.maybeWaiting);
    const en = fillNameTag(tag(), snap({ status: 'waiting', waiting: { reason: 'unknown', certain: false } }), 'en');
    expect(en.detail.startsWith('May be waiting for you')).toBe(true);
  });

  it('a certain wait keeps the status wording and the waiting dot', () => {
    const t = fillNameTag(tag(), snap({ status: 'waiting', waiting: { reason: 'permission', certain: true } }), 'zh-CN');
    expect(t.detail).not.toContain('可能');
    expect(t.dot).toBe(LEGEND_COLOR.waiting);
    expect(t.status).toBe('waiting');
  });

  it('an idle agent holding an unacknowledged delivery gets the delivered blue', () => {
    const t = fillNameTag(tag(), snap({ status: 'idle', activity: 'none', delivery: { at: NOW - 1000, durationSec: 30, edits: 1, commands: 0 } }), 'zh-CN');
    expect(t.dot).toBe(LEGEND_COLOR.delivered);
    // the legend's word, as in the list and the widget — not "空闲"
    expect(t.detail).toBe('交付待看');
    const en = fillNameTag(tag(), snap({ status: 'idle', activity: 'none', delivery: { at: NOW - 1000, durationSec: 30, edits: 1, commands: 0 } }), 'en');
    expect(en.detail).toBe('To review');
  });

  it('a calm agent says what the list says, with the calm dot (never "刚完成" in the delivered blue)', () => {
    const idle = fillNameTag(tag(), snap({ status: 'idle', activity: 'none' }), 'zh-CN');
    expect(idle.dot).toBe(LEGEND_COLOR.calm);
    expect(idle.detail).toBe('空闲');
    // a turn that ended without an unseen delivery (seen, interrupted, empty, still being checked)
    const done = fillNameTag(tag(), snap({ status: 'done', activity: 'none' }), 'zh-CN');
    expect(done.dot).toBe(LEGEND_COLOR.calm);
    expect(done.detail).toBe('空闲');
    expect(fillNameTag(tag(), snap({ status: 'done', activity: 'none' }), 'en').detail).toBe('Idle');
    const resting = fillNameTag(tag(), snap({ status: 'resting', activity: 'none' }), 'zh-CN');
    expect(resting.dot).toBe(LEGEND_COLOR.calm);
    expect(resting.detail).toBe('休息中');
  });

  it('every level but offline takes its legend colour', () => {
    expect(fillNameTag(tag(), snap(), 'zh-CN').dot).toBe(LEGEND_COLOR.working);
    expect(fillNameTag(tag(), snap({ status: 'waiting', waiting: { reason: 'permission', certain: true } }), 'zh-CN').dot).toBe(LEGEND_COLOR.waiting);
    expect(fillNameTag(tag(), snap({ status: 'error', activity: 'none' }), 'zh-CN').dot).toBe(LEGEND_COLOR.error);
    expect(fillNameTag(tag(), snap({ status: 'offline', activity: 'none' }), 'zh-CN').dot).toBeUndefined();
  });
});
