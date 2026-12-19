/**
 * (v0.3.0) Do-not-disturb on my figure (docs/OFFICE.md §8.5): headphones over the wardrobe's
 * accessory, in blue — never one of the amber / yellow / orange colours that mean "someone is
 * waiting for you" — and gone again when it ends.
 */
import { describe, expect, it } from 'vitest';
import { ACCESSORY_COLORS, appearanceFor, appearanceKey } from '../../../../src/renderer/src/engine/core/appearance';
import { PAL } from '../../../../src/renderer/src/engine/core/palette';
import { DND_HEADPHONES, meLook } from '../../../../src/renderer/src/engine/sim/presence';
import { dndText, meViewOf } from '../../../../src/renderer/src/ui/lib/me';

/** the tray's line lives in the main process: loaded at run time (outside this project), typed here */
const TRAY_MENU = '../../../../src/main/shell/trayMenu';
const { dndLine } = (await import(/* @vite-ignore */ TRAY_MENU)) as {
  dndLine(dnd: { active: boolean; until: number | null; source: 'manual' | 'schedule' | null }, now: number, locale: 'zh-CN' | 'en'): string | null;
};

const SEED = 0x6d65;

describe('my figure while do-not-disturb is on', () => {
  it('wears headphones over whatever the wardrobe chose; the rest of the look is kept', () => {
    expect(meLook(undefined, false)).toBeUndefined();
    expect(meLook(undefined, true)).toEqual({ accessory: 'headphones', accColor: 5 });
    const wardrobe = { shirt: 3, accessory: 'cap', accColor: 1 };
    expect(meLook(wardrobe, false)).toBe(wardrobe);
    expect(meLook(wardrobe, true)).toEqual({ shirt: 3, accessory: 'headphones', accColor: 5 });
    const a = appearanceFor(SEED, 'main', meLook(wardrobe, true));
    expect(a.accessory).toBe('headphones');
    expect(a.shirt).toBe(3);
    // a different look than without (the sprite cache is keyed by it)
    expect(appearanceKey(a)).not.toBe(appearanceKey(appearanceFor(SEED, 'main', wardrobe)));
  });

  it('the headphones are blue, never amber / yellow / orange', () => {
    const ramp = ACCESSORY_COLORS[DND_HEADPHONES.accColor]!;
    expect(ramp[0]).toBe(PAL.blue);
    const warm = [PAL.orange, PAL.orange0, PAL.yellow, PAL.yellow1, '#d0973a'];
    for (const c of ramp) expect(warm).not.toContain(c);
  });
});

describe('the view the windows give the engine (ui/lib/me.ts)', () => {
  const off = { present: null, dnd: { active: false, until: null, source: null } } as const;

  it('"我" / "Me" unless a name was chosen; unknown presence is drawn seated', () => {
    expect(meViewOf({ me: { name: '', presence: true } }, off, 'zh-CN')).toEqual({ name: '我', present: true, dnd: false });
    expect(meViewOf({}, off, 'en')).toEqual({ name: 'Me', present: true, dnd: false });
    expect(meViewOf({ me: { name: 'Ada', presence: true, appearance: { shirt: 2 } } }, { ...off, present: false }, 'zh-CN')).toEqual({
      name: 'Ada',
      appearance: { shirt: 2 },
      present: false,
      dnd: false
    });
  });

  it('do-not-disturb puts the headphones on, whatever the presence', () => {
    const dnd = { active: true, until: null, source: 'manual' } as const;
    expect(meViewOf({}, { present: false, dnd }, 'zh-CN')).toMatchObject({ present: false, dnd: true });
    expect(meViewOf({}, { present: true, dnd }, 'zh-CN')).toMatchObject({ present: true, dnd: true });
  });
});

describe('Settings → 我 says what the tray says', () => {
  const at = (h: number, m = 0, day = 14): number => new Date(2026, 0, day, h, m).getTime();
  const cases = [
    { active: false, until: null, source: null },
    { active: true, until: at(13, 30), source: 'schedule' },
    { active: true, until: at(8, 0, 15), source: 'manual' },
    { active: true, until: null, source: 'manual' }
  ] as const;

  it('the same line in both locales (main and renderer dictionaries)', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      for (const dnd of cases) expect(dndText(dnd, at(10), locale)).toBe(dndLine(dnd, at(10), locale));
    }
    expect(dndText(cases[1], at(10), 'zh-CN')).toBe('勿扰中（到 13:30）');
  });
});
