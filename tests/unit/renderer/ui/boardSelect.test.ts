import { describe, expect, it } from 'vitest';
import type { BoardDisplayRef, BoardStatus } from '@shared/types';
import { boardSelectMissing, boardSelectValue } from '../../../../src/renderer/src/ui/board/select';

const ref = (id: number): BoardDisplayRef => ({ id, label: `Display ${id}`, width: 1180, height: 820, scaleFactor: 2 });
const shown = (id: number): BoardStatus => ({ phase: 'shown', display: ref(id) });
const off: BoardStatus = { phase: 'off' };
// 1 = primary, 7 = second display
const savedPrimary = [{ id: 1, saved: true }, { id: 7 }];
const nothingSaved = [{ id: 1 }, { id: 7 }];

describe('boardSelectValue (Settings → board mode display select)', () => {
  it('while on: the display it is on / waiting for, whatever was picked before', () => {
    expect(boardSelectValue({ status: shown(1), displays: savedPrimary, pick: null })).toBe(1);
    expect(boardSelectValue({ status: shown(7), displays: nothingSaved, pick: 'auto' })).toBe(7);
    expect(boardSelectValue({ status: { phase: 'waiting', display: ref(9) }, displays: nothingSaved, pick: null })).toBe(9);
  });

  it('while off: the saved display, not "automatic", so that picking "automatic" is a change', () => {
    expect(boardSelectValue({ status: off, displays: savedPrimary, pick: null })).toBe(1);
    expect(boardSelectValue({ status: null, displays: savedPrimary, pick: null })).toBe(1);
  });

  it('while off with nothing saved (or it is away): "automatic", which is what turning on does then', () => {
    expect(boardSelectValue({ status: off, displays: nothingSaved, pick: null })).toBe('auto');
    expect(boardSelectValue({ status: off, displays: [], pick: null })).toBe('auto');
  });

  it('while off: what was picked since, until the next status change', () => {
    expect(boardSelectValue({ status: off, displays: savedPrimary, pick: 'auto' })).toBe('auto');
    expect(boardSelectValue({ status: off, displays: savedPrimary, pick: 7 })).toBe(7);
    // a picked display that is gone since is dropped
    expect(boardSelectValue({ status: off, displays: savedPrimary, pick: 42 })).toBe(1);
  });
});

describe('boardSelectMissing (waiting for a display that is not connected)', () => {
  it('is true only for a display id that is not in the list', () => {
    expect(boardSelectMissing(9, nothingSaved)).toBe(true);
    expect(boardSelectMissing(7, nothingSaved)).toBe(false);
    expect(boardSelectMissing('auto', [])).toBe(false);
  });
});
