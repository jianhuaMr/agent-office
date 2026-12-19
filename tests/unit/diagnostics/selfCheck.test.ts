/**
 * Self-check: the transcript scan (counts by entrance and kind, time windows, bounds), the four
 * lights, the app facts, and the PRIVACY GUARD — the object sent to the renderer and the text the
 * copy button produces are built from a synthetic setup whose paths, cwd, prompts, session ids,
 * branch and user names all carry sentinel strings, and none of them may appear in either.
 */
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { selfCheckLights, sessionsScanCutShort, type SelfCheck } from '@shared/selfCheck';
import { classifyHook, HookCounters } from '../../../src/main/diagnostics/hookCounters';
import { appFacts, buildSelfCheck, cleanVersion } from '../../../src/main/diagnostics/selfCheck';
import { readEntrypoint, scanTranscripts } from '../../../src/main/diagnostics/transcriptScan';
import { tempDir } from '../core/helpers';

/*
 * The copied text comes from renderer modules (DOM-typed project); they are pure and loaded at
 * run time, typed by the signatures used here.
 */
type TFunction = (key: string, params?: Record<string, string | number>) => string;
const RENDERER = ['../../../src/renderer/src/i18n', '../../../src/renderer/src/ui/lib/selfCheckText'];
const [i18n, textLib] = (await Promise.all(RENDERER.map((p) => import(/* @vite-ignore */ p)))) as [
  { translate(locale: 'zh-CN' | 'en', key: string, params?: Record<string, string | number>): string },
  {
    selfCheckText(sc: SelfCheck, t: TFunction, locale: 'zh-CN' | 'en', now: number): string;
    lightLine(key: keyof SelfCheck['lights'], sc: SelfCheck, t: TFunction, locale: 'zh-CN' | 'en', now: number): string;
  }
];
const { translate } = i18n;
const { selfCheckText, lightLine } = textLib;

const NOW = new Date(2026, 4, 20, 15, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const S = {
  user: 'SENTINELUSERNAME',
  host: 'SENTINELHOSTNAME',
  project: 'SENTINELPROJECT',
  cwd: 'SENTINELCWDPATH',
  prompt: 'SENTINELPROMPTTEXT',
  reply: 'SENTINELREPLYTEXT',
  session: 'SENTINELSESSIONID',
  branch: 'SENTINELBRANCH',
  file: 'SENTINELFILENAME',
  token: 'SENTINELHOOKTOKEN'
};
const SENTINELS = Object.values(S);

const roots: string[] = [];
afterEach(() => {
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
});

function line(rec: Record<string, unknown>): string {
  return JSON.stringify(rec) + '\n';
}

/** A synthetic transcript: a user prompt and a reply, every identifying field a sentinel. */
function transcript(sessionId: string, entrypoint: string | undefined): string {
  const base = {
    sessionId,
    cwd: `/home/${S.user}/${S.project}/${S.cwd}`,
    gitBranch: S.branch,
    version: '2.1.0',
    userType: 'external',
    ...(entrypoint ? { entrypoint } : {})
  };
  return (
    line({ type: 'summary', summary: `${S.reply} ${S.file}.xlsx` }) +
    line({ ...base, type: 'user', uuid: `u-${sessionId}`, timestamp: new Date(NOW).toISOString(), message: { role: 'user', content: `${S.prompt} ${S.host}` } }) +
    line({ ...base, type: 'assistant', uuid: `a-${sessionId}`, timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: S.reply }] } })
  );
}

function write(path: string, content: string, ageMs: number): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  const t = (NOW - ageMs) / 1000;
  utimesSync(path, t, t);
}

/** <root>/home/<user>/.claude with sessions of several entrances and ages, plus an extra dir. */
function setup(): { home: string; extra: string; missing: string } {
  const root = tempDir(`ao-selfcheck-${S.user}-`);
  roots.push(root);
  const home = join(root, 'home', S.user, '.claude');
  const proj = join(home, 'projects', `-home-${S.user}-${S.project}`);
  write(join(proj, `${S.session}-1.jsonl`), transcript(`${S.session}-1`, 'cli'), 1 * HOUR);
  write(join(proj, `${S.session}-2.jsonl`), transcript(`${S.session}-2`, 'claude-desktop'), 2 * HOUR);
  write(join(proj, `${S.session}-3.jsonl`), transcript(`${S.session}-3`, undefined), 3 * HOUR);
  write(join(proj, `${S.session}-4.jsonl`), transcript(`${S.session}-4`, 'cli'), 3 * DAY);
  write(join(proj, `${S.session}-5.jsonl`), transcript(`${S.session}-5`, 'cli'), 10 * DAY); // outside 7 days
  write(join(proj, `${S.session}-1`, 'subagents', `agent-${S.file}.jsonl`), transcript(`${S.session}-1`, 'cli'), 1 * HOUR);
  // a hostile entrypoint value is reduced to "other"
  write(join(proj, `${S.session}-6.jsonl`), transcript(`${S.session}-6`, `/Users/${S.user}/${S.project}`), 5 * HOUR);
  // not transcripts
  write(join(proj, `${S.file}.txt`), S.prompt, 1 * HOUR);
  const extra = join(root, 'work', S.project, '.claude-extra');
  mkdirSync(join(extra, 'projects'), { recursive: true });
  return { home, extra, missing: join(root, `gone-${S.user}`) };
}

async function fullSelfCheck(): Promise<SelfCheck> {
  const { home, extra, missing } = setup();
  const scan = await scanTranscripts(
    [
      { path: home, origin: 'home' },
      { path: extra, origin: 'extra' },
      { path: missing, origin: 'extra' }
    ],
    { now: NOW }
  );
  const counters = await HookCounters.open({ filePath: '', now: () => NOW });
  const hookBase = {
    session_id: `${S.session}-2`,
    cwd: `/home/${S.user}/${S.cwd}`,
    transcript_path: `/home/${S.user}/.claude/projects/${S.project}/${S.session}-2.jsonl`,
    permission_mode: 'default'
  };
  const bodies = [
    { ...hookBase, hook_event_name: 'UserPromptSubmit', prompt: `${S.prompt} ${S.token}`, source: 'sdk', session_title: S.project },
    { ...hookBase, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `cat /home/${S.user}/${S.file}` }, tool_use_id: 't1' },
    { ...hookBase, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: `${S.user} needs to approve ${S.file}` },
    { ...hookBase, hook_event_name: 'Stop', last_assistant_message: S.reply }
  ];
  for (const b of bodies) counters.accepted(classifyHook(b), 'claude-desktop', NOW - 10 * 60_000);
  counters.accepted(classifyHook({ ...hookBase, session_id: S.session, hook_event_name: 'UserPromptSubmit', prompt: S.prompt }), undefined, NOW - 5 * 60_000);
  counters.rejected('bad-token', NOW - 60_000);
  return buildSelfCheck({
    now: NOW,
    app: appFacts({ version: '0.3.0', platform: 'darwin', systemVersion: '15.4.1', arch: 'arm64', electron: '39.2.0', packaged: true }),
    cli: { found: true, version: '2.1.347' },
    scan,
    hooks: { installed: true, partial: false, transport: 'command', ports: [47821], serverRunning: true, serverPort: 47821 },
    counts: counters.snapshot(NOW),
    // (v0.3.0) a part that failed at startup; a code that is not a short token is never passed on
    startup: [
      { step: 'staff', error: 'EISDIR' },
      { step: 'hooks', error: `/home/${S.user}/${S.project}` }
    ]
  });
}

const tz = (locale: 'zh-CN' | 'en'): TFunction => (k, p) => translate(locale, k, p);

describe('transcript scan', () => {
  it('counts files and sessions by window, kind and entrance; missing dirs are reported, never named', async () => {
    const sc = await fullSelfCheck();
    expect(sc.dirs).toEqual([
      { kind: 'home', index: 1, exists: true, readable: true, files24h: 5, files7d: 6 },
      { kind: 'extra', index: 1, exists: true, readable: true, files24h: 0, files7d: 0 },
      { kind: 'extra', index: 2, exists: false, readable: false, files24h: 0, files7d: 0 }
    ]);
    const by = (list: SelfCheck['sessions']['last24h']) => Object.fromEntries(list.map((e) => [String(e.entrypoint), [e.main, e.subagent]]));
    expect(by(sc.sessions.last24h)).toEqual({ cli: [1, 1], 'claude-desktop': [1, 0], null: [1, 0], other: [1, 0] });
    expect(by(sc.sessions.last7d)).toEqual({ cli: [2, 1], 'claude-desktop': [1, 0], null: [1, 0], other: [1, 0] });
    expect(sc.sessions.truncated).toBe(false);
  });

  it('stops at its bounds and says so', async () => {
    const { home } = setup();
    const few = await scanTranscripts([{ path: home, origin: 'home' }], { now: NOW, maxFiles: 2 });
    expect(few.sessions.truncated).toBe(true);
    const heads = await scanTranscripts([{ path: home, origin: 'home' }], { now: NOW, maxHeads: 1 });
    expect(heads.sessions.truncated).toBe(true);
    expect(heads.sessions.last7d.reduce((n, e) => n + e.main + e.subagent, 0)).toBe(1);
  });

  it('keeps a cut walk apart from the head cap; the cap inside the last 24 h is told apart too', async () => {
    const { home } = setup();
    const dirs = [{ path: home, origin: 'home' as const }];
    const few = await scanTranscripts(dirs, { now: NOW, maxFiles: 2 });
    expect(few.sessions).toMatchObject({ truncated: true, walkCut: true });
    // 6 files of the last 7 days, 5 of them from the last 24 h: a cap of 5 drops only the older one
    const older = await scanTranscripts(dirs, { now: NOW, maxHeads: 5 });
    expect(older.sessions).toMatchObject({ truncated: true, walkCut: false, headsCapped: true, headsCappedIn24h: false });
    expect(older.sessions.last24h).toEqual((await scanTranscripts(dirs, { now: NOW })).sessions.last24h);
    const today = await scanTranscripts(dirs, { now: NOW, maxHeads: 4 });
    expect(today.sessions).toMatchObject({ truncated: true, walkCut: false, headsCapped: true, headsCappedIn24h: true });
    const all = await scanTranscripts(dirs, { now: NOW });
    expect(all.sessions).toMatchObject({ truncated: false, walkCut: false, headsCapped: false, headsCappedIn24h: false });
  });

  /** a config dir with `old` stale projects (3 sessions each, 20 days old) and the given fresh ones */
  function bigDir(name: string, old: number, fresh: { project: string; ageMs: number }[]): string {
    const root = tempDir(`ao-scan-${name}-`);
    roots.push(root);
    const dir = join(root, '.claude');
    const stamp = (p: string, ageMs: number): void => {
      const t = (NOW - ageMs) / 1000;
      utimesSync(p, t, t);
    };
    for (let i = 0; i < old; i++) {
      const proj = join(dir, 'projects', `-old-${String(i).padStart(3, '0')}`);
      for (let j = 0; j < 3; j++) write(join(proj, `old-${i}-${j}.jsonl`), transcript(`old-${i}-${j}`, 'cli'), 20 * DAY);
      stamp(proj, 20 * DAY);
    }
    for (const f of fresh) {
      const proj = join(dir, 'projects', f.project);
      write(join(proj, `${f.project}-new.jsonl`), transcript(`${f.project}-new`, 'cli'), f.ageMs);
      stamp(proj, f.ageMs);
    }
    stamp(join(dir, 'projects'), HOUR);
    return dir;
  }

  it('the bound drops OLD projects: today’s session is found however the folder listing is ordered', async () => {
    // fresh projects named to sort first, last and in the middle of the listing
    const dir = bigDir('order', 40, [
      { project: '-aaa-first', ageMs: HOUR },
      { project: '-old-020x', ageMs: 2 * HOUR },
      { project: '-zzz-last', ageMs: 3 * HOUR }
    ]);
    // 1 projects listing + 43 project stats (under half the bound) + per fresh project 1 listing + 1 stat,
    // then old projects (4 operations each) until the bound: about a dozen of the 40 are reached
    const res = await scanTranscripts([{ path: dir, origin: 'home' }], { now: NOW, maxFiles: 100 });
    expect(res.sessions.truncated).toBe(true);
    expect(res.dirs[0]).toMatchObject({ files24h: 3, files7d: 3 });
    expect(res.sessions.last24h).toEqual([{ entrypoint: 'cli', main: 3, subagent: 0 }]);
  });

  it('every readable dir gets its share of the bound: a second dir is not starved by a big first one', async () => {
    const home = bigDir('home', 60, []);
    const env = bigDir('env', 0, [{ project: '-work', ageMs: HOUR }]);
    const extra = bigDir('extra', 0, [{ project: '-more', ageMs: 2 * HOUR }]);
    const res = await scanTranscripts(
      [
        { path: home, origin: 'home' },
        { path: env, origin: 'env' },
        { path: extra, origin: 'extra' }
      ],
      { now: NOW, maxFiles: 90 }
    );
    expect(res.sessions.truncated).toBe(true); // the home dir alone needs 1 + 60 + 60 * 4 operations
    expect(res.dirs.map((d) => [d.kind, d.files24h])).toEqual([
      ['home', 0],
      ['env', 1],
      ['extra', 1]
    ]);
    // what the small dirs do not use goes to the next ones: nothing is cut when it all fits
    const roomy = await scanTranscripts([{ path: env, origin: 'env' }, { path: home, origin: 'home' }], { now: NOW, maxFiles: 1000 });
    expect(roomy.sessions.truncated).toBe(false);
  });

  it('directory listings count against the bound too (session folders without files)', async () => {
    const root = tempDir('ao-scan-subdirs-');
    roots.push(root);
    const proj = join(root, '.claude', 'projects', '-p');
    for (let i = 0; i < 50; i++) mkdirSync(join(proj, `session-${i}`, 'subagents'), { recursive: true });
    const res = await scanTranscripts([{ path: join(root, '.claude'), origin: 'home' }], { now: NOW, maxFiles: 20 });
    expect(res.sessions.truncated).toBe(true);
    const all = await scanTranscripts([{ path: join(root, '.claude'), origin: 'home' }], { now: NOW, maxFiles: 100 });
    expect(all.sessions.truncated).toBe(false);
  });

  it('reads the entrypoint from complete lines of the head only', async () => {
    const root = tempDir('ao-head-');
    roots.push(root);
    const f = join(root, 'a.jsonl');
    writeFileSync(f, line({ type: 'summary' }) + line({ type: 'user', entrypoint: 'sdk-ts' }));
    expect(await readEntrypoint(f)).toBe('sdk-ts');
    writeFileSync(f, line({ type: 'user' }));
    expect(await readEntrypoint(f)).toBeNull();
    // the entrypoint record is cut by the head limit: not read
    writeFileSync(f, line({ type: 'user', pad: 'x'.repeat(100), entrypoint: 'cli' }));
    expect(await readEntrypoint(f, 60)).toBeNull();
    expect(await readEntrypoint(join(root, 'nope.jsonl'))).toBeNull();
  });
});

describe('self-check facts', () => {
  it('hook counts by entrance; the four lights; app facts', async () => {
    const sc = await fullSelfCheck();
    expect(sc.precise.last7d.events).toEqual({ UserPromptSubmit: 2, PreToolUse: 1, Notification: 1, Stop: 1 });
    expect(sc.precise.last7d.promptSources).toEqual({ 'claude-desktop': { sdk: 1 }, '-': { '(none)': 1 } });
    expect(sc.precise.last7d.waiting).toEqual({ 'claude-desktop': 1 });
    expect(sc.precise.last7d.rejected).toEqual({ 'bad-token': 1 });
    expect(sc.precise.waitingEntrances).toEqual(['claude-desktop']);
    expect(sc.lights).toEqual({ sessions: 'green', entrypoints: 'amber', live: 'green', waiting: 'green' });
    expect(sc.app).toEqual({ version: '0.3.0', os: 'macOS', osMajor: '15', arch: 'arm64', electron: '39.2.0', packaged: true });
    expect(sc.cli).toEqual({ found: true, version: '2.1.347' });
  });

  it('lights: grey means no data yet, amber only for something to look at', () => {
    const base = {
      generatedAt: NOW,
      app: appFacts({ version: '0.3.0', platform: 'linux', arch: 'x64', packaged: false }),
      cli: { found: false },
      dirs: [{ kind: 'env' as const, index: 1, exists: true, readable: true, files24h: 0, files7d: 0 }],
      sessions: { last24h: [], last7d: [], truncated: false },
      precise: {
        installed: false,
        partial: false,
        hookPorts: [],
        serverRunning: false,
        sinceStart: { events: {}, rejected: {}, promptSources: {}, waiting: {} },
        last7d: { events: {}, rejected: {}, promptSources: {}, waiting: {} },
        waitingEntrances: []
      }
    };
    expect(selfCheckLights(base)).toEqual({ sessions: 'grey', entrypoints: 'grey', live: 'grey', waiting: 'grey' });
    expect(selfCheckLights({ ...base, dirs: [{ ...base.dirs[0]!, exists: false, readable: false }] }).sessions).toBe('amber');
    const withSessions = { ...base, sessions: { last24h: [{ entrypoint: 'cli', main: 2, subagent: 0 }], last7d: [], truncated: false } };
    expect(selfCheckLights(withSessions)).toMatchObject({ sessions: 'green', entrypoints: 'green', live: 'grey' });
    // installed, sessions today, no event at all: the hooks do not reach the office
    const installed = { ...withSessions, precise: { ...base.precise, installed: true, serverRunning: true, serverPort: 47821, hookPorts: [47821] } };
    expect(selfCheckLights(installed).live).toBe('amber');
    expect(selfCheckLights({ ...installed, precise: { ...installed.precise, lastEventAt: NOW - HOUR } }).live).toBe('green');
    expect(selfCheckLights({ ...installed, precise: { ...installed.precise, lastEventAt: NOW - HOUR, serverPort: 47822 } }).live).toBe('amber');
    expect(selfCheckLights({ ...installed, precise: { ...installed.precise, lastEventAt: NOW - HOUR, serverRunning: false } }).live).toBe('amber');
    // an event two days ago, nothing installed now: not "live", no guess either
    expect(selfCheckLights({ ...base, precise: { ...base.precise, lastEventAt: NOW - 2 * DAY } }).live).toBe('grey');
    // a recent event, but precise mode uninstalled since (server stopped, or still running): never green
    const uninstalled = { ...base, precise: { ...base.precise, lastEventAt: NOW - HOUR } };
    expect(selfCheckLights(uninstalled).live).toBe('grey');
    expect(selfCheckLights({ ...withSessions, precise: uninstalled.precise }).live).toBe('grey');
    expect(selfCheckLights({ ...uninstalled, precise: { ...uninstalled.precise, serverRunning: true, serverPort: 47821 } }).live).toBe('grey');
    const unSc: SelfCheck = { ...uninstalled, lights: selfCheckLights(uninstalled) };
    expect(lightLine('live', unSc, tz('zh-CN'), 'zh-CN', NOW)).toContain('精准模式没安装');
    expect(lightLine('live', unSc, tz('en'), 'en', NOW)).toMatch(/^Precise mode is not installed/);
    expect(selfCheckLights({ ...base, precise: { ...base.precise, lastWaitingAt: NOW - 9 * DAY } }).waiting).toBe('green');
  });

  it('lights: a scan cut short that found no session today is uncertain (amber, says so), never "no data yet"', () => {
    const cut = {
      generatedAt: NOW,
      app: appFacts({ version: '0.3.0', platform: 'linux', arch: 'x64', packaged: false }),
      cli: { found: false },
      dirs: [{ kind: 'home' as const, index: 1, exists: true, readable: true, files24h: 0, files7d: 0 }],
      sessions: { last24h: [], last7d: [{ entrypoint: 'cli', main: 4, subagent: 0 }], truncated: true },
      precise: {
        installed: false,
        partial: false,
        hookPorts: [],
        serverRunning: false,
        sinceStart: { events: {}, rejected: {}, promptSources: {}, waiting: {} },
        last7d: { events: {}, rejected: {}, promptSources: {}, waiting: {} },
        waitingEntrances: []
      }
    };
    const lights = selfCheckLights(cut);
    expect(lights).toMatchObject({ sessions: 'amber', entrypoints: 'amber' });
    const sc: SelfCheck = { ...cut, lights };
    expect(lightLine('sessions', sc, tz('zh-CN'), 'zh-CN', NOW)).toBe(translate('zh-CN', 'sc.sessions.amberCut'));
    expect(lightLine('entrypoints', sc, tz('en'), 'en', NOW)).toBe(translate('en', 'sc.entrypoints.amberCut'));
    expect(lightLine('sessions', sc, tz('en'), 'en', NOW)).toMatch(/stopped early/);
    // found some today despite the cut: certain, green
    expect(selfCheckLights({ ...cut, sessions: { ...cut.sessions, last24h: [{ entrypoint: 'cli', main: 1, subagent: 0 }] } }).sessions).toBe('green');
    // not cut: grey as before; no readable dir: amber for that reason, not "cut short"
    expect(selfCheckLights({ ...cut, sessions: { ...cut.sessions, truncated: false } })).toMatchObject({ sessions: 'grey', entrypoints: 'grey' });
    const noDir = { ...cut, dirs: [{ ...cut.dirs[0]!, exists: false, readable: false }] };
    const noDirSc: SelfCheck = { ...noDir, lights: selfCheckLights(noDir) };
    expect(noDirSc.lights.sessions).toBe('amber');
    expect(lightLine('sessions', noDirSc, tz('zh-CN'), 'zh-CN', NOW)).toBe(translate('zh-CN', 'sc.sessions.amber'));
  });

  it('lights: only the head cap reached by older files leaves "none today" certain (grey, not amber)', () => {
    const base = {
      generatedAt: NOW,
      app: appFacts({ version: '0.3.0', platform: 'linux', arch: 'x64', packaged: false }),
      cli: { found: false },
      dirs: [{ kind: 'home' as const, index: 1, exists: true, readable: true, files24h: 0, files7d: 900 }],
      precise: {
        installed: false,
        partial: false,
        hookPorts: [],
        serverRunning: false,
        sinceStart: { events: {}, rejected: {}, promptSources: {}, waiting: {} },
        last7d: { events: {}, rejected: {}, promptSources: {}, waiting: {} },
        waitingEntrances: []
      }
    };
    const sessions = (over: Partial<SelfCheck['sessions']>): SelfCheck['sessions'] => ({
      last24h: [{ entrypoint: 'cli', main: 0, subagent: 3 }],
      last7d: [{ entrypoint: 'cli', main: 40, subagent: 760 }],
      truncated: true,
      ...over
    });
    const capOnly = { ...base, sessions: sessions({ walkCut: false, headsCapped: true, headsCappedIn24h: false }) };
    expect(sessionsScanCutShort(capOnly)).toBe(false);
    expect(selfCheckLights(capOnly)).toMatchObject({ sessions: 'grey', entrypoints: 'grey' });
    // the walk cut short, or the cap inside the last 24 h: uncertain
    expect(selfCheckLights({ ...base, sessions: sessions({ walkCut: true, headsCapped: true, headsCappedIn24h: false }) })).toMatchObject({ sessions: 'amber', entrypoints: 'amber' });
    expect(selfCheckLights({ ...base, sessions: sessions({ walkCut: false, headsCapped: true, headsCappedIn24h: true }) })).toMatchObject({ sessions: 'amber', entrypoints: 'amber' });
    // an older result without the fields: `truncated` as before
    expect(sessionsScanCutShort({ ...base, sessions: sessions({}) })).toBe(true);
  });

  it('app facts keep versions and names short and generic', () => {
    expect(appFacts({ version: '0.3.0', platform: 'win32', systemVersion: '10.0.22631', arch: 'x64', electron: '39.2.0', packaged: true })).toMatchObject({ os: 'Windows', osMajor: '10' });
    expect(appFacts({ version: 'x', platform: 'some platform', systemVersion: 'n/a', arch: 'a b', packaged: false })).toEqual({
      version: 'unknown',
      os: 'unknown',
      arch: 'unknown',
      electron: 'unknown',
      packaged: false
    });
    expect(cleanVersion('2.1.347 (Claude Code)')).toBeUndefined();
    expect(cleanVersion('v2.1.347')).toBe('2.1.347');
  });
});

describe('privacy guard', () => {
  it('neither the self-check object nor the copied text contains a path, prompt, id, branch or name', async () => {
    const sc = await fullSelfCheck();
    const json = JSON.stringify(sc);
    const texts = [selfCheckText(sc, tz('zh-CN'), 'zh-CN', NOW), selfCheckText(sc, tz('en'), 'en', NOW)];
    for (const out of [json, ...texts]) {
      for (const s of SENTINELS) expect(out, `leaked ${s}`).not.toContain(s);
      // no absolute paths of any kind
      expect(out).not.toMatch(/\/home\/|\/Users\/|[A-Za-z]:\\\\|\/tmp\/|\/private\//);
    }
    // and it does say something: the counts are there
    expect(texts[0]).toContain('claude-desktop');
    expect(texts[0]).toContain('UserPromptSubmit 2');
    expect(texts[0]).toContain('~/.claude');
    expect(texts[1]).toContain('macOS 15');
    // (v0.3.0) the parts that failed at startup: one plain line each, code only
    expect(sc.startup).toEqual([
      { step: 'staff', error: 'EISDIR' },
      { step: 'hooks', error: 'error' }
    ]);
    expect(texts[0]).toContain('员工名册没能读取，这次的改动不会保存 (EISDIR)');
    expect(texts[1]).toContain('The local server of precise mode could not start; no live signals this time (error)');
  });

  it('(v0.3.0) no startup failures: no startup field, no startup lines', () => {
    const sc = buildSelfCheck({
      now: NOW,
      app: appFacts({ version: '0.3.0', platform: 'linux', arch: 'x64', packaged: false }),
      cli: { found: false },
      scan: { dirs: [], sessions: { last24h: [], last7d: [], truncated: false } },
      hooks: { installed: false, partial: false, ports: [], serverRunning: false },
      counts: { sinceStart: { events: {}, rejected: {}, promptSources: {}, waiting: {} }, last7d: { events: {}, rejected: {}, promptSources: {}, waiting: {} }, waitingEntrances: [] },
      startup: []
    });
    expect(sc.startup).toBeUndefined();
    expect(selfCheckText(sc, tz('zh-CN'), 'zh-CN', NOW)).not.toContain('这次启动时没成功的部分');
  });
});
