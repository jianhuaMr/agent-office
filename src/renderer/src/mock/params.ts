/**
 * URL params understood by the browser mock (deterministic screenshots / manual testing):
 *   ?mock=1            (implied whenever the mock is active)
 *   &select=<index>    select the n-th agent (display order) after load
 *   &dialog=dispatch | settings:<tab> | onboarding | hooksPreview
 *   &locale=en|zh-CN   UI language (default zh-CN)
 *   &empty=1           start with an empty office (demo mode can populate it)
 *   &freeze=1          stop the simulation clock after the initial setup
 *   &cli=0             pretend the Claude Code CLI is not installed
 *   &staffReadOnly=1   the staff record cannot be read: the directory is read-only, edits are refused
 * Widget (widget.html):
 *   ?mock=w1|w1wait|w5|w20|w20hot|trust|w1unc|wdlv   a fixed synthetic cast (widgetPresets.ts), frozen
 *   &form=office|roster|pill        widget form       &scale=1|2|3     widget size
 *   &rosterMax=<3..12>              roster card limit &focus=1         focus mode for 30 min
 *   &away=<minutes>                 send "you are back after N minutes" once loaded
 *   &anchor=top-left|…              anchored corner   (UI states: ui/widget/devParams.ts)
 */
import type { Locale, WidgetForm } from '@shared/types';
import { isWidgetPreset, type WidgetPreset } from './widgetPresets';

export interface MockParams {
  select?: number;
  dialog?: string;
  locale?: Locale;
  empty: boolean;
  freeze: boolean;
  cliFound: boolean;
  staffReadOnly: boolean;
  preset?: WidgetPreset;
  form?: WidgetForm;
  scale?: number;
  rosterMax?: number;
  focus: boolean;
  awayMin?: number;
}

export function readMockParams(search: string = typeof location !== 'undefined' ? location.search : ''): MockParams {
  const p = new URLSearchParams(search);
  const flag = (k: string): boolean => p.get(k) === '1' || p.get(k) === 'true';
  const sel = p.get('select');
  const locale = p.get('locale');
  const form = p.get('form');
  const num = (k: string): number | undefined => {
    const v = p.get(k);
    return v !== null && /^\d+$/.test(v) ? Number(v) : undefined;
  };
  return {
    select: sel !== null && /^\d+$/.test(sel) ? Number(sel) : undefined,
    dialog: p.get('dialog') ?? undefined,
    locale: locale === 'en' || locale === 'zh-CN' ? locale : undefined,
    empty: flag('empty'),
    freeze: flag('freeze'),
    cliFound: p.get('cli') !== '0',
    staffReadOnly: flag('staffReadOnly'),
    preset: isWidgetPreset(p.get('mock')) ? (p.get('mock') as WidgetPreset) : undefined,
    form: form === 'office' || form === 'roster' || form === 'pill' ? form : undefined,
    scale: num('scale'),
    rosterMax: num('rosterMax'),
    focus: flag('focus'),
    awayMin: num('away')
  };
}
