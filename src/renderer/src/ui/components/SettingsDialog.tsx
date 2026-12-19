/**
 * Settings dialog with tabs: General, Office, Claude, Precise mode (hooks), Desktop widget,
 * About. Every change goes through `updateSettings` (text/number inputs debounced).
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { DeepPartial, PastOfficeSession } from '@shared/ipc';
import type { Locale, LocaleSetting, Settings, UpdateStatus, WidgetForm } from '@shared/types';
import { formatDateTime, formatRelativeTime } from '../../i18n/format';
import type { MessageKey } from '../../i18n';
import { officeActions, SETTINGS_TABS, useOffice, type SettingsTab } from '../../store/store';
import { useDebouncedCallback, useDraft, useNow, useT } from '../hooks';
import { localizeError } from '../lib/errors';
import { CLAUDE_DOCS_URL, HOMEPAGE_URL, isMac, modKey, otherHooksPaths, prettyPath } from '../lib/platform';
import { Badge, Segmented, SettingRow, SwitchRow } from './common';
import { Coverage } from './Coverage';
import { SelfCheck } from './SelfCheck';
import { Icon, LogoMark, type IconName } from './Icon';
import { Modal } from './Modal';
import { BoardSettingsGroup } from '../board/BoardSettings';

const TAB_ICON: Record<SettingsTab, IconName> = {
  general: 'gear',
  office: 'door',
  claude: 'terminal',
  hooks: 'plug',
  widget: 'widget',
  about: 'info'
};

async function patchSettings(patch: DeepPartial<Settings>, locale: Locale): Promise<void> {
  try {
    officeActions().setSettings(await window.office.updateSettings(patch));
  } catch (err) {
    officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
  }
}

function refreshEnv(): void {
  const s = officeActions();
  s.setEnvLoading(true);
  window.office.getEnv(true).then(
    (e) => s.setEnv(e),
    () => s.setEnvLoading(false)
  );
}

export function SettingsDialog({ tab }: { tab: SettingsTab }): React.JSX.Element {
  const t = useT();
  const setTab = (next: SettingsTab): void => officeActions().openDialog({ kind: 'settings', tab: next });
  // fresh env (hooks server status, session counts) whenever the dialog opens
  useEffect(() => {
    window.office.getEnv().then(
      (e) => officeActions().setEnv(e),
      () => undefined
    );
  }, []);
  return (
    <Modal title={t('settings.title')} icon="gear" onClose={() => officeActions().closeDialog()} width={860} className="ao-settings" testId="settings-dialog">
      <div className="ao-settings-layout">
        <nav
          className="ao-tabs"
          role="tablist"
          aria-orientation="vertical"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const i = SETTINGS_TABS.indexOf(tab);
            const next = SETTINGS_TABS[(i + (e.key === 'ArrowDown' ? 1 : SETTINGS_TABS.length - 1)) % SETTINGS_TABS.length];
            if (!next) return;
            setTab(next);
            e.currentTarget.querySelector<HTMLElement>(`[data-testid="settings-tab-${next}"]`)?.focus();
          }}
        >
          {SETTINGS_TABS.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={k === tab}
              tabIndex={k === tab ? 0 : -1}
              data-autofocus={k === tab ? true : undefined}
              className={`ao-tab${k === tab ? ' is-active' : ''}`}
              onClick={() => setTab(k)}
              data-testid={`settings-tab-${k}`}
            >
              <Icon name={TAB_ICON[k]} size={14} />
              {t(`settings.tab.${k}` as MessageKey)}
            </button>
          ))}
        </nav>
        <div className="ao-tab-panel" role="tabpanel">
          {tab === 'general' ? <GeneralTab /> : null}
          {tab === 'office' ? <OfficeTab /> : null}
          {tab === 'claude' ? <ClaudeTab /> : null}
          {tab === 'hooks' ? <HooksTab /> : null}
          {tab === 'widget' ? <WidgetTab /> : null}
          {/* (v0.3.0) board mode on a second display (docs/BOARD.md) */}
          {tab === 'widget' ? <BoardSettingsGroup /> : null}
          {tab === 'about' ? <AboutTab /> : null}
        </div>
      </div>
    </Modal>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode }): React.JSX.Element {
  return (
    <section className="ao-settings-group">
      {title ? <h3>{title}</h3> : null}
      <div className="ao-settings-rows">{children}</div>
    </section>
  );
}

/* ------------------------------------------------------------------ general */

function GeneralTab(): React.JSX.Element {
  const t = useT();
  const s = useOffice((st) => st.settings);
  const locale = useOffice((st) => st.locale);
  const set = (p: DeepPartial<Settings>): void => void patchSettings(p, locale);
  return (
    <>
      <Group>
        <SettingRow label={t('settings.language')}>
          <Segmented<LocaleSetting>
            label={t('settings.language')}
            value={s.locale}
            onChange={(v) => set({ locale: v })}
            options={[
              { value: 'auto', label: t('settings.language.auto') },
              { value: 'zh-CN', label: t('settings.language.zh') },
              { value: 'en', label: t('settings.language.en') }
            ]}
          />
        </SettingRow>
        <SwitchRow label={t('settings.sound')} description={t('settings.sound.desc')} checked={s.sound} onChange={(v) => set({ sound: v })} />
        <SwitchRow
          label={t('settings.reducedMotion')}
          description={t('settings.reducedMotion.desc')}
          checked={s.reducedMotion}
          onChange={(v) => set({ reducedMotion: v })}
        />
        <SwitchRow
          label={t('settings.launchAtLogin')}
          description={t('settings.launchAtLogin.desc')}
          checked={s.launchAtLogin}
          onChange={(v) => set({ launchAtLogin: v })}
        />
      </Group>
      <Group title={t('settings.notifications')}>
        <SwitchRow
          label={t('settings.notify.waiting')}
          description={t('settings.notify.waiting.desc')}
          checked={s.notifications.waiting}
          onChange={(v) => set({ notifications: { waiting: v } })}
        />
        <SwitchRow
          label={t('settings.notify.finished')}
          description={t('settings.notify.finished.desc')}
          checked={s.notifications.finished}
          onChange={(v) => set({ notifications: { finished: v } })}
        />
      </Group>
    </>
  );
}

/* ------------------------------------------------------------------ office */

function NumberField({
  id,
  value,
  min,
  max,
  unit,
  onCommit
}: {
  id: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  onCommit: (v: number) => void;
}): React.JSX.Element {
  const [draft, setDraft, resetDraft] = useDraft(String(value));
  const commit = (raw: string): void => {
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n) || raw.trim() === '') return;
    onCommit(Math.min(max, Math.max(min, n)));
  };
  const debounced = useDebouncedCallback(commit, 500);
  return (
    <div className="ao-number">
      <input
        id={id}
        className="ao-input"
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          debounced(e.target.value);
        }}
        onBlur={() => {
          commit(draft);
          resetDraft();
        }}
      />
      <span className="ao-number-unit">{unit}</span>
    </div>
  );
}

function OfficeTab(): React.JSX.Element {
  const t = useT();
  const s = useOffice((st) => st.settings);
  const locale = useOffice((st) => st.locale);
  const set = (p: DeepPartial<Settings>): void => void patchSettings(p, locale);
  return (
    <Group>
      <SettingRow label={t('settings.activeWindow')} description={t('settings.activeWindow.desc')} htmlFor="set-active">
        <NumberField id="set-active" value={s.activeWindowMinutes} min={1} max={1440} unit={t('settings.unit.minutes')} onCommit={(v) => set({ activeWindowMinutes: v })} />
      </SettingRow>
      <SettingRow label={t('settings.restAfter')} description={t('settings.restAfter.desc')} htmlFor="set-rest">
        <NumberField id="set-rest" value={s.restingAfterMinutes} min={1} max={1440} unit={t('settings.unit.minutes')} onCommit={(v) => set({ restingAfterMinutes: v })} />
      </SettingRow>
      <SettingRow label={t('settings.historyHours')} description={t('settings.historyHours.desc')} htmlFor="set-history">
        <NumberField id="set-history" value={s.historyHours} min={1} max={336} unit={t('settings.unit.hours')} onCommit={(v) => set({ historyHours: v })} />
      </SettingRow>
      <SettingRow label={t('settings.demoMode')} description={t('settings.demoMode.desc')}>
        <Segmented<Settings['demoMode']>
          label={t('settings.demoMode')}
          value={s.demoMode}
          onChange={(v) => set({ demoMode: v })}
          options={[
            { value: 'off', label: t('demo.off') },
            { value: 'auto', label: t('demo.auto') },
            { value: 'on', label: t('demo.on') }
          ]}
        />
      </SettingRow>
    </Group>
  );
}

/* ------------------------------------------------------------------ claude */

function StatusLine({ ok, children }: { ok: boolean | null; children: ReactNode }): React.JSX.Element {
  return (
    <span className={`ao-status-line ${ok === null ? 'is-unknown' : ok ? 'is-ok' : 'is-bad'}`}>
      <Icon name={ok === null ? 'dots' : ok ? 'check' : 'close'} size={14} />
      {children}
    </span>
  );
}

function ClaudeTab(): React.JSX.Element {
  const t = useT();
  const env = useOffice((st) => st.env);
  const envLoading = useOffice((st) => st.envLoading);
  const s = useOffice((st) => st.settings);
  const locale = useOffice((st) => st.locale);
  const [override, setOverride, resetOverride] = useDraft(s.claudeExecutablePath ?? '');
  const commitOverride = useDebouncedCallback((v: string) => {
    void patchSettings({ claudeExecutablePath: v.trim() }, locale).then(() => {
      resetOverride();
      refreshEnv();
    });
  }, 700);

  const extra = s.extraConfigDirs;
  const dirs = env?.configDirs ?? [];
  const listed = new Set(dirs.map((d) => d.path));
  const pendingExtra = extra.filter((p) => !listed.has(p));

  const addDir = async (): Promise<void> => {
    try {
      const dir = await window.office.pickDirectory();
      if (!dir || extra.includes(dir)) return;
      await patchSettings({ extraConfigDirs: [...extra, dir] }, locale);
      refreshEnv();
    } catch (err) {
      officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
    }
  };
  const removeDir = async (dir: string): Promise<void> => {
    await patchSettings({ extraConfigDirs: extra.filter((p) => p !== dir) }, locale);
    refreshEnv();
  };

  return (
    <>
      <Group title={t('settings.cli')}>
        <div className="ao-env-card" data-testid="cli-status">
          <div className="ao-env-head">
            <StatusLine ok={env ? env.cliFound : null}>{env ? (env.cliFound ? t('settings.cli.found') : t('settings.cli.notFound')) : t('settings.cli.checking')}</StatusLine>
            <button type="button" className="ao-btn sm" onClick={refreshEnv} disabled={envLoading}>
              <Icon name="refresh" size={14} />
              {envLoading ? t('settings.cli.checking') : t('settings.cli.recheck')}
            </button>
          </div>
          <dl className="ao-kv">
            <dt>{t('settings.cli.path')}</dt>
            <dd>
              <code>{env?.cliPath ?? '—'}</code>
            </dd>
            <dt>{t('settings.cli.version')}</dt>
            <dd>{env?.cliVersion ?? '—'}</dd>
          </dl>
        </div>
        <SettingRow label={t('settings.cli.override')} description={t('settings.cli.override.desc')} htmlFor="set-cli">
          <input
            id="set-cli"
            className="ao-input mono"
            value={override}
            spellCheck={false}
            placeholder={t('settings.cli.overridePlaceholder')}
            onChange={(e) => {
              setOverride(e.target.value);
              commitOverride(e.target.value);
            }}
          />
        </SettingRow>
      </Group>

      <Group title={t('settings.configDirs')}>
        <p className="ao-group-desc">{t('settings.configDirs.desc')}</p>
        <ul className="ao-dir-list" data-testid="config-dirs">
          {dirs.map((d) => (
            <li key={d.path} className={d.exists ? '' : 'is-missing'}>
              <Icon name="folder" size={14} />
              <code title={d.path}>{prettyPath(d.path)}</code>
              {extra.includes(d.path) ? <Badge tone="violet">{t('settings.configDirs.custom')}</Badge> : null}
              <span className="ao-dir-meta">
                {d.exists ? t('settings.configDirs.sessions', { n: d.sessionCount ?? 0 }) : t('settings.configDirs.missing')}
              </span>
              {extra.includes(d.path) ? (
                <button type="button" className="ao-icon-btn sm" onClick={() => void removeDir(d.path)} title={t('common.remove')} aria-label={t('common.remove')}>
                  <Icon name="trash" size={14} />
                </button>
              ) : null}
            </li>
          ))}
          {pendingExtra.map((p) => (
            <li key={p}>
              <Icon name="folder" size={14} />
              <code title={p}>{prettyPath(p)}</code>
              <Badge tone="violet">{t('settings.configDirs.custom')}</Badge>
              <span className="ao-dir-meta">…</span>
              <button type="button" className="ao-icon-btn sm" onClick={() => void removeDir(p)} title={t('common.remove')} aria-label={t('common.remove')}>
                <Icon name="trash" size={14} />
              </button>
            </li>
          ))}
        </ul>
        <div>
          <button type="button" className="ao-btn sm" onClick={() => void addDir()}>
            <Icon name="plus" size={14} />
            {t('settings.configDirs.add')}
          </button>
        </div>
      </Group>

      <PastSessions />
    </>
  );
}

/**
 * (v0.3.0) Sessions an earlier version started from the office, read-only: a plain note and the
 * list, nothing that acts on a session. Shown only when there are any.
 */
function PastSessions(): React.JSX.Element | null {
  const t = useT();
  const locale = useOffice((st) => st.locale);
  const [list, setList] = useState<PastOfficeSession[]>([]);
  useEffect(() => {
    let live = true;
    window.office.pastOfficeSessions?.().then(
      (l) => {
        if (live) setList(l);
      },
      () => undefined
    );
    return () => {
      live = false;
    };
  }, []);
  if (list.length === 0) return null;
  return (
    <Group title={t('settings.past.title')}>
      <p className="ao-group-desc">{t('settings.past.note')}</p>
      <ul className="ao-past-list" data-testid="past-sessions">
        {list.map((s) => (
          <li key={s.sessionId} data-testid="past-session">
            <div className="ao-past-head">
              <Icon name="folder" size={14} />
              <strong>{s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? s.cwd}</strong>
              <code title={s.cwd}>{prettyPath(s.cwd)}</code>
              <span className="ao-dir-meta">{t('settings.past.started', { time: formatDateTime(s.startedAt, locale) })}</span>
            </div>
            <code className="ao-past-cmd">claude --resume {s.sessionId}</code>
          </li>
        ))}
      </ul>
    </Group>
  );
}

/* ------------------------------------------------------------------ hooks */

function HooksTab(): React.JSX.Element {
  const t = useT();
  const env = useOffice((st) => st.env);
  const locale = useOffice((st) => st.locale);
  const now = useNow(15_000);
  const [busy, setBusy] = useState(false);
  const transportSetting = useOffice((st) => st.settings.hooks.transport);
  const hooks = env?.hooks;
  const state = hooks ? (hooks.installed ? 'installed' : hooks.partial ? 'partial' : 'notInstalled') : null;
  // the hook server had to move to another port: installed hooks point to the old one
  const portMismatch = !!hooks?.error?.startsWith('PORT_MISMATCH:');
  const present = !!hooks && (hooks.installed || hooks.partial);
  // what the note describes: the installed transport, else what an install would write
  const shownTransport = (present ? hooks?.transport : undefined) ?? hooks?.targetTransport;
  const switchPending =
    !!hooks?.installed && !!hooks.transport && !!hooks.targetTransport && hooks.transport !== hooks.targetTransport && !portMismatch;

  // switching while installed → preview the reinstall (our entries replaced in one write)
  const setTransport = async (v: Settings['hooks']['transport']): Promise<void> => {
    await patchSettings({ hooks: { transport: v } }, locale);
    try {
      const fresh = await window.office.getEnv();
      officeActions().setEnv(fresh);
      const h = fresh.hooks;
      if ((h.installed || h.partial) && h.transport !== h.targetTransport) officeActions().setHooksPreviewOpen(true);
    } catch {
      /* env refresh failed: the status row stays as it was */
    }
  };

  const uninstall = async (): Promise<void> => {
    setBusy(true);
    try {
      const status = await window.office.hooksUninstall();
      if (env) officeActions().setEnv({ ...env, hooks: status });
      officeActions().pushToast({ level: 'success', text: t('hooks.uninstalledToast') });
    } catch (err) {
      officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ao-hooks-hero">
        <div className="ao-hooks-art" aria-hidden="true">
          <Icon name="plug" size={28} />
        </div>
        <div>
          <h3>{t('hooks.title')}</h3>
          <p>{t('hooks.intro')}</p>
        </div>
      </div>
      <div className="ao-callout tone-info">
        <Icon name="shield" size={14} />
        <div>
          <p>{t('hooks.edits', { path: hooks?.settingsPath ? prettyPath(hooks.settingsPath) : '~/.claude/settings.json' })}</p>
          {otherHooksPaths(hooks).map((o) => (
            <p key={o.path} title={o.path} data-testid="hooks-also-found">
              {t('hooks.alsoFound', { path: o.display })}
            </p>
          ))}
          <p className="ao-dim-small">{t('hooks.local')}</p>
        </div>
      </div>
      <Group>
        <SettingRow label={t('hooks.status')}>
          {state ? (
            <span className={`ao-hook-state is-${state}`} data-testid="hooks-state">
              <span className="ao-dot" />
              {t(`hooks.${state}` as MessageKey)}
              {present && hooks?.transport ? ` · ${t(`hooks.via.${hooks.transport}`)}` : ''}
            </span>
          ) : (
            '—'
          )}
        </SettingRow>
        <SettingRow label={t('hooks.transport')} description={t('hooks.transport.desc')}>
          <Segmented<Settings['hooks']['transport']>
            label={t('hooks.transport')}
            value={transportSetting}
            onChange={(v) => void setTransport(v)}
            options={[
              { value: 'auto', label: t('hooks.transport.auto') },
              { value: 'command', label: t('hooks.transport.command') },
              { value: 'http', label: t('hooks.transport.http') }
            ]}
          />
        </SettingRow>
        {shownTransport ? (
          <p className="ao-hooks-transport-note ao-dim-small" data-testid="hooks-transport-note" data-transport={shownTransport}>
            {t(`hooks.transport.note.${shownTransport}`)}
          </p>
        ) : null}
        <SettingRow label={t('hooks.server')}>
          <span className="ao-dim">
            {hooks?.serverRunning ? t('hooks.serverRunning', { port: hooks.port ?? '?' }) : t('hooks.serverStopped')}
          </span>
        </SettingRow>
        <SettingRow label={t('hooks.lastEvent')}>
          <span className="ao-dim">{hooks?.lastEventAt ? formatRelativeTime(hooks.lastEventAt, now, locale) : t('hooks.never')}</span>
        </SettingRow>
      </Group>
      {portMismatch ? (
        <div className="ao-callout tone-warning" role="alert" data-testid="hooks-port-mismatch">
          <Icon name="warning" size={14} />
          <div>
            <b>{t('hooks.portChanged.title')}</b>
            <p>{t('hooks.portChanged.body', { port: hooks?.port ?? '?' })}</p>
            <button type="button" className="ao-btn sm" onClick={() => officeActions().setHooksPreviewOpen(true, 'repair')} data-testid="hooks-repair">
              <Icon name="refresh" size={14} />
              {t('hooks.repair.open')}
            </button>
          </div>
        </div>
      ) : switchPending && hooks?.transport && hooks.targetTransport ? (
        <div className="ao-callout tone-warning" role="alert" data-testid="hooks-switch-pending">
          <Icon name="warning" size={14} />
          <div>
            <b>{t('hooks.switch.title')}</b>
            <p>{t('hooks.switch.body', { from: t(`hooks.via.${hooks.transport}`), to: t(`hooks.via.${hooks.targetTransport}`) })}</p>
            <button type="button" className="ao-btn sm" onClick={() => officeActions().setHooksPreviewOpen(true)}>
              <Icon name="refresh" size={14} />
              {t('hooks.reinstall')}
            </button>
          </div>
        </div>
      ) : hooks?.error ? (
        <div className="ao-callout tone-danger" role="alert">
          <Icon name="warning" size={14} />
          <span className="ao-mono-small">{hooks.error}</span>
        </div>
      ) : null}
      {hooks?.updateAvailable && !portMismatch && !switchPending ? (
        // one quiet line, only here: the update is written only after its preview is confirmed
        <div className="ao-callout tone-info" data-testid="hooks-update">
          <Icon name="info" size={14} />
          <div>
            <b>{t('hooks.update.title')}</b>
            <p>{t('hooks.update.body')}</p>
            <button type="button" className="ao-btn sm" onClick={() => officeActions().setHooksPreviewOpen(true)} data-testid="hooks-update-preview">
              <Icon name="eye" size={14} />
              {t('hooks.update.preview')}
            </button>
          </div>
        </div>
      ) : null}
      <div className="ao-hooks-actions">
        <button type="button" className="ao-btn primary" onClick={() => officeActions().setHooksPreviewOpen(true)} data-testid="hooks-preview">
          <Icon name="eye" size={14} />
          {t('hooks.preview')}
        </button>
        {hooks && (hooks.installed || hooks.partial) ? (
          <button type="button" className="ao-btn ghost" onClick={() => void uninstall()} disabled={busy}>
            <Icon name="trash" size={14} />
            {t('hooks.uninstall')}
          </button>
        ) : null}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ widget */

function WidgetTab(): React.JSX.Element {
  const t = useT();
  const w = useOffice((st) => st.settings.widget);
  const locale = useOffice((st) => st.locale);
  const set = (p: DeepPartial<Settings['widget']>): void => void patchSettings({ widget: p }, locale);
  const toggle = async (enabled: boolean): Promise<void> => {
    try {
      await window.office.setWidgetEnabled(enabled);
    } catch (err) {
      officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
    }
  };
  return (
    <Group>
      <SwitchRow label={t('widget.enable')} description={t('widget.enable.desc')} checked={w.enabled} onChange={(v) => void toggle(v)} />
      <SettingRow label={t('widget.form')} description={t('widget.form.desc')}>
        <Segmented<WidgetForm>
          label={t('widget.form')}
          value={w.form}
          onChange={(v) => set({ form: v, placed: true })}
          options={(['office', 'roster', 'pill'] as const).map((f) => ({ value: f, label: t(`widget.form.${f}`) }))}
        />
      </SettingRow>
      <SettingRow label={t('widget.rosterMax')} description={t('widget.rosterMax.desc')}>
        <Segmented<number>
          label={t('widget.rosterMax')}
          value={w.rosterMax}
          onChange={(v) => set({ rosterMax: v })}
          options={[4, 6, 8, 10, 12].map((n) => ({ value: n, label: t('widget.rosterMax.unit', { n }) }))}
        />
      </SettingRow>
      <SwitchRow label={t('widget.awayDigest')} description={t('widget.awayDigest.desc')} checked={w.awayDigest} onChange={(v) => set({ awayDigest: v })} />
      <SwitchRow label={t('widget.alwaysOnTop')} description={t('widget.alwaysOnTop.desc')} checked={w.alwaysOnTop} onChange={(v) => set({ alwaysOnTop: v })} />
      <SwitchRow label={t('widget.clickThrough')} description={t('widget.clickThrough.desc')} checked={w.clickThrough} onChange={(v) => set({ clickThrough: v })} />
      <SettingRow label={t('widget.scale')} description={t('widget.scale.desc')}>
        <Segmented<number>
          label={t('widget.scale')}
          value={w.scale}
          onChange={(v) => set({ scale: v })}
          options={[1, 2, 3].map((n) => ({ value: n, label: `${n}×` }))}
        />
      </SettingRow>
    </Group>
  );
}

/* ------------------------------------------------------------------ about */

const RELEASES_URL = 'https://github.com/jianhuaMr/agent-office/releases/latest';

function updateLine(u: UpdateStatus, t: ReturnType<typeof useT>): string | null {
  const version = u.version ?? '?';
  switch (u.state) {
    case 'checking':
      return t('update.checking');
    case 'none':
      return t('update.none');
    case 'available':
    case 'downloading':
      return t('update.downloading', { version, percent: u.percent ?? 0 });
    case 'ready':
      return t('update.ready', { version });
    case 'error':
      return t('update.error', { error: u.error ?? '' });
    case 'idle':
      return null;
  }
}

function UpdateGroup(): React.JSX.Element {
  const t = useT();
  const s = useOffice((st) => st.settings);
  const locale = useOffice((st) => st.locale);
  const appVersion = useOffice((st) => st.appVersion);
  const [u, setU] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    let live = true;
    const off = window.office.onUpdateStatus((next) => setU(next));
    window.office.getUpdateStatus().then(
      (next) => live && setU(next),
      () => undefined
    );
    return () => {
      live = false;
      off();
    };
  }, []);
  const check = (): void => {
    window.office.checkForUpdates().then(setU, (err: unknown) => officeActions().pushToast({ level: 'error', text: localizeError(err, locale) }));
  };
  const line = u ? updateLine(u, t) : null;
  return (
    <Group title={t('update.title')}>
      <SettingRow label={t('update.current')}>
        <span className="ao-update-status" data-testid="update-status">
          <span className="ao-dim">v{u?.currentVersion || appVersion || '—'}</span>
          {line ? (
            <StatusLine ok={u?.state === 'none' || u?.state === 'ready' ? true : u?.state === 'error' ? false : null}>{line}</StatusLine>
          ) : null}
        </span>
      </SettingRow>
      <div className="ao-about-links">
        {u && !u.supported ? (
          <>
            <span className="ao-dim-small">{t('update.unsupported')}</span>
            <button type="button" className="ao-btn sm" onClick={() => void window.office.openExternal(RELEASES_URL)}>
              <Icon name="external" size={14} />
              {t('update.openReleases')}
            </button>
          </>
        ) : u?.state === 'ready' ? (
          <button type="button" className="ao-btn sm primary" onClick={() => void window.office.installUpdate()}>
            <Icon name="refresh" size={14} />
            {t('update.install')}
          </button>
        ) : (
          <button
            type="button"
            className="ao-btn sm"
            disabled={!u || u.state === 'checking' || u.state === 'available' || u.state === 'downloading'}
            onClick={check}
          >
            <Icon name="refresh" size={14} />
            {t('update.check')}
          </button>
        )}
      </div>
      <SwitchRow
        label={t('update.auto')}
        description={t('update.auto.desc')}
        checked={s.autoUpdate}
        disabled={u ? !u.supported : false}
        onChange={(v) => void patchSettings({ autoUpdate: v }, locale)}
      />
    </Group>
  );
}

function AboutTab(): React.JSX.Element {
  const t = useT();
  const version = useOffice((st) => st.appVersion);
  const mod = modKey(window.office.platform);
  const alt = isMac(window.office.platform) ? '⌥' : 'Alt';
  const shortcuts: [string[], MessageKey][] = [
    [['/'], 'shortcut.search'],
    [['F'], 'shortcut.follow'],
    [['0'], 'shortcut.reset'],
    [['[', ']'], 'shortcut.prevNext'],
    [['Esc'], 'shortcut.escape'],
    [[mod, alt, 'Shift', 'O'], 'shortcut.toggleWindow']
  ];
  return (
    <>
      <div className="ao-about-hero">
        <LogoMark size={64} />
        <div>
          <h3>Agent Office</h3>
          <p>{t('about.tagline')}</p>
          <p className="ao-dim-small">{t('about.version', { version: version || '—' })}</p>
        </div>
      </div>
      <div className="ao-callout tone-teal">
        <Icon name="shield" size={14} />
        <div>
          <b>{t('about.privacy')}</b>
          <p>{t('about.privacyBody')}</p>
        </div>
      </div>
      <Group title={t('cov.title')}>
        <Coverage />
      </Group>
      <Group title={t('sc.title')}>
        <SelfCheck />
      </Group>
      <UpdateGroup />
      <div className="ao-about-links">
        <button type="button" className="ao-btn sm" onClick={() => void window.office.openExternal(CLAUDE_DOCS_URL)}>
          <Icon name="external" size={14} />
          {t('about.docs')}
        </button>
        <button type="button" className="ao-btn sm" onClick={() => void window.office.openExternal(HOMEPAGE_URL)}>
          <Icon name="external" size={14} />
          {t('about.homepage')}
        </button>
      </div>
      <Group title={t('about.shortcuts')}>
        <ul className="ao-shortcuts">
          {shortcuts.map(([keys, label]) => (
            <li key={label}>
              <span>{t(label)}</span>
              <span className="ao-keys">
                {keys.map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </Group>
    </>
  );
}
