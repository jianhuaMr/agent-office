/**
 * URL params understood by the browser mock (deterministic screenshots / manual testing):
 *   ?mock=1            (implied whenever the mock is active)
 *   &select=<index>    select the n-th agent (display order) after load
 *   &dialog=dispatch | settings:<tab> | onboarding | hooksPreview
 *   &locale=en|zh-CN   UI language (default zh-CN)
 *   &empty=1           start with an empty office (demo mode can populate it)
 *   &freeze=1          stop the simulation clock after the initial setup
 *   &cli=0             pretend the Claude Code CLI is not installed
 */
import type { Locale } from '@shared/types';

export interface MockParams {
  select?: number;
  dialog?: string;
  locale?: Locale;
  empty: boolean;
  freeze: boolean;
  cliFound: boolean;
}

export function readMockParams(search: string = typeof location !== 'undefined' ? location.search : ''): MockParams {
  const p = new URLSearchParams(search);
  const flag = (k: string): boolean => p.get(k) === '1' || p.get(k) === 'true';
  const sel = p.get('select');
  const locale = p.get('locale');
  return {
    select: sel !== null && /^\d+$/.test(sel) ? Number(sel) : undefined,
    dialog: p.get('dialog') ?? undefined,
    locale: locale === 'en' || locale === 'zh-CN' ? locale : undefined,
    empty: flag('empty'),
    freeze: flag('freeze'),
    cliFound: p.get('cli') !== '0'
  };
}
