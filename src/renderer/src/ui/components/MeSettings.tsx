/**
 * (v0.3.0) Settings → 我 (docs/OFFICE.md §8.2, §8.5): my name tag, my look (the same wardrobe as
 * the staff's), whether the office watches if the computer is in use, and do-not-disturb (what is
 * on now, in the tray's words, and the optional daily schedule). Everything here is optional: the
 * office needs none of it.
 */
import { useEffect, useMemo, useState } from 'react';
import type { DeepPartial } from '@shared/ipc';
import { defaultDndSettings, defaultMeSettings, hhmmMinutes, ME_NAME_MAX } from '@shared/me';
import type { Locale, Settings } from '@shared/types';
import type { AppearanceOverride } from '@shared/staff';
import { ME_SEED } from '../../engine';
import { officeActions, useOffice } from '../../store/store';
import { useDebouncedCallback, useDraft, useNow, useT } from '../hooks';
import { localizeError } from '../lib/errors';
import { dndText, useMeState } from '../lib/me';
import { isMac } from '../lib/platform';
import { SettingRow, SwitchRow } from './common';
import { Icon } from './Icon';
import { WardrobeEditor } from './WardrobePanel';
import './staff.css';

async function patchSettings(patch: DeepPartial<Settings>, locale: Locale): Promise<void> {
  try {
    officeActions().setSettings(await window.office.updateSettings(patch));
  } catch (err) {
    officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
  }
}

function Group({ title, children }: { title?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="ao-settings-group">
      {title ? <h3>{title}</h3> : null}
      <div className="ao-settings-rows">{children}</div>
    </section>
  );
}

function NameField({ value, onCommit }: { value: string; onCommit: (v: string) => void }): React.JSX.Element {
  const t = useT();
  const [draft, setDraft, resetDraft] = useDraft(value);
  const debounced = useDebouncedCallback(onCommit, 600);
  return (
    <input
      id="set-me-name"
      className="ao-input"
      type="text"
      maxLength={ME_NAME_MAX}
      placeholder={t('me.defaultName')}
      value={draft}
      data-testid="me-name"
      onChange={(e) => {
        setDraft(e.target.value);
        debounced(e.target.value);
      }}
      onBlur={() => {
        onCommit(draft);
        resetDraft();
      }}
    />
  );
}

function TimeField({ id, value, disabled, onCommit }: { id: string; value: string; disabled: boolean; onCommit: (v: string) => void }): React.JSX.Element {
  const [draft, setDraft, resetDraft] = useDraft(value);
  const commit = (v: string): void => {
    if (hhmmMinutes(v) !== null) onCommit(v);
  };
  const debounced = useDebouncedCallback(commit, 500);
  return (
    <input
      id={id}
      className="ao-input ao-time"
      type="time"
      step={60}
      value={draft}
      disabled={disabled}
      data-testid={id}
      onChange={(e) => {
        setDraft(e.target.value);
        debounced(e.target.value);
      }}
      onBlur={() => {
        commit(draft);
        resetDraft();
      }}
    />
  );
}

function MyWardrobe({ appearance, name, locale }: { appearance: AppearanceOverride | undefined; name: string; locale: Locale }): React.JSX.Element {
  const t = useT();
  const [look, setLook] = useState<AppearanceOverride>(() => ({ ...(appearance ?? {}) }));
  const savedKey = JSON.stringify(appearance ?? {});
  // saved elsewhere (another window): start from what is stored
  useEffect(() => setLook(JSON.parse(savedKey) as AppearanceOverride), [savedKey]);
  const dirty = JSON.stringify(look) !== savedKey;
  const save = async (): Promise<void> => {
    // the wardrobe is stored as a whole: {} = as born
    await patchSettings({ me: { appearance: look } }, locale);
    officeActions().pushToast({ level: 'success', text: t('wd.saved') });
  };
  return (
    <div className="ao-me-wardrobe" data-testid="me-wardrobe">
      <WardrobeEditor seed={ME_SEED} name={name} look={look} onLook={setLook} />
      <div className="ao-me-wardrobe-actions">
        <button type="button" className="ao-btn ghost" onClick={() => setLook({})} disabled={Object.keys(look).length === 0} data-testid="me-wardrobe-reset">
          <Icon name="refresh" size={14} />
          {t('wd.reset')}
        </button>
        <span className="ao-spacer" />
        <button type="button" className="ao-btn primary" onClick={() => void save()} disabled={!dirty} data-testid="me-wardrobe-save">
          {t('wd.save')}
        </button>
      </div>
    </div>
  );
}

export function MeTab(): React.JSX.Element {
  const t = useT();
  const s = useOffice((st) => st.settings);
  const locale = useOffice((st) => st.locale);
  const set = (p: DeepPartial<Settings>): void => void patchSettings(p, locale);
  const me = s.me ?? defaultMeSettings();
  const dnd = s.dnd ?? defaultDndSettings();
  const state = useMeState();
  const now = useNow(30_000);
  const line = useMemo(() => dndText(state.dnd, now, locale), [state.dnd, now, locale]);
  const where = t(isMac(window.office.platform) ? 'me.dndWhereMenuBar' : 'me.dndWhereTray');
  const shownName = me.name || t('me.defaultName');
  return (
    <>
      <Group>
        <SettingRow label={t('me.name')} description={t('me.name.desc', { n: ME_NAME_MAX })} htmlFor="set-me-name">
          <NameField value={me.name} onCommit={(v) => set({ me: { name: v } })} />
        </SettingRow>
        <SwitchRow label={t('me.presence')} description={t('me.presence.desc')} checked={me.presence} onChange={(v) => set({ me: { presence: v } })} />
      </Group>
      <Group title={t('me.look')}>
        <MyWardrobe appearance={me.appearance} name={shownName} locale={locale} />
      </Group>
      <Group title={t('me.dnd')}>
        <div className="ao-setting-row">
          <div className="ao-setting-text">
            <span className={`ao-status-line ${line ? 'is-ok' : 'is-unknown'}`} data-testid="me-dnd-line">
              <Icon name={line ? 'check' : 'dots'} size={14} />
              {line ?? t('me.dndOff', { where })}
            </span>
            <div className="ao-setting-desc">{t('me.dnd.desc')}</div>
          </div>
        </div>
        <SwitchRow
          label={t('me.schedule')}
          description={t('me.schedule.desc', { where })}
          checked={dnd.schedule.enabled}
          onChange={(v) => set({ dnd: { schedule: { enabled: v } } })}
        />
        <SettingRow label={t('me.scheduleTime')} htmlFor="me-dnd-start">
          <div className="ao-time-range">
            <TimeField id="me-dnd-start" value={dnd.schedule.start} disabled={!dnd.schedule.enabled} onCommit={(v) => set({ dnd: { schedule: { start: v } } })} />
            <span aria-hidden="true">–</span>
            <TimeField id="me-dnd-end" value={dnd.schedule.end} disabled={!dnd.schedule.enabled} onCommit={(v) => set({ dnd: { schedule: { end: v } } })} />
          </div>
        </SettingRow>
      </Group>
    </>
  );
}
