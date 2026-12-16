/**
 * (WP12) Department themes in the UI: a small pixel icon and a quiet colour per theme
 * (decoration only; never amber, which means "waiting for you").
 */
import type { DepartmentTheme } from '@shared/staff';
import type { IconName } from '../components/Icon';

export const THEME_ICON: Readonly<Record<DepartmentTheme, IconName>> = {
  finance: 'coin',
  data: 'chart',
  docs: 'book',
  engineering: 'terminal',
  design: 'palette',
  general: 'plant'
};

export const THEME_COLOR: Readonly<Record<DepartmentTheme, string>> = {
  finance: '#7cc48a',
  data: '#6fb6c9',
  docs: '#7ea6e6',
  engineering: '#a99bd0',
  design: '#e9a07a',
  general: '#b7b0a2'
};
