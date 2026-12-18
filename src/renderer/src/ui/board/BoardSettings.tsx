/**
 * Settings → 桌面挂件 tab: the board mode section (docs/BOARD.md §2): an on/off switch, the display
 * picker (label + size, from `board:displays`) and one status line. Everything goes through
 * `setBoard`, the same main-process controller the tray item uses.
 */
import { useCallback, useEffect, useState } from 'react';
import type { BoardDisplayOption, BoardDisplayRef, BoardStatus } from '@shared/types';
import type { TFunction } from '../../i18n';
import { officeActions, useOffice } from '../../store/store';
import { SettingRow, SwitchRow } from '../components/common';
import { Icon } from '../components/Icon';
import { useT } from '../hooks';
import { localizeError } from '../lib/errors';

type Choice = number | 'auto';

export function displayName(d: Pick<BoardDisplayRef, 'id' | 'label' | 'width' | 'height'>, t: TFunction): string {
  return t('board.display.option', { label: d.label || t('board.display.unnamed', { id: d.id }), w: d.width, h: d.height });
}

export function boardStatusText(s: BoardStatus | null, t: TFunction): string {
  if (!s) return '';
  if (s.phase === 'shown' && s.display) return t('board.status.shown', { display: displayName(s.display, t) });
  if (s.phase === 'waiting' && s.display) return t('board.status.waiting', { display: displayName(s.display, t) });
  return s.reason === 'no-display' ? t('board.status.noDisplay') : t('board.status.off');
}

export function BoardSettingsGroup(): React.JSX.Element | null {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const api = window.office;
  const supported = typeof api.setBoard === 'function' && typeof api.boardDisplays === 'function';
  const [status, setStatus] = useState<BoardStatus | null>(null);
  const [displays, setDisplays] = useState<BoardDisplayOption[]>([]);
  const [choice, setChoice] = useState<Choice>('auto');
  // "automatic" was picked in the select (not just its initial value): the best second display
  const [autoPicked, setAutoPicked] = useState(false);

  const fail = useCallback((err: unknown) => officeActions().pushToast({ level: 'error', text: localizeError(err, locale) }), [locale]);
  const refresh = useCallback((): void => {
    api.boardDisplays?.().then(setDisplays, () => undefined);
  }, [api]);

  useEffect(() => {
    if (!supported) return;
    let live = true;
    api.boardStatus?.().then((s) => {
      if (!live) return;
      setStatus(s);
      if (s.phase !== 'off' && s.display) setChoice(s.display.id);
    }, () => undefined);
    refresh();
    // displays come and go while the dialog is open: look again when the window regains focus
    window.addEventListener('focus', refresh);
    const off = api.onBoardStatus?.((s) => {
      setStatus(s);
      refresh();
    });
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
      off?.();
    };
  }, [api, supported, refresh]);

  if (!supported) return null;

  // `picked`: "automatic" chosen in the select: the best second display, not the saved one (the
  // switch alone, with the select untouched, turns it on where it was last, like the tray)
  const set = (on: boolean, c: Choice, picked = false): void => {
    const p = c === 'auto' ? (picked ? api.setBoard?.(on, undefined, { auto: true }) : api.setBoard?.(on)) : api.setBoard?.(on, c);
    p?.then(setStatus, fail);
  };
  const on = status !== null && status.phase !== 'off';
  const known = choice === 'auto' || displays.some((d) => d.id === choice);
  return (
    <section className="ao-settings-group" data-testid="board-settings">
      <h3>{t('board.title')}</h3>
      <div className="ao-settings-rows">
        <SwitchRow label={t('board.enable')} description={t('board.enable.desc')} checked={on} onChange={(v) => set(v, choice, autoPicked)} />
        <SettingRow label={t('board.display')} description={t('board.display.desc')} htmlFor="set-board-display">
          <div className="ao-select-wrap">
            <Icon name="widget" size={14} />
            <select
              id="set-board-display"
              className="ao-select"
              value={known ? String(choice) : 'auto'}
              onChange={(e) => {
                const v: Choice = e.target.value === 'auto' ? 'auto' : Number(e.target.value);
                setChoice(v);
                setAutoPicked(v === 'auto');
                if (on) set(true, v, v === 'auto');
              }}
            >
              <option value="auto">{t('board.display.auto')}</option>
              {displays.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {displayName(d, t)}
                  {d.primary ? ` · ${t('board.display.primary')}` : ''}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" size={14} className="ao-select-caret" />
          </div>
        </SettingRow>
        <div className="ao-setting-desc" role="status" data-testid="board-status">
          {boardStatusText(status, t)}
        </div>
      </div>
    </section>
  );
}
