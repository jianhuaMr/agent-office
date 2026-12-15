/**
 * Settings store — WP0 STUB (in-memory). WP1 replaces it with a persistent store
 * (debounced atomic write of `filePath`), keeping the `SettingsStore` contract.
 */
import { defaultSettings, sanitizeSettings } from '@shared/settings';
import type { DeepPartial } from '@shared/ipc';
import type { Locale, LocaleSetting, Settings } from '@shared/types';
import type { SettingsStore } from '../contracts';

export interface SettingsStoreOptions {
  /** absolute path of settings.json (index.ts passes `<userData>/settings.json`) */
  filePath?: string;
  /** system UI locale, e.g. `app.getLocale()` -> "zh-CN" / "en-US" */
  systemLocale?: () => string;
}

export function resolveLocale(setting: LocaleSetting, systemLocale: string): Locale {
  if (setting === 'zh-CN' || setting === 'en') return setting;
  return systemLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export async function createSettingsStore(opts: SettingsStoreOptions = {}): Promise<SettingsStore> {
  let current: Settings = defaultSettings();
  const listeners = new Set<(s: Settings, prev: Settings) => void>();

  return {
    filePath: opts.filePath ?? '',
    get: () => current,
    update(patch: DeepPartial<Settings>): Settings {
      const prev = current;
      const next = sanitizeSettings(patch, prev);
      if (JSON.stringify(next) === JSON.stringify(prev)) return prev;
      current = next;
      for (const cb of [...listeners]) {
        try {
          cb(next, prev);
        } catch (err) {
          console.warn('[settings] listener failed', err);
        }
      }
      return next;
    },
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    locale: () => resolveLocale(current.locale, opts.systemLocale?.() ?? 'en'),
    flush: async () => {}
  };
}
