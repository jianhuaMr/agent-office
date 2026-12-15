/**
 * Manual smoke test: run the real transcript watcher against the live config dirs
 * ($CLAUDE_CONFIG_DIR, ~/.claude) for LIVE_WATCH seconds and print the agents found.
 * Skipped unless LIVE_WATCH is set:
 *
 *   LIVE_WATCH=20 npx vitest run tests/unit/core/live.manual.test.ts
 *
 * Read-only. Prints only ids, names, status, activity, tool names, project names and
 * counters (no prompts or other conversation text).
 */
import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { resolveConfigDirs } from '../../../src/main/core/configDirs';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { TranscriptSource } from '../../../src/main/core/transcript/source';

const seconds = Number(process.env.LIVE_WATCH ?? 0);

function row(a: AgentSnapshot): string {
  const id = a.kind === 'subagent' ? `  └ ${a.subagentId?.slice(0, 10)}` : a.sessionId.slice(0, 8);
  const tool = a.currentTool ? ` tool=${a.currentTool.name}` : '';
  const wait = a.waiting ? ` waiting=${a.waiting.reason}${a.waiting.certain ? '' : '?'}` : '';
  const role = a.role ? ` role=${a.role}` : '';
  return [
    id.padEnd(14),
    a.displayName.padEnd(10),
    a.status.padEnd(8),
    a.activity.padEnd(9),
    `proj=${a.project.name}`,
    `tools=${a.counters.toolCalls}`,
    `turns=${a.counters.turns}`,
    `out=${a.usage.output}`
  ].join(' ') + role + tool + wait;
}

describe.skipIf(!seconds)('live watcher (manual)', () => {
  it(
    `watches the live config dirs for ${seconds}s`,
    async () => {
      const dirs = resolveConfigDirs({});
      const registry = new AgentRegistry({ locale: 'en' });
      let events = 0;
      let liveEvents = 0;
      const feed: string[] = [];
      registry.onFeed((f) => feed.push(`${f.kind}:${f.agentName}`));
      const source = new TranscriptSource({
        configDirs: dirs.map((d) => d.path),
        sink: {
          emit: (e) => {
            events++;
            if (!e.historical) liveEvents++;
            registry.ingest(e);
          },
          emitMany: (es) => {
            events += es.length;
            liveEvents += es.filter((e) => !e.historical).length;
            registry.ingestMany(es);
          }
        },
        historyHours: 24,
        activeWindowMinutes: 30
      });
      const t0 = Date.now();
      await source.start();
      const loadMs = Date.now() - t0;
      registry.finishInitialLoad();
      const tick = setInterval(() => registry.tick(Date.now()), 1000);
      const snapshots: string[] = [];
      const statusSeen = new Map<string, Set<string>>();
      const sample = setInterval(() => {
        for (const a of registry.list()) {
          const s = statusSeen.get(a.id) ?? new Set<string>();
          s.add(`${a.status}/${a.activity}`);
          statusSeen.set(a.id, s);
        }
      }, 500);
      await new Promise((r) => setTimeout(r, seconds * 1000));
      clearInterval(tick);
      clearInterval(sample);
      await source.stop();
      registry.flushUpdates();

      const agents = registry.list().sort((a, b) => (a.sessionId + (a.subagentId ?? '')).localeCompare(b.sessionId + (b.subagentId ?? '')));
      snapshots.push(`config dirs: ${JSON.stringify(source.stats())}`);
      snapshots.push(`initial load: ${loadMs}ms, events total=${events} live=${liveEvents}, tracked files=${source.trackedFiles().length}`);
      snapshots.push(`stats: ${JSON.stringify(registry.stats())}`);
      snapshots.push('agents (final snapshot):');
      for (const a of agents) snapshots.push(`  ${row(a)}`);
      snapshots.push('states observed during the run (non-offline agents):');
      for (const a of agents) {
        if (a.status === 'offline') continue;
        snapshots.push(`  ${a.displayName.padEnd(10)} ${[...(statusSeen.get(a.id) ?? [])].join(', ')}`);
      }
      snapshots.push(`live feed (${feed.length}): ${feed.slice(-25).join(' | ')}`);
      console.log(`\n${snapshots.join('\n')}\n`);
      expect(agents.length).toBeGreaterThan(0);
      registry.dispose();
    },
    (seconds + 30) * 1000
  );
});
