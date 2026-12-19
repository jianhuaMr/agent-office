/**
 * Unified diff preview of the hooks installer's settings.json change, with its confirm button:
 * install (or update), or (v0.3.0) repair the port of the office's own entries, or remove every
 * entry the office ever wrote ("彻底移除", one diff per settings file it changes).
 */
import { useEffect, useMemo, useState } from 'react';
import type { HooksPreview } from '@shared/types';
import { officeActions, useOffice } from '../../store/store';
import { useT } from '../hooks';
import { localizeError, MIN_HOOKS_CLI_VERSION } from '../lib/errors';
import { diffLines, diffStats, hunkHeader, toHunks, type DiffHunk } from '../lib/lineDiff';
import { otherHooksPaths, prettyPath } from '../lib/platform';
import { Icon } from './Icon';
import { Modal } from './Modal';

export function HooksPreviewModal(): React.JSX.Element {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const env = useOffice((s) => s.env);
  const action = useOffice((s) => s.ui.hooksPreviewAction);
  const [preview, setPreview] = useState<HooksPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'install' | 'uninstall' | 'repair' | null>(null);

  useEffect(() => {
    let alive = true;
    (action === 'install' ? window.office.hooksPreview() : window.office.hooksPreview(action)).then(
      (p) => alive && setPreview(p),
      (err: unknown) => alive && setError(localizeError(err, locale))
    );
    return () => {
      alive = false;
    };
  }, [locale, action]);

  // the primary file first, then (removal) every other file the change touches
  const files = useMemo(
    () =>
      preview
        ? [{ settingsPath: preview.settingsPath, before: preview.before, after: preview.after }, ...(preview.others ?? [])].map((f) => {
            const ops = diffLines(f.before, f.after);
            return { ...f, hunks: toHunks(ops, 3), stats: diffStats(ops) };
          })
        : [],
    [preview]
  );
  const main = files[0];
  const hunks = main?.hunks ?? [];
  const changes = files.reduce((n, f) => n + f.hunks.length, 0);
  const installed = !!env?.hooks.installed;
  // no CLI found, or no parseable version (E2E): allowed, with a warning
  const versionUnknown = !!env && !/\d+\.\d+\.\d+/.test(env.cliVersion ?? '');

  const run = async (kind: 'install' | 'uninstall' | 'repair'): Promise<void> => {
    setBusy(kind);
    setError(null);
    try {
      const status =
        kind === 'install'
          ? await window.office.hooksInstall()
          : kind === 'repair'
            ? await (window.office.hooksRepair ?? window.office.hooksInstall)()
            : await window.office.hooksUninstall();
      const s = officeActions();
      if (env) s.setEnv({ ...env, hooks: status });
      if (status.error) {
        setError(status.error);
        return;
      }
      s.pushToast({
        level: 'success',
        text: kind === 'install' ? t('hooks.installedToast') : kind === 'repair' ? t('hooks.repairedToast') : t('hooks.removedToast')
      });
      s.setHooksPreviewOpen(false);
    } catch (err) {
      setError(localizeError(err, locale));
    } finally {
      setBusy(null);
    }
  };

  const footer = (
    <>
      <span className="ao-kbd-hint">
        <Icon name="shield" size={14} />
        {t('diff.backup')}
      </span>
      <span className="ao-spacer" />
      <button type="button" className="ao-btn ghost" onClick={() => officeActions().setHooksPreviewOpen(false)}>
        {t('common.cancel')}
      </button>
      {action === 'remove' ? (
        <button
          type="button"
          className="ao-btn danger"
          onClick={() => void run('uninstall')}
          disabled={busy !== null || !preview || changes === 0}
          data-testid="hooks-remove-confirm"
        >
          <Icon name="trash" size={14} />
          {t('hooks.removeAll')}
        </button>
      ) : action === 'repair' ? (
        <button
          type="button"
          className="ao-btn primary"
          onClick={() => void run('repair')}
          disabled={busy !== null || !preview || hunks.length === 0}
          data-testid="hooks-repair-confirm"
        >
          <Icon name="refresh" size={14} />
          {t('hooks.repair')}
        </button>
      ) : (
        <button
          type="button"
          className="ao-btn primary"
          onClick={() => void run('install')}
          disabled={busy !== null || !preview || (installed && hunks.length === 0)}
          data-testid="hooks-install"
        >
          <Icon name="plug" size={14} />
          {env?.hooks.updateAvailable ? t('hooks.update.apply') : t('hooks.install')}
        </button>
      )}
    </>
  );

  return (
    <Modal
      title={t('diff.title')}
      icon="eye"
      level={2}
      width={820}
      initialFocus="dialog"
      onClose={() => officeActions().setHooksPreviewOpen(false)}
      footer={footer}
      className="ao-diff-modal"
      testId="hooks-preview-modal"
    >
      {action === 'remove' && preview ? (
        <div className="ao-callout tone-info" data-testid="hooks-remove-note">
          <Icon name="info" size={14} />
          <span>{t('hooks.removeAll.note')}</span>
        </div>
      ) : null}
      {main && preview ? (
        <div className="ao-diff-head">
          <Icon name="folder" size={14} />
          <code title={main.settingsPath}>{prettyPath(main.settingsPath)}</code>
          <span className="ao-diff-stat add">{t('diff.added', { n: main.stats.added })}</span>
          <span className="ao-diff-stat del">{t('diff.removed', { n: main.stats.removed })}</span>
          {preview.transport && action !== 'remove' ? (
            <span className="ao-diff-transport" data-testid="diff-transport" data-transport={preview.transport}>
              {t('diff.transport', { transport: t(`hooks.via.${preview.transport}`) })}
            </span>
          ) : null}
        </div>
      ) : null}
      {preview && action !== 'remove'
        ? otherHooksPaths(env?.hooks).map((o) => (
            <div key={o.path} className="ao-callout tone-info" data-testid="diff-also-found">
              <Icon name="info" size={14} />
              <span title={o.path}>{t('hooks.alsoFound', { path: o.display })}</span>
            </div>
          ))
        : null}
      {preview && versionUnknown && action === 'install' ? (
        <div className="ao-callout tone-warning" data-testid="hooks-version-unknown">
          <Icon name="warning" size={14} />
          <span>{t('diff.versionUnknown', { version: MIN_HOOKS_CLI_VERSION })}</span>
        </div>
      ) : null}
      {preview?.creates ? (
        <div className="ao-callout tone-info">
          <Icon name="info" size={14} />
          <span>{t('diff.creates')}</span>
        </div>
      ) : null}
      {error ? (
        <div className="ao-callout tone-danger" role="alert">
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}
      {!preview && !error ? <p className="ao-muted">{t('common.loading')}</p> : null}
      {preview && changes === 0 ? <p className="ao-muted">{t('diff.noChanges')}</p> : null}
      {hunks.length > 0 ? <DiffView hunks={hunks} /> : null}
      {files.slice(1).map((f) => (
        <div key={f.settingsPath} className="ao-diff-file" data-testid="diff-other-file">
          <div className="ao-diff-head">
            <Icon name="folder" size={14} />
            <code title={f.settingsPath}>{prettyPath(f.settingsPath)}</code>
            <span className="ao-diff-stat add">{t('diff.added', { n: f.stats.added })}</span>
            <span className="ao-diff-stat del">{t('diff.removed', { n: f.stats.removed })}</span>
          </div>
          <DiffView hunks={f.hunks} />
        </div>
      ))}
    </Modal>
  );
}

function DiffView({ hunks }: { hunks: DiffHunk[] }): React.JSX.Element {
  return (
    <div className="ao-diff" role="table" data-testid="diff" tabIndex={0}>
      {hunks.map((h, i) => (
        <div key={i} className="ao-hunk" role="rowgroup">
          <div className="ao-hunk-head" role="row">
            {hunkHeader(h)}
          </div>
          {h.ops.map((op, j) => (
            <div key={j} className={`ao-diff-line op-${op.type}`} role="row">
              <span className="ln">{op.oldLine ?? ''}</span>
              <span className="ln">{op.newLine ?? ''}</span>
              <span className="sign">{op.type === 'add' ? '+' : op.type === 'del' ? '−' : ' '}</span>
              <span className="code">{op.text || ' '}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
