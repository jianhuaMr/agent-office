import { describe, expect, it } from 'vitest';
import { ATTENTION_RANK, attentionOf, buildRoster, countAttention, levelSince, needsMe } from '@shared/attention';
import { SOURCE_KINDS, sourceI18nKey, sourceOf } from '@shared/sources';
import type { AgentSnapshot } from '@shared/types';
import { makeFakeAgent } from '../../../../src/renderer/src/mock/fakeAgents';
import { DICTIONARIES } from '../../../../src/renderer/src/i18n';

const NOW = 1_800_000_000_000;
const M = 60_000;

function working(id: string, extra: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return makeFakeAgent({ id, displayName: id, status: 'working', activity: 'running', statusSince: NOW - 20 * M, ...extra }, NOW);
}

describe('WP9 contract: attention level "unconfirmed"', () => {
  it('ranks between delivered and working; never "needs me"', () => {
    expect(ATTENTION_RANK).toEqual({ waiting: 0, error: 1, maybeWaiting: 2, delivered: 3, unconfirmed: 4, working: 5, calm: 6, offline: 7 });
    expect(needsMe('unconfirmed')).toBe(false);
    expect(needsMe('maybeWaiting')).toBe(true);
  });

  it('working with unconfirmedSince → unconfirmed; without → working; other statuses ignore it', () => {
    expect(attentionOf(working('a', { unconfirmedSince: NOW - 5 * M }))).toBe('unconfirmed');
    expect(attentionOf(working('a'))).toBe('working');
    expect(attentionOf(makeFakeAgent({ id: 'i', status: 'idle', unconfirmedSince: NOW }, NOW))).toBe('calm');
  });

  it('roster: unconfirmed after delivered and before working, unconfirmed longest first; counted apart', () => {
    const agents = [
      working('w1'),
      working('u-late', { unconfirmedSince: NOW - 2 * M }),
      working('u-early', { unconfirmedSince: NOW - 9 * M }),
      makeFakeAgent({ id: 'd', displayName: 'd', status: 'idle', delivery: { at: NOW - M, durationSec: 10, edits: 0, commands: 0 } }, NOW)
    ];
    const r = buildRoster(agents);
    expect(r.map((e) => e.agent.id)).toEqual(['d', 'u-early', 'u-late', 'w1']);
    expect(r[1]!.since).toBe(NOW - 9 * M);
    expect(levelSince('unconfirmed', agents[1]!)).toBe(NOW - 2 * M);
    const c = countAttention(r);
    expect(c).toMatchObject({ unconfirmed: 2, working: 1, delivered: 1, needsMe: 0, total: 4 });
  });

  it('a working subagent does not make an unconfirmed parent look busy, and an unconfirmed child does not escalate', () => {
    const parent = working('p', { unconfirmedSince: NOW - M });
    const child = makeFakeAgent({ id: 'p/c', displayName: 'c', kind: 'subagent', parentId: 'p', status: 'working', unconfirmedSince: NOW - M }, NOW);
    const [e] = buildRoster([parent, child]);
    expect(e!.level).toBe('unconfirmed');
    expect(e!.urgentChild).toBeUndefined();
  });
});

describe('WP9 contract: sourceOf', () => {
  it('maps the verified entrypoints and origins', () => {
    const s = (entrypoint: string | undefined, origin: AgentSnapshot['origin'] = 'cli') => sourceOf({ entrypoint, origin });
    expect(s('cli')).toBe('terminal');
    expect(s('claude-vscode')).toBe('vscode');
    expect(s('claude-desktop')).toBe('desktop');
    expect(s('claude-desktop-3p')).toBe('desktop');
    expect(s('sdk-ts')).toBe('sdk');
    expect(s('sdk-py')).toBe('sdk');
    expect(s('sdk-cli')).toBe('sdk');
    expect(s('remote_mobile')).toBe('mobile');
    expect(s('remote')).toBe('remote');
    expect(s('remote_desktop')).toBe('remote');
    expect(s('local-agent')).toBe('other');
    expect(s('something-new')).toBe('other');
    expect(s(undefined)).toBe('unknown');
    expect(s('  ')).toBe('unknown');
    // demo wins; sessions an earlier version dispatched (entrypoint sdk-ts) are SDK sessions
    expect(s('sdk-ts', 'cli')).toBe('sdk');
    expect(s(undefined, 'demo')).toBe('demo');
    expect(s('cli', 'demo')).toBe('demo');
  });

  it('every source kind has a label in both locales; "other" shows the raw value', () => {
    for (const k of SOURCE_KINDS) {
      expect(DICTIONARIES['zh-CN'][sourceI18nKey(k)]).toBeTruthy();
      expect(DICTIONARIES.en[sourceI18nKey(k)]).toBeTruthy();
    }
    expect(DICTIONARIES['zh-CN']['source.other']).toBe('{raw}');
  });
});
