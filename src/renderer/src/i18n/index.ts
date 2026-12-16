/**
 * Tiny typed i18n: `zh-CN` (default) + `en` dictionaries with identical keys.
 * `t(key, params)` replaces `{name}` placeholders; unknown placeholders are left as-is
 * so missing params are visible instead of silently dropped.
 */
import type { Locale, LocaleSetting } from '@shared/types';
import { en } from './en';
import { zhCN, type MessageKey } from './zh-CN';

export type { MessageKey } from './zh-CN';

export const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  en
};

export type TParams = Record<string, string | number>;
export type TFunction = (key: MessageKey, params?: TParams) => string;

const PLACEHOLDER = /\{(\w+)\}/g;

export function interpolate(template: string, params?: TParams): string {
  if (!params) return template;
  return template.replace(PLACEHOLDER, (m, name: string) => {
    const v = params[name];
    return v === undefined ? m : String(v);
  });
}

export function translate(locale: Locale, key: MessageKey, params?: TParams): string {
  const dict = DICTIONARIES[locale] ?? zhCN;
  return interpolate(dict[key] ?? zhCN[key] ?? key, params);
}

/**
 * A count: `{key}.one` when n is 1 and the dictionary has it ("1 error" / "2 errors"); Chinese
 * keeps one form.
 */
export function translateCount(locale: Locale, key: MessageKey, n: number): string {
  const dict = DICTIONARIES[locale] ?? zhCN;
  const one = `${key}.one`;
  return translate(locale, n === 1 && one in dict ? (one as MessageKey) : key, { n });
}

const tCache = new Map<Locale, TFunction>();

/** Stable `t` function per locale (safe to use as a React dependency). */
export function makeT(locale: Locale): TFunction {
  let fn = tCache.get(locale);
  if (!fn) {
    fn = (key, params) => translate(locale, key, params);
    tCache.set(locale, fn);
  }
  return fn;
}

/** Placeholder names used by a template, unique and sorted (for parity tests). */
export function placeholdersOf(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1] ?? ''))].sort();
}

/** Best guess of the OS/browser locale (used when the setting is 'auto'). */
export function navigatorLocale(): Locale {
  const lang = typeof navigator !== 'undefined' ? navigator.language || '' : '';
  return lang.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

/** Resolve the UI locale from the setting; `systemLocale` is used for 'auto'. */
export function resolveLocale(setting: LocaleSetting, systemLocale: Locale): Locale {
  return setting === 'auto' ? systemLocale : setting;
}
