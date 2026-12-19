/**
 * (WP12) The wardrobe (docs/OFFICE.md §1.6): hair style and colour, top, trousers, shoes,
 * accessory and its colour, beard — each switched left / right, previewed live as the pixel
 * figure the office draws (at ease and at work). Every choice starts at "as born" (the seed's
 * own look); a saved override applies in the office, the widget and every avatar.
 * Skin tone is not offered: it is part of the person, not of the clothes (and the panel says so).
 */
import { useMemo, useState } from 'react';
import type { AppearanceOverride } from '@shared/staff';
import { APPEARANCE_CHOICES } from '../../engine';
import type { MessageKey, TFunction } from '../../i18n';
import { staffById } from '../../store/staff';
import { officeActions, officeStore, useOffice } from '../../store/store';
import { localizeStaffError } from '../lib/errors';
import { useT } from '../hooks';
import { Figure } from '../widget/Figure';
import { Avatar } from './common';
import { Icon } from './Icon';
import { StaffReadOnlyNote, useStaffReadOnly } from './TeamPanel';
import { Modal } from './Modal';

type Dim = 'hairStyle' | 'hair' | 'shirt' | 'pants' | 'shoes' | 'accessory' | 'accColor' | 'beard';
export const WARDROBE_DIMS: readonly Dim[] = ['hairStyle', 'hair', 'shirt', 'pants', 'shoes', 'accessory', 'accColor', 'beard'];

/** The values of one dimension, "as born" (undefined) first. */
export function choicesOf(dim: Dim): readonly (string | number | boolean | undefined)[] {
  switch (dim) {
    case 'hairStyle':
      return [undefined, ...APPEARANCE_CHOICES.hairStyle];
    case 'accessory':
      return [undefined, ...APPEARANCE_CHOICES.accessory];
    case 'beard':
      return [undefined, true, false];
    default:
      return [undefined, ...APPEARANCE_CHOICES[dim].map((_, i) => i)];
  }
}

/** Step a dimension left (-1) or right (+1), wrapping around. */
export function stepChoice(look: AppearanceOverride, dim: Dim, dir: 1 | -1): AppearanceOverride {
  const list = choicesOf(dim);
  const i = Math.max(0, list.indexOf(look[dim]));
  const v = list[(i + dir + list.length) % list.length];
  const next: AppearanceOverride = { ...look };
  if (v === undefined) delete next[dim];
  else (next as Record<string, unknown>)[dim] = v;
  return next;
}

function swatchOf(dim: Dim, v: unknown): string | null {
  if (typeof v !== 'number') return null;
  if (dim === 'hair' || dim === 'shirt' || dim === 'pants' || dim === 'shoes' || dim === 'accColor') return APPEARANCE_CHOICES[dim][v] ?? null;
  return null;
}

function valueLabel(dim: Dim, v: unknown, t: TFunction): string {
  if (v === undefined) return t('wd.natural');
  if (dim === 'hairStyle') return t(`wd.hs.${String(v)}` as MessageKey);
  if (dim === 'accessory') return t(`wd.acc.${String(v)}` as MessageKey);
  if (dim === 'beard') return v ? t('wd.yes') : t('wd.no');
  return t('wd.colorN', { n: Number(v) + 1 });
}

export function WardrobePanel({ staffId, level }: { staffId: string; level: 1 | 2 }): React.JSX.Element {
  const t = useT();
  const staff = useOffice((s) => staffById(s.staff, staffId));
  const [look, setLook] = useState<AppearanceOverride>(() => ({ ...(staff?.appearance ?? {}) }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readOnly = useStaffReadOnly();
  const close = (): void => officeActions().closePanel();
  const preview = useMemo(() => (Object.keys(look).length ? look : undefined), [look]);

  if (!staff) {
    return (
      <Modal title={t('pf.wardrobe')} onClose={close} width={420} level={level} testId="wardrobe">
        <p className="ao-hint">{t('pf.unknown')}</p>
      </Modal>
    );
  }

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      officeActions().mergeStaffInfo(await window.office.editStaff(staff.id, { appearance: preview ?? null }));
      officeActions().pushToast({ level: 'success', text: t('wd.saved') });
      close();
    } catch (err) {
      setError(localizeStaffError(err, officeStore.getState().locale));
    } finally {
      setBusy(false);
    }
  };

  const footer = (
    <>
      <button type="button" className="ao-btn ghost" onClick={() => setLook({})} disabled={!preview} data-testid="wardrobe-reset">
        <Icon name="refresh" size={14} />
        {t('wd.reset')}
      </button>
      <span className="ao-spacer" />
      {error ? <span className="ao-field-error">{error}</span> : null}
      <button type="button" className="ao-btn ghost" onClick={close}>
        {t('common.cancel')}
      </button>
      <button type="button" className="ao-btn primary" onClick={() => void save()} disabled={busy || readOnly} data-testid="wardrobe-save">
        {t('wd.save')}
      </button>
    </>
  );

  return (
    <Modal title={t('wd.title', { name: staff.name })} icon="shirt" onClose={close} width={640} level={level} footer={footer} className="ao-wardrobe" testId="wardrobe">
      <StaffReadOnlyNote />
      <WardrobeEditor seed={staff.seed} name={staff.name} look={look} onLook={setLook} />
    </Modal>
  );
}

/**
 * (v0.3.0) The wardrobe itself: the live preview (at ease, at work, the portrait) and one row per
 * dimension. Used by a person's wardrobe panel and by Settings → 我 (my own figure).
 */
export function WardrobeEditor({
  seed,
  name,
  look,
  onLook
}: {
  seed: number;
  name: string;
  look: AppearanceOverride;
  onLook: (next: AppearanceOverride) => void;
}): React.JSX.Element {
  const t = useT();
  const preview = useMemo(() => (Object.keys(look).length ? look : undefined), [look]);
  return (
    <div className="ao-wd">
      <div className="ao-wd-preview" data-testid="wardrobe-preview">
        <div className="ao-wd-stage">
          <figure>
            <Figure seed={seed} pose="idle" height={112} appearance={preview} marker={false} />
            <figcaption>{t('wd.idle')}</figcaption>
          </figure>
          <figure>
            <Figure seed={seed} pose="work" height={112} appearance={preview} marker={false} />
            <figcaption>{t('wd.work')}</figcaption>
          </figure>
        </div>
        <div className="ao-wd-portrait">
          <Avatar seed={seed} size={48} appearance={preview} />
          <span>{name}</span>
        </div>
      </div>
      <div className="ao-wd-rows">
        {WARDROBE_DIMS.map((dim) => {
          const v = look[dim];
          const sw = swatchOf(dim, v);
          return (
            <div className="ao-wd-row" key={dim} data-dim={dim}>
              <span className="ao-wd-label">{t(`wd.${dim}` as MessageKey)}</span>
              <button type="button" className="ao-icon-btn sm" aria-label={`${t(`wd.${dim}` as MessageKey)} · ${t('wd.prev')}`} onClick={() => onLook(stepChoice(look, dim, -1))}>
                <Icon name="chevronLeft" size={14} />
              </button>
              <span className={`ao-wd-value${v === undefined ? ' is-natural' : ''}`} data-testid={`wardrobe-${dim}`}>
                {sw ? <i className="ao-wd-swatch" style={{ background: sw }} /> : null}
                {valueLabel(dim, v, t)}
              </span>
              <button
                type="button"
                className="ao-icon-btn sm"
                aria-label={`${t(`wd.${dim}` as MessageKey)} · ${t('wd.next')}`}
                data-testid={`wardrobe-next-${dim}`}
                onClick={() => onLook(stepChoice(look, dim, 1))}
              >
                <Icon name="chevronRight" size={14} />
              </button>
            </div>
          );
        })}
        <p className="ao-hint ao-wd-skin">
          <Icon name="info" size={14} />
          {t('wd.skin')}
        </p>
      </div>
    </div>
  );
}
