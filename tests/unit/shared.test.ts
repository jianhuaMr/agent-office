import { describe, expect, it } from 'vitest';
import { classifyTool, mayNeedPermission, summarizeToolInput } from '@shared/tools';
import { defaultSettings, sanitizeSettings } from '@shared/settings';
import { agentIdOf } from '@shared/events';
import { cleanIpcError, parseWindowKind } from '../../src/preload/util';
import { createSettingsStore, resolveLocale } from '../../src/main/core/settingsStore';

describe('classifyTool', () => {
  it.each([
    ['Edit', 'writing'],
    ['MultiEdit', 'writing'],
    ['Write', 'writing'],
    ['NotebookEdit', 'writing'],
    ['Read', 'reading'],
    ['Grep', 'searching'],
    ['Glob', 'searching'],
    ['Bash', 'running'],
    ['PowerShell', 'running'],
    ['WebFetch', 'browsing'],
    ['WebSearch', 'browsing'],
    ['Agent', 'delegating'],
    ['Task', 'delegating'],
    ['TodoWrite', 'planning'],
    ['ExitPlanMode', 'planning'],
    ['AskUserQuestion', 'asking']
  ] as const)('%s -> %s', (tool, activity) => {
    expect(classifyTool(tool)).toBe(activity);
  });

  it('falls back to tooling for MCP and unknown tools', () => {
    expect(classifyTool('mcp__github__create_issue')).toBe('tooling');
    expect(classifyTool('SomethingNew')).toBe('tooling');
    expect(classifyTool('')).toBe('tooling');
  });

  it('flags tools that may need permission', () => {
    expect(mayNeedPermission('Bash')).toBe(true);
    expect(mayNeedPermission('mcp__x__y')).toBe(true);
    expect(mayNeedPermission('Read')).toBe(false);
  });
});

describe('summarizeToolInput', () => {
  it('shortens file paths for edit/read tools', () => {
    expect(summarizeToolInput('Edit', { file_path: '/home/me/proj/src/App.tsx' })).toBe('…/src/App.tsx');
    expect(summarizeToolInput('Read', { file_path: 'C:\\work\\proj\\main.ts' })).toBe('…/proj/main.ts');
    expect(summarizeToolInput('Write', { file_path: 'a/b' })).toBe('a/b');
    expect(summarizeToolInput('NotebookEdit', { notebook_path: '/x/y/z.ipynb' })).toBe('…/y/z.ipynb');
  });

  it('prefers description over command for Bash', () => {
    expect(summarizeToolInput('Bash', { command: 'npm test', description: 'Run tests' })).toBe('Run tests');
    expect(summarizeToolInput('Bash', { command: 'npm   test\n --watch' })).toBe('npm test --watch');
  });

  it('summarizes search, browse, delegate, plan and ask tools', () => {
    expect(summarizeToolInput('Grep', { pattern: 'TODO', path: '/src' })).toBe('TODO');
    expect(summarizeToolInput('WebFetch', { url: 'https://example.com/a' })).toBe('https://example.com/a');
    expect(summarizeToolInput('WebSearch', { query: 'electron vite' })).toBe('electron vite');
    expect(summarizeToolInput('Task', { description: 'Explore repo', prompt: 'long…' })).toBe('Explore repo');
    expect(summarizeToolInput('TodoWrite', { todos: [{}, {}, {}] })).toBe('3 todos');
    expect(summarizeToolInput('AskUserQuestion', { questions: [{ question: 'Which DB?' }] })).toBe('Which DB?');
    expect(summarizeToolInput('mcp__github__create_issue', { title: 'x' })).toBe('github.create_issue');
  });

  it('clips long values to 120 chars', () => {
    const out = summarizeToolInput('Bash', { command: 'x'.repeat(500) });
    expect(out.length).toBe(120);
    expect(out.endsWith('…')).toBe(true);
  });

  it('never throws on garbage input', () => {
    const garbage: unknown[] = [null, undefined, 42, 'str', [], [1, 2], { file_path: 42 }, { todos: 'nope' }, { questions: [null] }];
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('boom');
        }
      }
    );
    for (const tool of ['Edit', 'Bash', 'Grep', 'WebFetch', 'Task', 'TodoWrite', 'AskUserQuestion', 'mcp__a__b', 'Weird']) {
      for (const input of [...garbage, hostile]) {
        expect(() => summarizeToolInput(tool, input)).not.toThrow();
        expect(typeof summarizeToolInput(tool, input)).toBe('string');
      }
    }
    expect(summarizeToolInput('Edit', hostile)).toBe('Edit');
  });
});

describe('sanitizeSettings', () => {
  it('returns defaults for non-objects', () => {
    expect(sanitizeSettings(null)).toEqual(defaultSettings());
    expect(sanitizeSettings('x')).toEqual(defaultSettings());
    expect(sanitizeSettings(42)).toEqual(defaultSettings());
  });

  it('deep-merges nested objects onto the base', () => {
    const base = sanitizeSettings({ widget: { enabled: true, scale: 3 }, notifications: { waiting: false } });
    const next = sanitizeSettings({ widget: { alwaysOnTop: false }, dispatch: { model: 'opus' } }, base);
    expect(next.widget).toMatchObject({ enabled: true, scale: 3, alwaysOnTop: false, clickThrough: true });
    expect(next.notifications).toEqual({ waiting: false, finished: true });
    expect(next.dispatch).toMatchObject({ model: 'opus', permissionMode: 'default', roleId: 'fullstack' });
  });

  it('rejects invalid values and clamps numbers', () => {
    const s = sanitizeSettings({
      locale: 'fr',
      demoMode: 'maybe',
      sound: 'yes',
      activeWindowMinutes: -5,
      historyHours: Number.NaN,
      widget: { scale: 7.6, bounds: { x: 1, y: 2, width: 'w', height: 4 } },
      hooks: { port: 80, token: 'bad token!' },
      dispatch: { permissionMode: 'yolo', recentCwds: ['/a', 3, '/b', '/c', '/d', '/e', '/f'] },
      extraConfigDirs: 'nope'
    });
    const d = defaultSettings();
    expect(s.locale).toBe(d.locale);
    expect(s.demoMode).toBe(d.demoMode);
    expect(s.sound).toBe(d.sound);
    expect(s.activeWindowMinutes).toBe(1);
    expect(s.historyHours).toBe(d.historyHours);
    expect(s.widget.scale).toBe(3);
    expect(s.widget.bounds).toBeUndefined();
    expect(s.hooks.port).toBe(1024);
    expect(s.hooks.token).toBe(d.hooks.token);
    expect(s.dispatch.permissionMode).toBe('default');
    expect(s.dispatch.recentCwds).toEqual(['/a', '/b', '/c', '/d', '/e']);
    expect(s.extraConfigDirs).toEqual([]);
  });

  it('merges nicknames; null or empty string deletes', () => {
    const a = sanitizeSettings({ nicknames: { s1: '  Alice  ', s2: 'Bob', s3: 42 } });
    expect(a.nicknames).toEqual({ s1: 'Alice', s2: 'Bob' });
    const b = sanitizeSettings({ nicknames: { s1: null, s2: '', s4: 'Dora' } }, a);
    expect(b.nicknames).toEqual({ s4: 'Dora' });
    expect(sanitizeSettings({ nicknames: { x: 'y'.repeat(50) } }).nicknames.x).toHaveLength(24);
  });

  it('keeps base values for fields not present in the patch', () => {
    const base = sanitizeSettings({ extraConfigDirs: ['/x'], claudeExecutablePath: '/usr/bin/claude' });
    const next = sanitizeSettings({ sound: true }, base);
    expect(next.extraConfigDirs).toEqual(['/x']);
    expect(next.claudeExecutablePath).toBe('/usr/bin/claude');
    expect(sanitizeSettings({ claudeExecutablePath: '  ' }, base).claudeExecutablePath).toBeUndefined();
  });
});

describe('agentIdOf', () => {
  it('builds stable ids', () => {
    expect(agentIdOf({ sessionId: 's' })).toBe('s');
    expect(agentIdOf({ sessionId: 's', subagentId: 'a1' })).toBe('s/a1');
  });
});

describe('preload helpers', () => {
  it('parses the window kind argument', () => {
    expect(parseWindowKind(['electron', '--office-window=widget'])).toBe('widget');
    expect(parseWindowKind(['--office-window=playground'])).toBe('playground');
    expect(parseWindowKind(['--office-window=evil'])).toBe('main');
    expect(parseWindowKind([])).toBe('main');
    expect(parseWindowKind(undefined)).toBe('main');
  });

  it('strips Electron remote-method prefixes from errors', () => {
    const e = cleanIpcError(new Error("Error invoking remote method 'dispatch:start': Error: dispatch is not implemented yet"));
    expect(e.message).toBe('dispatch is not implemented yet');
    expect(cleanIpcError(new Error("Error invoking remote method 'x': TypeError: bad")).message).toBe('bad');
    expect(cleanIpcError('plain').message).toBe('plain');
  });
});

describe('settings store (WP0 in-memory stub)', () => {
  it('updates, notifies on change only, and resolves locale', async () => {
    const store = await createSettingsStore({ systemLocale: () => 'zh-CN' });
    const seen: boolean[] = [];
    const off = store.onChange((s) => seen.push(s.sound));
    expect(store.locale()).toBe('zh-CN');
    store.update({ sound: true });
    store.update({ sound: true });
    off();
    store.update({ sound: false });
    expect(seen).toEqual([true]);
    expect(store.update({ locale: 'en' }).locale).toBe('en');
    expect(store.locale()).toBe('en');
    expect(resolveLocale('auto', 'en-US')).toBe('en');
    expect(resolveLocale('auto', 'zh-TW')).toBe('zh-CN');
  });
});

describe('sanitizeSettings: board mode (v0.3.0)', () => {
  const display = { id: 7, label: 'Second Display', width: 1180, height: 820, scaleFactor: 2 };

  it('defaults to off, no display', () => {
    expect(defaultSettings().board).toEqual({ enabled: false });
    expect(sanitizeSettings({}).board).toEqual({ enabled: false });
  });

  it('keeps a valid display and merges a partial patch over the base', () => {
    const on = sanitizeSettings({ board: { enabled: true, display } });
    expect(on.board).toEqual({ enabled: true, display });
    expect(sanitizeSettings({ board: { enabled: false } }, on).board).toEqual({ enabled: false, display });
    expect(sanitizeSettings({ sound: true }, on).board).toEqual({ enabled: true, display });
  });

  it('drops a malformed display; an explicit null clears it', () => {
    const on = sanitizeSettings({ board: { enabled: true, display } });
    expect(sanitizeSettings({ board: { display: null } }, on).board).toEqual({ enabled: true });
    for (const bad of [{ ...display, id: 1.5 }, { ...display, width: 0 }, { ...display, height: 99_999 }, { ...display, scaleFactor: 20 }, { ...display, label: 7 }, 'x']) {
      expect(sanitizeSettings({ board: { enabled: true, display: bad } }).board).toEqual({ enabled: true });
    }
    expect(sanitizeSettings({ board: { enabled: 'yes' } }).board).toEqual({ enabled: false });
    expect(sanitizeSettings({ board: 'on' }).board).toEqual({ enabled: false });
  });
});
