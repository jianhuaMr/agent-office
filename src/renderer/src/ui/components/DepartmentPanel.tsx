/**
 * (WP12) Department settings (docs/OFFICE.md §1.7, §3.4): its name (empty = the folder name),
 * theme (auto or one of six), its spot in the office (a 2×2 minimap: clicking a spot swaps with
 * the department there) and whether the spot is kept. Saved through `departments:edit`.
 */
import { useState } from 'react';
import { DEPARTMENT_THEMES, PERMANENT_AREAS, type DepartmentInfo, type DepartmentTheme } from '@shared/staff';
import type { DepartmentPatch } from '@shared/ipc';
import type { MessageKey } from '../../i18n';
import { departmentById, sortDepartments, staffInDepartment } from '../../store/staff';
import { officeActions, useOffice } from '../../store/store';
import { useT } from '../hooks';
import { localizeError } from '../lib/errors';
import { THEME_COLOR, THEME_ICON } from '../lib/themes';
import { Switch } from './common';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { areaText, StaffReadOnlyNote, useStaffReadOnly } from './TeamPanel';

/** (WP12) a demo department lives in memory only (main: ids start with 'demo-', DEMO_PREFIX) */
export function isDemoDepartment(d: Pick<DepartmentInfo, 'id'>): boolean {
  return d.id.startsWith('demo-');
}

/**
 * (WP12) A demo department never takes a spot a real department holds (main refuses that with
 * staff:demo-area), so that cell is closed; a spot held by another demo department or free stays
 * open.
 */
export function demoCellBlocked(d: Pick<DepartmentInfo, 'id'>, holder: Pick<DepartmentInfo, 'id'> | undefined): boolean {
  return isDemoDepartment(d) && holder !== undefined && holder.id !== d.id && !isDemoDepartment(holder);
}

/** The patch for the fields that changed (area is applied on click, not here). */
export function departmentPatch(
  d: Pick<DepartmentInfo, 'name' | 'folderName' | 'theme' | 'themeSource' | 'pinned'>,
  draft: { name: string; theme: DepartmentTheme | 'auto'; pinned: boolean }
): DepartmentPatch {
  const patch: DepartmentPatch = {};
  const name = draft.name.trim();
  const current = d.name === d.folderName ? '' : d.name;
  if (name !== current) patch.name = name === '' || name === d.folderName ? null : name;
  const theme = d.themeSource === 'auto' ? 'auto' : d.theme;
  if (draft.theme !== theme) patch.theme = draft.theme;
  if (draft.pinned !== d.pinned) patch.pinned = draft.pinned;
  return patch;
}

export function DepartmentPanel({ departmentId, level }: { departmentId: string; level: 1 | 2 }): React.JSX.Element {
  const t = useT();
  const dir = useOffice((s) => s.staff);
  const d = departmentById(dir, departmentId);
  const close = (): void => officeActions().closePanel();
  if (!d) {
    return (
      <Modal title={t('team.settings')} onClose={close} width={420} level={level} testId="department">
        <p className="ao-hint">{t('dept.unknown')}</p>
      </Modal>
    );
  }
  return <DepartmentForm key={d.id} d={d} level={level} />;
}

function DepartmentForm({ d, level }: { d: DepartmentInfo; level: 1 | 2 }): React.JSX.Element {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const dir = useOffice((s) => s.staff);
  const [name, setName] = useState(d.name === d.folderName ? '' : d.name);
  const [theme, setTheme] = useState<DepartmentTheme | 'auto'>(d.themeSource === 'auto' ? 'auto' : d.theme);
  const [pinned, setPinned] = useState(d.pinned);
  const [busy, setBusy] = useState(false);
  const readOnly = useStaffReadOnly();
  const close = (): void => officeActions().closePanel();
  const people = staffInDepartment(dir, d.id).filter((s) => s.kind === 'staff').length;
  const others = sortDepartments(dir?.departments ?? []).filter((x) => x.id !== d.id);
  const holderOf = (area: number): DepartmentInfo | undefined => (d.area === area ? d : others.find((x) => x.area === area));
  const patch = departmentPatch(d, { name, theme, pinned });
  const dirty = Object.keys(patch).length > 0;

  const fail = (err: unknown): void => officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });

  const save = async (): Promise<void> => {
    if (!dirty) {
      close();
      return;
    }
    setBusy(true);
    try {
      const next = await window.office.editDepartment(d.id, patch);
      officeActions().setStaff(next);
      officeActions().pushToast({ level: 'success', text: t('dept.saved') });
      close();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  // without a spot of its own, there is nothing to swap: whoever holds the target spot goes to
  // the temporary group (main: departments:edit), and the hint and the toast say so
  const noSpot = d.area === undefined || d.area >= PERMANENT_AREAS;
  const moveTo = async (area: number): Promise<void> => {
    if (d.area === area || busy) return;
    const bumped = noSpot ? holderOf(area) : undefined;
    setBusy(true);
    try {
      const next = await window.office.editDepartment(d.id, { area });
      officeActions().setStaff(next);
      officeActions().pushToast({
        level: 'success',
        text: bumped ? t('dept.movedBump', { area: areaText(t, area), name: bumped.name }) : t('dept.moved', { area: areaText(t, area) })
      });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t('dept.title', { name: d.name })}
      subtitle={t('dept.people', { n: people })}
      icon={THEME_ICON[d.theme]}
      onClose={close}
      width={560}
      level={level}
      className="ao-dept"
      testId="department"
      footer={
        <>
          <span className="ao-spacer" />
          <button type="button" className="ao-btn ghost" onClick={close}>
            {t('common.cancel')}
          </button>
          <button type="button" className="ao-btn primary" disabled={busy || readOnly} onClick={() => void save()} data-testid="dept-save">
            {t('dept.save')}
          </button>
        </>
      }
    >
      <StaffReadOnlyNote />
      {/* read-only: every field and spot is disabled at once */}
      <fieldset className="ao-fieldset" disabled={readOnly}>
      <div className="ao-dept-form">
        <label className="ao-field">
          <span className="ao-label">{t('dept.name')}</span>
          <input
            className="ao-input"
            value={name}
            maxLength={40}
            placeholder={d.temporary ? t('dept.namePlaceholderTemp', { name: d.folderName }) : t('dept.namePlaceholder', { folder: d.folderName })}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
            data-testid="dept-name"
          />
          {d.temporary ? (
            // the temporary group is not one folder: say where its conversations come from, no path
            <span className="ao-field-hint" data-testid="dept-sources">
              {t('dept.tempSources')}
            </span>
          ) : (
            <span className="ao-field-hint ao-mono-small" title={d.cwd}>
              {t('dept.folder')} · {d.cwd}
            </span>
          )}
        </label>

        <div className="ao-field">
          <span className="ao-label">{t('dept.theme')}</span>
          <div className="ao-dept-themes" role="radiogroup" aria-label={t('dept.theme')}>
            <button
              type="button"
              role="radio"
              aria-checked={theme === 'auto'}
              className={`ao-dept-theme${theme === 'auto' ? ' is-on' : ''}`}
              onClick={() => setTheme('auto')}
              data-testid="dept-theme-auto"
            >
              <Icon name="sparkle" size={14} />
              {d.themeSource === 'auto' ? t('dept.themeAutoNow', { theme: t(`theme.${d.theme}` as MessageKey) }) : t('dept.themeAuto')}
            </button>
            {DEPARTMENT_THEMES.map((th) => (
              <button
                key={th}
                type="button"
                role="radio"
                aria-checked={theme === th}
                className={`ao-dept-theme${theme === th ? ' is-on' : ''}`}
                onClick={() => setTheme(th)}
                data-testid={`dept-theme-${th}`}
              >
                <span style={{ color: THEME_COLOR[th] }}>
                  <Icon name={THEME_ICON[th]} size={14} />
                </span>
                {t(`theme.${th}` as MessageKey)}
              </button>
            ))}
          </div>
        </div>

        <div className="ao-field">
          <span className="ao-label">{t('dept.area')}</span>
          {d.temporary ? (
            <p className="ao-hint">{t('dept.temporary')}</p>
          ) : (
            <>
              <div className="ao-dept-map" data-testid="dept-map">
                {Array.from({ length: PERMANENT_AREAS }, (_, area) => {
                  const holder = holderOf(area);
                  const here = holder?.id === d.id;
                  const realHolds = demoCellBlocked(d, holder);
                  return (
                    <button
                      key={area}
                      type="button"
                      className={`ao-dept-cell${here ? ' is-here' : ''}${holder ? '' : ' is-free'}${holder?.pinned && !here ? ' is-pinned' : ''}`}
                      disabled={busy || here || realHolds || (holder?.pinned === true && !here)}
                      onClick={() => void moveTo(area)}
                      title={
                        realHolds && holder
                          ? t('dept.realHolds', { name: holder.name })
                          : noSpot && holder && !here
                            ? t('dept.bumpHint', { name: holder.name })
                            : areaText(t, area)
                      }
                      data-testid={`dept-cell-${area}`}
                    >
                      <span className="ao-dept-cell-area">{areaText(t, area)}</span>
                      {holder ? (
                        <span className="ao-dept-cell-name">
                          <span style={{ color: THEME_COLOR[holder.theme] }}>
                            <Icon name={THEME_ICON[holder.theme]} size={14} />
                          </span>
                          {holder.name}
                          {holder.pinned ? <Icon name="pin" size={7} /> : null}
                        </span>
                      ) : (
                        <span className="ao-dept-cell-name is-free">{t('dept.areaFree')}</span>
                      )}
                      {here ? <span className="ao-dept-cell-here">{t('dept.here')}</span> : null}
                    </button>
                  );
                })}
              </div>
              <p className="ao-field-hint" data-testid="dept-area-hint">
                {noSpot ? t('dept.areaHintNoSpot') : t('dept.areaHint')}
              </p>
            </>
          )}
        </div>

        {d.temporary ? null : (
          <div className="ao-dept-pin" data-testid="dept-pinned">
            <span className="ao-dept-pin-text">
              <span className="ao-label">{t('dept.pinned')}</span>
              <span className="ao-field-hint">{t('dept.pinnedHint')}</span>
            </span>
            <Switch checked={pinned} onChange={setPinned} label={t('dept.pinned')} />
          </div>
        )}
      </div>
      </fieldset>
    </Modal>
  );
}
