/**
 * (v0.3.0) "Me" in a window (docs/OFFICE.md §8.2, §8.5): the main process's `MeState` (presence,
 * do-not-disturb) and Settings → 我 (name, look) as the `MeView` the office engine draws. The main
 * window's office and the board use it; the widget draws no figure for me.
 */
import { useEffect, useMemo, useState } from 'react';
import { clockText, DEFAULT_ME_STATE, dndUntilKind, meShownPresent, type DndState, type MeState } from '@shared/me';
import type { Locale, Settings } from '@shared/types';
import type { MeView } from '../../engine/api';
import { translate } from '../../i18n';

/** what the engine draws: my name tag ("我" unless a name was chosen), look, seated, headphones */
export function meViewOf(settings: Pick<Settings, 'me'>, state: MeState, locale: Locale): MeView {
  const me = settings.me;
  return {
    name: me?.name || translate(locale, 'me.defaultName'),
    ...(me?.appearance ? { appearance: me.appearance } : {}),
    present: meShownPresent(state),
    dnd: state.dnd.active
  };
}

/** "勿扰中（到 13:30）" — the tray's words (src/main/shell/trayMenu.ts `dndLine`); null while off */
export function dndText(dnd: DndState, now: number, locale: Locale): string | null {
  if (!dnd.active) return null;
  const kind = dndUntilKind(dnd.until, now);
  if (kind === 'forever' || dnd.until === null) return translate(locale, 'me.dndOnForever');
  return translate(locale, kind === 'today' ? 'me.dndOn' : 'me.dndOnTomorrow', { time: clockText(dnd.until) });
}

/** the main process's MeState, kept current ('me:state'); DEFAULT_ME_STATE without a main process (mock) */
export function useMeState(): MeState {
  const [state, setState] = useState<MeState>(DEFAULT_ME_STATE);
  useEffect(() => {
    const api = window.office;
    let live = true;
    const off = api.onMeState?.((s) => setState(s));
    api.getMeState?.().then(
      (s) => {
        if (live) setState(s);
      },
      () => undefined
    );
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return state;
}

/** `meViewOf` for a component, stable while nothing it depends on changes */
export function useMeView(settings: Pick<Settings, 'me'>, locale: Locale): MeView {
  const state = useMeState();
  const me = settings.me;
  return useMemo(() => meViewOf({ me }, state, locale), [me, state, locale]);
}
