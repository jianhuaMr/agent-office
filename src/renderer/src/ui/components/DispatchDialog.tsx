/**
 * Dispatch dialog (DESIGN §4.7): task, working directory, role, model, permission mode,
 * optional name. Pre-flight from getEnv(): install guidance when the CLI is missing,
 * SDK error when unavailable. Submit → dispatch → select + focus the new agent.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentSnapshot, DispatchPermissionMode, DispatchSpec, Locale, RolePreset } from '@shared/types';
import type { StaffPreview } from '@shared/ipc';
import { officeActions, useOffice } from '../../store/store';
import { useT } from '../hooks';
import { localizeError } from '../lib/errors';
import { CLAUDE_DOCS_URL, installCommands, modEnter, prettyPath } from '../lib/platform';
import { Avatar, CommandLine, Segmented } from './common';
import { Icon } from './Icon';
import { Modal } from './Modal';

const MODELS = ['default', 'opus', 'sonnet', 'haiku'] as const;
const PERMISSION_MODES: DispatchPermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];

function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * What the dispatch preview depends on among the agents: who is here and in which status
 * (a string, so the dialog re-asks only when that changes, not on every live update).
 */
export function presenceKey(agents: Record<string, AgentSnapshot>): string {
  return Object.values(agents)
    .filter((a) => a.status !== 'offline')
    .map((a) => `${a.id}:${a.status}`)
    .sort()
    .join(',');
}

export function DispatchDialog(): React.JSX.Element {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const settings = useOffice((s) => s.settings);
  const roles = useOffice((s) => s.roles);
  const env = useOffice((s) => s.env);
  const envLoading = useOffice((s) => s.envLoading);
  const platform = window.office.platform;

  const defaults = settings.dispatch;
  const [prompt, setPrompt] = useState('');
  const [cwd, setCwd] = useState(defaults.recentCwds[0] ?? '');
  const [roleId, setRoleId] = useState(defaults.roleId);
  const [model, setModel] = useState(defaults.model || 'default');
  const [mode, setMode] = useState<DispatchPermissionMode>(defaults.permissionMode);
  const [confirmBypass, setConfirmBypass] = useState(false);
  // (WP12) who will take it: the department's free staff member, or a new hire (staff:preview)
  const [preview, setPreview] = useState<StaffPreview | 'loading' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);

  // fresh pre-flight every time the dialog opens
  useEffect(() => {
    const s = officeActions();
    s.setEnvLoading(true);
    window.office.getEnv().then(
      (e) => s.setEnv(e),
      () => s.setEnvLoading(false)
    );
  }, []);

  // ask again when the folder changes, and when the directory or who is free changes (debounced);
  // only a new folder shows "loading", a refresh keeps the last answer until the new one arrives
  const staffDir = useOffice((s) => s.staff);
  const busyKey = useOffice((s) => presenceKey(s.agents));
  const lastCwd = useRef<string | null>(null);
  useEffect(() => {
    const dir = cwd.trim();
    if (!dir) {
      lastCwd.current = null;
      setPreview(null);
      return;
    }
    let live = true;
    if (lastCwd.current !== dir) setPreview('loading');
    lastCwd.current = dir;
    const timer = setTimeout(() => {
      window.office.previewStaff(dir).then(
        (p) => {
          if (live) setPreview(p);
        },
        () => {
          if (live) setPreview(null);
        }
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [cwd, staffDir, busyKey]);

  // pick a valid role once roles arrive
  useEffect(() => {
    if (roles.length > 0 && !roles.some((r) => r.id === roleId)) setRoleId(roles[0]?.id ?? '');
  }, [roles, roleId]);

  const recheck = (): void => {
    const s = officeActions();
    s.setEnvLoading(true);
    window.office.getEnv(true).then(
      (e) => s.setEnv(e),
      () => s.setEnvLoading(false)
    );
  };

  const pick = async (): Promise<void> => {
    try {
      const dir = await window.office.pickDirectory(cwd || undefined);
      if (dir) setCwd(dir);
    } catch (err) {
      setError(localizeError(err, locale));
    }
  };

  const cliMissing = !!env && !env.cliFound;
  const sdkMissing = !!env && env.cliFound && !env.sdkAvailable;
  const blocked = cliMissing || sdkMissing || (!env && envLoading);
  const problems = {
    prompt: !prompt.trim(),
    cwd: !cwd.trim(),
    confirm: mode === 'bypassPermissions' && !confirmBypass
  };
  const invalid = problems.prompt || problems.cwd || problems.confirm;

  const submit = async (): Promise<void> => {
    setAttempted(true);
    if (blocked || invalid || submitting) return;
    setSubmitting(true);
    setError(null);
    const spec: DispatchSpec = {
      prompt: prompt.trim(),
      cwd: cwd.trim(),
      roleId: roleId || undefined,
      model,
      permissionMode: mode
    };
    try {
      const { agentId } = await window.office.dispatch(spec);
      const s = officeActions();
      s.selectWhenAvailable(agentId);
      // Show the new agent's detail (approvals land there), also in the narrow / collapsed layout.
      s.setDrawerOpen(true);
      if (s.ui.panelCollapsed) s.setPanelCollapsed(false);
      s.closeDialog();
      s.pushToast({ level: 'success', text: t('dispatch.started'), agentId });
    } catch (err) {
      setError(localizeError(err, locale));
    } finally {
      setSubmitting(false);
    }
  };

  const cwdOptions = useMemo(() => {
    const list = [...defaults.recentCwds];
    if (cwd && !list.includes(cwd)) list.unshift(cwd);
    return list;
  }, [defaults.recentCwds, cwd]);

  const footer = (
    <>
      <span className="ao-kbd-hint">{t('dispatch.hint', { shortcut: modEnter(platform) })}</span>
      <span className="ao-spacer" />
      <button type="button" className="ao-btn ghost" onClick={() => officeActions().closeDialog()}>
        {t('common.cancel')}
      </button>
      <button
        type="submit"
        form="ao-dispatch-form"
        className="ao-btn primary"
        disabled={blocked || submitting || (attempted && invalid)}
        data-testid="dispatch-submit"
      >
        <Icon name="send" size={14} />
        {submitting ? t('dispatch.submitting') : t('dispatch.submit')}
      </button>
    </>
  );

  return (
    <Modal
      title={t('dispatch.title')}
      subtitle={t('dispatch.subtitle')}
      icon="plus"
      onClose={() => officeActions().closeDialog()}
      width={760}
      footer={footer}
      className="ao-dispatch"
      testId="dispatch-dialog"
    >
      {/* (v0.2.1) dispatch is being retired: the work belongs in the user's own AI tools */}
      <div className="ao-callout tone-warning" data-testid="dispatch-retiring">
        <Icon name="warning" size={14} />
        <span>{t('dispatch.retiring')}</span>
      </div>
      {!env && envLoading ? (
        <div className="ao-callout tone-info">
          <Icon name="refresh" size={14} />
          <span>{t('dispatch.checking')}</span>
        </div>
      ) : null}
      {cliMissing ? <NoCliCallout platform={platform} onRecheck={recheck} checking={envLoading} /> : null}
      {sdkMissing ? (
        <div className="ao-callout tone-danger" role="alert">
          <Icon name="warning" size={14} />
          <div>
            <b>{t('dispatch.noSdk.title')}</b>
            {env?.sdkError ? <p className="ao-mono-small">{env.sdkError}</p> : null}
          </div>
        </div>
      ) : null}

      <form
        id="ao-dispatch-form"
        className="ao-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          }
        }}
      >
        <div className="ao-field">
          <label htmlFor="ao-dispatch-prompt">{t('dispatch.prompt')}</label>
          <textarea
            id="ao-dispatch-prompt"
            className={`ao-input${attempted && problems.prompt ? ' is-invalid' : ''}`}
            rows={4}
            value={prompt}
            maxLength={20000}
            data-autofocus
            placeholder={t('dispatch.promptPlaceholder')}
            onChange={(e) => setPrompt(e.target.value)}
          />
          {attempted && problems.prompt ? <span className="ao-field-error">{t('dispatch.needPrompt')}</span> : null}
        </div>

        <div className="ao-field">
          <label htmlFor="ao-dispatch-cwd">{t('dispatch.cwd')}</label>
          <div className="ao-input-row">
            <div className={`ao-select-wrap${attempted && problems.cwd ? ' is-invalid' : ''}`}>
              <Icon name="folder" size={14} />
              <select
                id="ao-dispatch-cwd"
                className="ao-select"
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                title={cwd}
              >
                {cwd ? null : <option value="">{t('dispatch.cwdPlaceholder')}</option>}
                {cwdOptions.map((c) => (
                  <option key={c} value={c}>
                    {prettyPath(c)}
                  </option>
                ))}
              </select>
              <Icon name="chevronDown" size={14} className="ao-select-caret" />
            </div>
            <button type="button" className="ao-btn" onClick={() => void pick()}>
              {t('dispatch.pick')}
            </button>
          </div>
          {attempted && problems.cwd ? <span className="ao-field-error">{t('dispatch.needCwd')}</span> : null}
          {preview ? (
            <p className={`ao-dispatch-who${preview === 'loading' ? ' is-pending' : ''}`} data-testid="dispatch-preview" aria-live="polite">
              <Icon name={preview !== 'loading' && preview.staffName ? 'user' : 'plus'} size={14} />
              {preview === 'loading'
                ? t('dispatch.preview.loading')
                : preview.staffName
                  ? t('dispatch.preview.staff', { name: preview.staffName, dept: preview.departmentName })
                  : t('dispatch.preview.hire', { dept: preview.departmentName })}
            </p>
          ) : null}
        </div>

        {roles.length > 0 ? (
          <div className="ao-field">
            <span className="ao-label">{t('dispatch.role')}</span>
            <div className="ao-role-grid" role="radiogroup" aria-label={t('dispatch.role')}>
              {roles.map((r) => (
                <RoleCard key={r.id} role={r} locale={locale} selected={r.id === roleId} onSelect={() => setRoleId(r.id)} />
              ))}
            </div>
          </div>
        ) : null}

        <div className="ao-field">
          <span className="ao-label">{t('dispatch.model')}</span>
          <Segmented
            label={t('dispatch.model')}
            value={(MODELS as readonly string[]).includes(model) ? model : 'default'}
            onChange={setModel}
            options={MODELS.map((m) => ({ value: m, label: t(`model.${m}`) }))}
          />
        </div>

        <div className="ao-field">
          <span className="ao-label">{t('dispatch.permission')}</span>
          <div className="ao-radio-list" role="radiogroup" aria-label={t('dispatch.permission')}>
            {PERMISSION_MODES.map((m) => (
              <label key={m} className={`ao-radio${mode === m ? ' is-checked' : ''}${m === 'bypassPermissions' ? ' is-danger' : ''}`}>
                <input type="radio" name="ao-perm" value={m} checked={mode === m} onChange={() => setMode(m)} />
                <span className="ao-radio-mark" aria-hidden="true" />
                <span className="ao-radio-text">
                  <span className="ao-radio-title">
                    {t(`perm.${m}`)}
                    {m === 'default' ? <span className="ao-badge tone-teal">{t('perm.recommended')}</span> : null}
                  </span>
                  <span className="ao-radio-desc">{t(`perm.${m}.desc`)}</span>
                </span>
              </label>
            ))}
          </div>
          {mode === 'bypassPermissions' ? (
            <div className="ao-callout tone-danger" role="alert">
              <Icon name="warning" size={14} />
              <div>
                <p>{t('dispatch.bypassWarning')}</p>
                <label className="ao-check">
                  <input type="checkbox" checked={confirmBypass} onChange={(e) => setConfirmBypass(e.target.checked)} />
                  <span>{t('dispatch.bypassConfirm')}</span>
                </label>
                {attempted && problems.confirm ? <span className="ao-field-error">{t('dispatch.needConfirm')}</span> : null}
              </div>
            </div>
          ) : null}
        </div>

        {error ? (
          <div className="ao-callout tone-danger" role="alert" data-testid="dispatch-error">
            <Icon name="warning" size={14} />
            <span>{error}</span>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

function RoleCard({
  role,
  locale,
  selected,
  onSelect
}: {
  role: RolePreset;
  locale: Locale;
  selected: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button type="button" role="radio" aria-checked={selected} className={`ao-role${selected ? ' is-selected' : ''}`} onClick={onSelect}>
      <Avatar seed={seedOf(`role:${role.id}`)} size={32} colorHint={role.colorHint} />
      <span className="ao-role-text">
        <b>{role.name[locale]}</b>
        <span>{role.description[locale]}</span>
      </span>
      {selected ? (
        <span className="ao-role-check">
          <Icon name="check" size={7} />
        </span>
      ) : null}
    </button>
  );
}

export function NoCliCallout({
  platform,
  onRecheck,
  checking
}: {
  platform: string;
  onRecheck: () => void;
  checking: boolean;
}): React.JSX.Element {
  const t = useT();
  const cmds = installCommands(platform);
  const copy = (text: string): void => {
    void window.office.copyText(text).then(() => officeActions().pushToast({ level: 'success', text: t('common.copied') }));
  };
  return (
    <div className="ao-callout tone-warning ao-nocli" role="alert" data-testid="no-cli">
      <Icon name="warning" size={14} />
      <div className="ao-nocli-body">
        <b>{t('dispatch.noCli.title')}</b>
        <p>{t('dispatch.noCli.body')}</p>
        <CommandLine command={cmds.native} onCopy={() => copy(cmds.native)} />
        <p className="ao-dim-small">{t('dispatch.noCli.npm')}</p>
        <CommandLine command={cmds.npm} onCopy={() => copy(cmds.npm)} />
        <div className="ao-nocli-actions">
          <button type="button" className="ao-btn sm" onClick={() => void window.office.openExternal(CLAUDE_DOCS_URL)}>
            <Icon name="external" size={14} />
            {t('dispatch.noCli.docs')}
          </button>
          <button type="button" className="ao-btn sm" onClick={onRecheck} disabled={checking}>
            <Icon name="refresh" size={14} />
            {checking ? t('settings.cli.checking') : t('dispatch.noCli.recheck')}
          </button>
        </div>
      </div>
    </div>
  );
}
