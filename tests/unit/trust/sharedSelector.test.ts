/**
 * (v0.3.0) The main window (list, top bar, office legend), the widget, the tray, the board and the
 * notifications read one derived state: `attentionOf` / `buildRoster` / `countAttention` of
 * src/shared/attention.ts (docs/STATE-TABLE.md §6). Checked two ways: every surface's own selector
 * (the widget's cards and poses, the notifier's choice of which waits to notify) gives exactly
 * what the shared one gives for agents in every state the registry produces, and no surface source
 * derives a level of its own from the raw status. All data is synthetic.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import type { AgentSnapshot, FeedItem } from '@shared/types';
import { attentionOf, buildRoster, countAttention, needsMe, type AttentionLevel, type RosterEntry } from '@shared/attention';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { createParseContext, parseLine, type ParseContext } from '../../../src/main/core/transcript/parser';
import { mapHookInput } from '../../../src/main/linkage/hooks/mapping';
import { trayAgents, trayTooltip } from '../../../src/main/shell/trayMenu';
import { FeedNotifier } from '../../../src/main/shell/notifications';

// renderer modules are outside the node typecheck project: loaded at run time, typed here
type Badges = Record<'working' | 'waiting' | 'maybe' | 'error' | 'unconfirmed', number>;
interface RendererSelectors {
  toneOf(a: AgentSnapshot): AttentionLevel;
  officeRoster(agents: Record<string, AgentSnapshot>): RosterEntry[];
  buildGroups(agents: Record<string, AgentSnapshot>, order: string[], query: string, locale: 'en'): Badges[];
  buildStrip(input: { agents: AgentSnapshot[]; feed: []; staff: null; now: number; locale: 'en'; maxRows: number }): {
    groups: { key: string; rows: { id: string }[] }[];
  };
}
interface WidgetModel {
  rosterLayout(entries: readonly RosterEntry[], max: number): { shown: RosterEntry[]; more: unknown };
  hotLevel(c: { waiting: number; error: number; maybeWaiting: number }): 'waiting' | 'error' | 'maybeWaiting' | null;
  needsMeEntries(entries: readonly RosterEntry[]): RosterEntry[];
  poseFor(entry: RosterEntry): { pose: string; uncertain: boolean };
}
const RENDERER = ['../../../src/renderer/src/store/selectors', '../../../src/renderer/src/ui/board/strip', '../../../src/renderer/src/ui/widget/model'];
async function renderer(): Promise<RendererSelectors & { widget: WidgetModel }> {
  const [selectors, strip, widget] = (await Promise.all(RENDERER.map((p) => import(/* @vite-ignore */ p)))) as [RendererSelectors, RendererSelectors, WidgetModel];
  return { toneOf: selectors.toneOf, officeRoster: selectors.officeRoster, buildGroups: selectors.buildGroups, buildStrip: strip.buildStrip, widget };
}

/** a feed item and the level the shared selector gave its agent when it was emitted */
interface Heard {
  item: FeedItem;
  level: AttentionLevel | undefined;
}

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const S = 1000;
const ROOT = new URL('../../../', import.meta.url);

/** One registry with a session in every state (and a subagent rolled up into its parent). */
function office(heard: Heard[] = []): AgentSnapshot[] {
  let now = T0;
  const reg = new AgentRegistry({ now: () => now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  reg.finishInitialLoad(now);
  reg.onFeed((item) => {
    const a = reg.get(item.agentId);
    heard.push({ item, level: a ? attentionOf(a) : undefined });
  });
  const ctxs = new Map<string, ParseContext>();
  const tx = (sid: string, rec: Record<string, unknown>): void => {
    let ctx = ctxs.get(sid);
    if (!ctx) ctxs.set(sid, (ctx = createParseContext({ sessionId: sid })));
    reg.ingestMany(parseLine(JSON.stringify({ sessionId: sid, cwd: `/w/${sid}`, timestamp: new Date(now).toISOString(), ...rec }), ctx));
  };
  const hook = (sid: string, payload: Record<string, unknown>): void =>
    reg.ingestMany(mapHookInput({ session_id: sid, cwd: `/w/${sid}`, ...payload }, now) as NormalizedEvent[]);
  const prompt = (sid: string): void => tx(sid, { type: 'user', message: { role: 'user', content: 'Placeholder task' } });
  const reply = (sid: string, id: string, content: unknown[], stop: string | null = null): void =>
    tx(sid, { type: 'assistant', message: { id, role: 'assistant', model: 'claude-test', content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } });
  const tick = (ms: number): void => {
    for (let left = ms; left > 0; left -= S) {
      now += S;
      reg.tick(now);
    }
  };

  for (const sid of ['s-working', 's-waiting', 's-guess', 's-done', 's-error', 's-ended', 's-parent', 's-quiet', 's-seen', 's-longrun']) prompt(sid);
  reply('s-working', 'w1', [{ type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'x' } }]);
  reply('s-quiet', 'q1', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/w/s-quiet/a.txt' } }]);
  reply('s-guess', 'g1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'make' } }]);
  // (a quick call: still waiting after minutes; a command asked for minutes ago is "maybe running",
  // docs/STATE-TABLE.md row wait.long)
  hook('s-waiting', { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: 'b1', tool_input: { file_path: '/w/s-waiting/a.txt', old_string: 'x', new_string: 'y' } });
  hook('s-waiting', { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Edit' });
  hook('s-longrun', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'l1', tool_input: { command: 'make' } });
  hook('s-longrun', { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  reply('s-done', 'd1', [{ type: 'text', text: 'Placeholder summary.' }], 'end_turn');
  reply('s-seen', 'n1', [{ type: 'text', text: 'Placeholder summary.' }], 'end_turn');
  reg.acknowledge('s-seen');
  hook('s-error', { hook_event_name: 'StopFailure', error: 'Placeholder API error' });
  hook('s-ended', { hook_event_name: 'SessionEnd', reason: 'other' });
  reply('s-parent', 'p1', [{ type: 'tool_use', id: 'task1', name: 'Task', input: { description: 'Placeholder', prompt: 'Placeholder subtask' } }]);
  hook('s-parent', { hook_event_name: 'PreToolUse', agent_id: 'sub1', tool_name: 'Edit', tool_use_id: 'sb1', tool_input: { file_path: '/w/s-parent/a.txt', old_string: 'x', new_string: 'y' } });
  hook('s-parent', { hook_event_name: 'Notification', agent_id: 'sub1', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Edit' });
  tick(10 * S);
  // keep the working ones fresh; let the quiet one go unconfirmed
  reply('s-working', 'w2', [{ type: 'text', text: 'Placeholder progress.' }]);
  tick(3.5 * 60 * S);
  reply('s-working', 'w3', [{ type: 'text', text: 'Placeholder progress.' }]);
  hook('s-parent', { hook_event_name: 'Notification', agent_id: 'sub1', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Edit' });
  return reg.list();
}

describe('every surface reads the same derived state', () => {
  const heard: Heard[] = [];
  const agents = office(heard);
  const byId = Object.fromEntries(agents.map((a) => [a.id, a]));
  const roster = buildRoster(agents);
  const levels = new Set(agents.map(attentionOf));

  it('the office covers every attention level (so the comparisons below mean something)', () => {
    const all: AttentionLevel[] = ['waiting', 'error', 'maybeWaiting', 'delivered', 'unconfirmed', 'working', 'calm', 'offline'];
    expect([...levels].sort()).toEqual([...all].sort());
    // the subagent's wait is its parent's level in the roster
    const parent = roster.find((e) => e.agent.id === 's-parent');
    expect(parent?.level).toBe('waiting');
    expect(parent?.urgentChild?.subagentId).toBe('sub1');
    // a command asked for minutes ago is "maybe running" for every surface, never "waiting"
    expect(attentionOf(byId['s-longrun']!)).toBe('unconfirmed');
  });

  it('main window: the office legend tone is the attention level', async () => {
    const { toneOf } = await renderer();
    for (const a of agents) expect(toneOf(a)).toBe(attentionOf(a));
  });

  it('main window: the top bar roster and the list badges count like the shared roster', async () => {
    const { officeRoster, buildGroups } = await renderer();
    expect(officeRoster(byId)).toEqual(roster);
    const groups = buildGroups(byId, agents.map((a) => a.id), '', 'en');
    const c = countAttention(roster);
    const sum = (k: 'working' | 'waiting' | 'maybe' | 'error' | 'unconfirmed'): number => groups.reduce((n, g) => n + g[k], 0);
    expect({ working: sum('working'), waiting: sum('waiting'), maybe: sum('maybe'), error: sum('error'), unconfirmed: sum('unconfirmed') }).toEqual({
      working: c.working,
      waiting: c.waiting,
      maybe: c.maybeWaiting,
      error: c.error,
      unconfirmed: c.unconfirmed
    });
  });

  it('tray: the same entries in the same order, and the tooltip counts them', () => {
    expect(trayAgents(agents)).toEqual(roster);
    const c = countAttention(roster);
    const tip = trayTooltip(agents, 'en');
    expect(c.waiting).toBeGreaterThan(0);
    expect(tip).toContain(String(c.waiting));
  });

  it('board: each row sits in the group of its shared level', async () => {
    const { buildStrip } = await renderer();
    const strip = buildStrip({ agents, feed: [], staff: null, now: T0 + 4 * 60 * S, locale: 'en', maxRows: 50 });
    const ids = (key: string): string[] => {
      const g = strip.groups.find((x) => x.key === key)!;
      return g.rows.map((r) => r.id);
    };
    const at = (...ls: AttentionLevel[]): string[] => roster.filter((e) => ls.includes(e.level)).map((e) => e.agent.id);
    expect(ids('needs')).toEqual(at('waiting', 'error', 'maybeWaiting'));
    expect(ids('busy')).toEqual([...at('working'), ...at('unconfirmed')]);
    expect(ids('done')).toEqual(at('delivered'));
  });

  it('widget: the same cards in the same order, drawn by their shared level', async () => {
    const { widget } = await renderer();
    const { shown } = widget.rosterLayout(roster, 50);
    expect(shown).toEqual(trayAgents(agents));
    for (const e of shown) {
      // with no subagent more urgent, a card's level is the agent's own, as in the main window
      if (!e.urgentChild) expect(e.level, e.agent.id).toBe(attentionOf(e.agent));
      const { pose, uncertain } = widget.poseFor(e);
      // a guess (maybe waiting, cannot tell) is drawn as one; nothing certain is
      expect(uncertain, e.agent.id).toBe(e.level === 'maybeWaiting' || e.level === 'unconfirmed');
      expect(pose === 'raiseHand', e.agent.id).toBe(e.level === 'waiting' || e.level === 'maybeWaiting');
    }
    expect(widget.needsMeEntries(roster).map((e) => e.agent.id)).toEqual(roster.filter((e) => needsMe(e.level)).map((e) => e.agent.id));
    expect(widget.hotLevel(countAttention(roster))).toBe('waiting');
    expect(widget.hotLevel(countAttention(roster.filter((e) => e.level === 'maybeWaiting')))).toBe('maybeWaiting');
  });

  it('notifications: a wait is notified only while the shared level says certainly waiting', () => {
    const shown: string[] = [];
    const notifier = new FeedNotifier({
      settings: () => ({ notifications: { waiting: true, finished: true } }),
      locale: () => 'en',
      isMainFocused: () => false,
      show: (n) => shown.push(n.agentId ?? ''),
      now: () => T0,
      setTimer: () => () => {}
    });
    const waits = heard.filter((h) => h.item.kind === 'waiting');
    const notified = waits.filter((h) => notifier.describe(h.item) !== null);
    const silent = waits.filter((h) => notifier.describe(h.item) === null);
    // both cases occur (so the checks below mean something)
    expect(notified.length).toBeGreaterThan(0);
    expect(silent.length).toBeGreaterThan(0);
    for (const h of notified) expect(h.level, h.item.agentId).toBe('waiting');
    for (const h of silent) expect(h.level, h.item.agentId).not.toBe('waiting');
    // nobody the surfaces draw as only maybe waiting was notified
    const maybe = new Set(roster.filter((e) => e.level === 'maybeWaiting').map((e) => e.agent.id));
    expect(maybe.size).toBeGreaterThan(0);
    for (const h of notified) expect(maybe.has(h.item.agentId), h.item.agentId).toBe(false);
  });

  it('no surface derives a level of its own from the raw state', () => {
    const SURFACES = [
      'src/renderer/src/store/selectors.ts',
      'src/renderer/src/ui/components/TopBar.tsx',
      'src/renderer/src/ui/widget/WidgetApp.tsx',
      'src/renderer/src/ui/widget/model.ts',
      'src/renderer/src/ui/board/strip.ts',
      'src/main/shell/trayMenu.ts',
      'src/main/shell/index.ts'
    ];
    for (const file of SURFACES) {
      const src = readFileSync(fileURLToPath(new URL(file, ROOT)), 'utf8');
      expect(src, file).toMatch(/from '@shared\/attention'/);
      // the two inputs that tell a certain wait from a guess and working from "cannot tell"
      expect(src, file).not.toMatch(/\.certain\b/);
      expect(src, file).not.toMatch(/\bunconfirmedSince\b/);
    }
  });
});
