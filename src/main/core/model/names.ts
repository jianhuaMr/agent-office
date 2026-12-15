/**
 * Deterministic display names and avatar seeds.
 *
 * PURE TS: no Node/Electron imports (the renderer may reuse this module).
 */
import type { Locale } from '@shared/types';

/** FNV-1a 32-bit hash (unsigned). Stable across platforms and runs. */
export function hash32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Cute Chinese nicknames (2 characters, friendly, gender-neutral). */
export const ZH_NAMES: readonly string[] = [
  '小橙', '阿蓝', '豆豆', '米粒', '团子', '布丁', '糯米', '芝麻',
  '小葵', '阿木', '桃桃', '栗子', '可可', '奶糖', '果冻', '饭团',
  '小鹿', '阿柚', '蘑菇', '花卷', '麦芽', '青团', '小满', '阿七',
  '橘子', '泡芙', '小熊', '石榴', '豆包', '汤圆', '樱桃', '小海',
  '阿星', '云朵', '番茄', '小舟', '松果', '暖暖', '多多', '乐乐',
  '小鱼', '阿杏', '酥酥', '小柒', '柠檬', '馒头', '芋圆', '小苗',
  '阿禾', '琥珀', '雪球', '小树', '阿月', '春卷', '薄荷', '小麦',
  '咕噜', '叮当', '毛豆', '小溪', '阿蕉', '椰子', '小枣', '甜甜',
  '阿梨', '小虎', '菠萝', '跳跳'
];

/** Friendly English nicknames. */
export const EN_NAMES: readonly string[] = [
  'Mochi', 'Pixel', 'Juniper', 'Biscuit', 'Clover', 'Pebble', 'Maple', 'Nugget',
  'Waffle', 'Hazel', 'Pippin', 'Sprout', 'Bramble', 'Cocoa', 'Dumpling', 'Fig',
  'Ginger', 'Honey', 'Indigo', 'Jellybean', 'Kiwi', 'Lentil', 'Marble', 'Noodle',
  'Olive', 'Peanut', 'Quill', 'Radish', 'Saffron', 'Toffee', 'Umber', 'Velvet',
  'Willow', 'Yuzu', 'Ziggy', 'Acorn', 'Bean', 'Cinder', 'Doodle', 'Ember',
  'Fennel', 'Gumdrop', 'Hopper', 'Inkwell', 'Jasper', 'Kettle', 'Lark', 'Muffin',
  'Nimbus', 'Orbit', 'Pumpkin', 'Quokka', 'Rocket', 'Sesame', 'Tango', 'Ukulele',
  'Vanilla', 'Wren', 'Yarrow', 'Zephyr', 'Button', 'Comet', 'Dandelion', 'Echo',
  'Flint', 'Gadget', 'Halley', 'Pickle'
];

/**
 * Deterministic display name for a seed (usually the AgentId).
 * The same seed always yields the same name for a locale.
 */
export function displayNameFor(seed: string, locale: Locale): string {
  const pool = locale === 'zh-CN' ? ZH_NAMES : EN_NAMES;
  // Mix in a locale-specific salt so the zh/en pools don't collide in lock-step.
  const h = hash32((locale === 'zh-CN' ? 'zh:' : 'en:') + seed);
  return pool[h % pool.length] ?? pool[0] ?? 'Agent';
}

/**
 * Like `displayNameFor`, but avoids names in `taken`: probes the pool from the hashed slot,
 * then (pool exhausted) appends a number. Deterministic for a given seed + taken set.
 */
export function uniqueDisplayName(seed: string, locale: Locale, taken: ReadonlySet<string>): string {
  const base = displayNameFor(seed, locale);
  if (!taken.has(base)) return base;
  const pool = locale === 'zh-CN' ? ZH_NAMES : EN_NAMES;
  const start = Math.max(0, pool.indexOf(base));
  for (let i = 1; i < pool.length; i++) {
    const n = pool[(start + i) % pool.length];
    if (n !== undefined && !taken.has(n)) return n;
  }
  const sep = locale === 'zh-CN' ? '' : ' ';
  for (let k = 2; ; k++) {
    const n = `${base}${sep}${k}`;
    if (!taken.has(n)) return n;
  }
}
