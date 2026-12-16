/**
 * (WP9) Regression corpus, docs/TRUST.md §4: every synthetic scenario under fixtures/scenarios/ is
 * replayed through the real pipeline — transcript lines through the parser, hook payloads through
 * the hook mapping, office dispatches through the real OfficeAgentRunner with a scripted SDK — into
 * the registry, on a fake clock. At each checkpoint the golden file states the status, the
 * attention level, the engine pose and the user-facing words (feed, widget line, pill).
 *
 * Fixture format (all data synthetic):
 *   { title, session, steps: [{ t: seconds, <one action> }] }
 *   actions:
 *     transcript: <raw JSONL record without session boilerplate>   (+ "sub": subagent id)
 *     hook: <hook payload without session_id / cwd>
 *     office: { do: 'dispatch', prompt } | { do: 'sdk', message } | { do: 'approval', tool, input, id }
 *           | { do: 'stop' } | { do: 'exit' }
 *     expect: { agent?, status?, level?, pose?, waitingCertain?, feedHas?, feedLacks?, feedCount?,
 *               lineLacks?, pill?, todayEdits?, deliveryLacks?, tool?: { id, denied?, isError?, ended? } }
 * Between steps the clock advances in 5 s ticks, as the app's timer does.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Options, PermissionResult, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { attentionOf, buildRoster, countAttention, type AttentionCounts, type AttentionLevel, type RosterEntry } from '@shared/attention';
import type { AgentRef, NormalizedEvent } from '@shared/events';
import { defaultSettings } from '@shared/settings';
import type { AgentActivity, AgentKind, AgentSnapshot, AgentStatus, FeedItem, Locale } from '@shared/types';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { createParseContext, parseLine, type ParseContext } from '../../../src/main/core/transcript/parser';
import { AsyncQueue } from '../../../src/main/linkage/asyncQueue';
import { mapHookInput } from '../../../src/main/linkage/hooks/mapping';
import { OfficeAgentRunner, type RunnerQuery } from '../../../src/main/linkage/sdkRunner';

/* ------------------------------------------------------------------ fixture types */

type Json = Record<string, unknown>;

interface Expectation {
  agent?: string;
  status?: AgentSnapshot['status'];
  level?: string;
  pose?: string;
  waitingCertain?: boolean;
  feedHas?: string[];
  feedLacks?: string[];
  feedCount?: Record<string, number>;
  lineLacks?: string[];
  pill?: string;
  todayEdits?: number;
  deliveryLacks?: string[];
  tool?: { id: string; denied?: boolean; isError?: boolean; ended?: boolean };
}

interface Step {
  t: number;
  transcript?: Json;
  sub?: string;
  hook?: Json;
  office?: { do: 'dispatch' | 'sdk' | 'approval' | 'stop' | 'exit'; prompt?: string; message?: Json; tool?: string; input?: Json; id?: string };
  expect?: Expectation;
  note?: string;
}

interface Scenario {
  title: string;
  session: string;
  cwd?: string;
  steps: Step[];
}

const DIR = fileURLToPath(new URL('../../../fixtures/scenarios/', import.meta.url));
const files: [string, Scenario][] = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => [f, JSON.parse(readFileSync(DIR + f, 'utf8')) as Scenario]);

/*
 * The words and looks users see come from renderer modules (DOM-typed project); they are pure and
 * loaded at run time, typed by the signatures used here.
 */
interface RendererBits {
  localizeFeed(item: FeedItem, locale: Locale): string;
  behaviourFor(input: { status: AgentStatus; activity: AgentActivity; kind?: AgentKind; level?: AttentionLevel; certain?: boolean }): { pose: string };
  statusLine(e: RosterEntry, now: number, locale: Locale): string;
  pillText(c: AttentionCounts, locale: Locale): { text: string };
}
const RENDERER = ['../../../src/renderer/src/i18n/agentText', '../../../src/renderer/src/engine/sim/director', '../../../src/renderer/src/ui/widget/model'];
async function rendererBits(): Promise<RendererBits> {
  const [text, director, model] = (await Promise.all(RENDERER.map((p) => import(/* @vite-ignore */ p)))) as [RendererBits, RendererBits, RendererBits];
  return { localizeFeed: text.localizeFeed, behaviourFor: director.behaviourFor, statusLine: model.statusLine, pillText: model.pillText };
}

/* ------------------------------------------------------------------ scripted SDK */

class ScriptedQuery implements RunnerQuery {
  readonly out = new AsyncQueue<SDKMessage>();
  constructor(
    readonly options: Options,
    prompt: AsyncIterable<SDKUserMessage>
  ) {
    void (async () => {
      for await (const _ of prompt) void _;
    })();
  }
  async *[Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    for await (const m of this.out) yield m;
  }
  async interrupt(): Promise<void> {}
  close(): void {
    this.out.close();
  }
}

function makeRunner(sink: (e: NormalizedEvent) => void, now: () => number, sessionId: string, queries: ScriptedQuery[]): OfficeAgentRunner {
  return new OfficeAgentRunner({
    sink: { emit: sink, emitMany: (es) => es.forEach(sink) },
    settings: { get: () => defaultSettings(), update: () => defaultSettings() },
    loadSdk: async () => ({
      query: ({ prompt, options }) => {
        const q = new ScriptedQuery(options ?? {}, prompt as AsyncIterable<SDKUserMessage>);
        queries.push(q);
        return q;
      }
    }),
    resolveLaunch: async () => ({}),
    isDirectory: async () => true,
    now,
    randomUUID: () => sessionId,
    log: () => {}
  });
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/* ------------------------------------------------------------------ replay */

const T0 = Date.parse('2026-12-14T10:00:00.000Z');

async function replay(sc: Scenario, R: RendererBits): Promise<void> {
  let now = T0;
  const reg = new AgentRegistry({ now: () => now, locale: 'zh-CN', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  reg.finishInitialLoad(now);
  const feed: FeedItem[] = [];
  reg.onFeed((f) => feed.push(f));
  const cwd = sc.cwd ?? '/w/demo';
  const contexts = new Map<string, ParseContext>();
  const queries: ScriptedQuery[] = [];
  let runner: OfficeAgentRunner | null = null;
  let officeId = sc.session;
  const pending: Promise<PermissionResult | null>[] = [];
  let uuid = 0;

  const advanceTo = (t: number): void => {
    const target = T0 + t * 1000;
    while (now < target) {
      now = Math.min(target, now + 5000);
      reg.tick(now);
    }
  };

  const ctxFor = (sub?: string): ParseContext => {
    const key = sub ?? '';
    let c = contexts.get(key);
    if (!c) {
      const ref: AgentRef = sub ? { sessionId: sc.session, subagentId: sub } : { sessionId: sc.session };
      c = createParseContext(ref);
      contexts.set(key, c);
    }
    return c;
  };

  for (const [i, step] of sc.steps.entries()) {
    const where = `${sc.title} — step ${i} (t=${step.t}s)${step.note ? `: ${step.note}` : ''}`;
    advanceTo(step.t);
    if (step.transcript) {
      const record = {
        parentUuid: null,
        isSidechain: !!step.sub,
        userType: 'external',
        cwd,
        sessionId: sc.session,
        version: '2.1.0',
        entrypoint: 'cli',
        uuid: `u-${++uuid}`,
        timestamp: new Date(now).toISOString(),
        ...(step.sub ? { agentId: step.sub } : {}),
        ...step.transcript
      };
      reg.ingestMany(parseLine(JSON.stringify(record), ctxFor(step.sub)));
    }
    if (step.hook) {
      reg.ingestMany(mapHookInput({ session_id: sc.session, cwd, transcript_path: `/w/.claude/${sc.session}.jsonl`, ...step.hook }, now));
    }
    if (step.office) {
      const o = step.office;
      if (o.do === 'dispatch') {
        runner = makeRunner((e) => reg.ingest(e), () => now, sc.session, queries);
        officeId = (await runner.dispatch({ prompt: o.prompt ?? 'Task', cwd, permissionMode: 'default' })).agentId;
      } else if (o.do === 'sdk') {
        queries.at(-1)!.out.push({ session_id: sc.session, parent_tool_use_id: null, ...o.message } as unknown as SDKMessage);
      } else if (o.do === 'approval') {
        const p = queries.at(-1)!.options.canUseTool!(o.tool ?? 'Edit', o.input ?? {}, {
          signal: new AbortController().signal,
          toolUseID: o.id ?? 'toolu_x'
        } as never);
        pending.push(p);
      } else if (o.do === 'stop') {
        await runner!.stop(officeId);
      } else if (o.do === 'exit') {
        queries.at(-1)!.out.close();
      }
      await flush();
      await flush();
    }
    reg.tick(now);
    reg.flushUpdates();
    if (step.expect) check(step.expect, where);
  }
  await Promise.allSettled(pending);

  function check(x: Expectation, where: string): void {
    const id = x.agent ?? officeId;
    const a = reg.get(id);
    const texts = feed.filter((f) => f.agentId === id || f.agentId.startsWith(`${id}:`)).map((f) => R.localizeFeed(f, 'zh-CN'));
    if (x.status !== undefined) expect(a?.status ?? 'offline', where).toBe(x.status);
    if (!a) return;
    const level = attentionOf(a);
    if (x.level !== undefined) expect(level, where).toBe(x.level);
    if (x.pose !== undefined) expect(R.behaviourFor({ status: a.status, activity: a.activity, kind: a.kind, level, certain: a.waiting?.certain }).pose, where).toBe(x.pose);
    if (x.waitingCertain !== undefined) expect(a.waiting?.certain, where).toBe(x.waitingCertain);
    for (const s of x.feedHas ?? []) expect(texts.some((t) => t.includes(s)), `${where}: feed has "${s}" in ${JSON.stringify(texts)}`).toBe(true);
    for (const s of x.feedLacks ?? []) expect(texts.filter((t) => t.includes(s)), `${where}: feed lacks "${s}"`).toEqual([]);
    for (const [s, n] of Object.entries(x.feedCount ?? {})) expect(texts.filter((t) => t.includes(s)).length, `${where}: "${s}" ×${n}`).toBe(n);
    const roster = buildRoster(reg.list());
    const entry = roster.find((e) => e.agent.id === id);
    if (x.lineLacks && entry) {
      const line = R.statusLine(entry, now, 'zh-CN');
      for (const s of x.lineLacks) expect(line, `${where}: widget line`).not.toContain(s);
    }
    if (x.pill !== undefined) expect(R.pillText(countAttention(roster), 'zh-CN').text, where).toBe(x.pill);
    if (x.todayEdits !== undefined) expect(reg.stats().today.edits, `${where}: today's edits`).toBe(x.todayEdits);
    for (const f of x.deliveryLacks ?? []) expect(a.delivery?.files ?? [], `${where}: delivery files`).not.toContain(f);
    if (x.tool) {
      const tool = reg.timeline(id).find((e) => e.tool?.id === x.tool!.id)?.tool;
      expect(tool, `${where}: tool ${x.tool.id} in the timeline`).toBeDefined();
      if (x.tool.denied !== undefined) expect(!!tool!.denied, `${where}: denied`).toBe(x.tool.denied);
      if (x.tool.isError !== undefined) expect(!!tool!.isError, `${where}: isError`).toBe(x.tool.isError);
      if (x.tool.ended !== undefined) expect(tool!.endedAt !== undefined, `${where}: ended`).toBe(x.tool.ended);
    }
  }
}

describe('TRUST §4 regression corpus (fixtures/scenarios)', () => {
  it('has the 13 scenarios', () => {
    expect(files).toHaveLength(13);
  });
  for (const [file, sc] of files) {
    it(`${file}: ${sc.title}`, async () => {
      await replay(sc, await rendererBits());
    });
  }
});
