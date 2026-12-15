/** Locale-aware formatters (pure; unit-tested). */
import type { Locale } from '@shared/types';
import { translate } from './index';

/** 950 → "950", 1234 → "1.2K", 123456 → "123K", 3_400_000 → "3.4M", 2.1e9 → "2.1B". */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  const units: [number, string][] = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K']
  ];
  for (const [size, suffix] of units) {
    if (n >= size * 0.9995) {
      const v = n / size;
      // one decimal below 100 (1.2K, 45.6K), none above (123K); drop a trailing ".0"
      const s = v >= 99.95 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, '');
      // 999.96K would round to "1000K": promote to the next unit
      if (s === '1000' && suffix !== 'B') continue;
      return s + suffix;
    }
  }
  return String(Math.round(n));
}

/** "刚刚" / "3 分钟前" / "2 小时前" / "昨天" / "3 天前" (and English equivalents). */
export function formatRelativeTime(at: number, now: number, locale: Locale): string {
  const diff = Math.max(0, now - at);
  const min = Math.floor(diff / 60_000);
  if (diff < 45_000) return translate(locale, 'time.justNow');
  if (min < 60) return translate(locale, 'time.minutesAgo', { n: Math.max(1, min) });
  const hours = Math.floor(min / 60);
  if (hours < 24) return translate(locale, 'time.hoursAgo', { n: hours });
  const days = Math.floor(hours / 24);
  if (days < 2) return translate(locale, 'time.yesterday');
  return translate(locale, 'time.daysAgo', { n: days });
}

/** 12s → "12 秒" / "12s"; 192s → "3 分 12 秒" / "3m 12s"; 3720s → "1 小时 2 分" / "1h 2m". */
export function formatDuration(ms: number, locale: Locale): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return translate(locale, 'dur.seconds', { s: total });
  const m = Math.floor(total / 60);
  if (m < 60) return translate(locale, 'dur.minutes', { m, s: total % 60 });
  return translate(locale, 'dur.hours', { h: Math.floor(m / 60), m: m % 60 });
}

/** Wall-clock "14:02" (24h). */
export function formatClock(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Full local date-time for tooltips. */
export function formatDateTime(at: number, locale: Locale): string {
  try {
    return new Date(at).toLocaleString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', { hour12: false });
  } catch {
    return new Date(at).toISOString();
  }
}

/** Integer with thousands separators: 12345 → "12,345". */
export function formatCount(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}
