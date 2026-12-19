/**
 * (v0.3.0) What the display select in Settings → board mode shows (BoardSettings.tsx). Pure, unit
 * tested in tests/unit/renderer/ui/boardSelect.test.ts.
 *
 * The select always names where the board is or will go:
 * - on (shown or waiting): the display it is on / waiting for, from the status;
 * - off: what the user picked since (not applied until the switch is turned on), else the display a
 *   plain "turn on" would use (the saved one, `saved` in the options), else "automatic" (nothing
 *   saved or it is not connected: turning on takes the best second display).
 * Showing the real target matters for "automatic" too: a native select fires no change event when
 * the value already shown is picked again, so "automatic" must not be shown while the board is on
 * (or would go to) a saved display.
 */
import type { BoardDisplayOption, BoardStatus } from '@shared/types';

export type BoardChoice = number | 'auto';

export interface BoardSelectInput {
  status: BoardStatus | null;
  displays: readonly Pick<BoardDisplayOption, 'id' | 'saved'>[];
  /** picked in the select while the board was off (cleared by every status change) */
  pick: BoardChoice | null;
}

export function boardSelectValue(input: BoardSelectInput): BoardChoice {
  const s = input.status;
  if (s && s.phase !== 'off' && s.display) return s.display.id;
  // a picked display that has gone since is dropped (turning on would not find it)
  if (input.pick === 'auto' || (input.pick !== null && input.displays.some((d) => d.id === input.pick))) return input.pick;
  return input.displays.find((d) => d.saved === true)?.id ?? 'auto';
}

/**
 * The value is a display that is not in the list (waiting for a display that is not connected):
 * the select gets an extra, disabled entry for it so it does not fall back to "automatic".
 */
export function boardSelectMissing(value: BoardChoice, displays: readonly Pick<BoardDisplayOption, 'id'>[]): boolean {
  return value !== 'auto' && !displays.some((d) => d.id === value);
}
