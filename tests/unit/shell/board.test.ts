import { describe, expect, it } from 'vitest';
import type { BoardDisplayRef } from '../../../src/shared/types';
import {
  bestCandidate,
  boardAvailable,
  boardClosedByUser,
  boardHidingStep,
  boardRectOnShow,
  boardStatusOf,
  boardStep,
  boardWindowBounds,
  canEnterBoard,
  chooseBoardDisplay,
  describeDisplays,
  displayRef,
  INITIAL_BOARD_STATE,
  matchDisplay,
  relocateMainForBoard,
  relocateMainPlan,
  savedDisplayId,
  widgetDropPlan,
  widgetHiddenByBoard,
  type BoardEffect,
  type BoardState,
  type DisplayInfo
} from '../../../src/main/shell/board';

/** synthetic displays: a built-in primary, a small high-density second display, a large external monitor */
function display(over: Partial<DisplayInfo> & { id: number }): DisplayInfo {
  const bounds = over.bounds ?? { x: 0, y: 0, width: 1920, height: 1080 };
  return {
    label: '',
    bounds,
    workArea: over.workArea ?? bounds,
    scaleFactor: 1,
    internal: false,
    primary: false,
    ...over
  };
}

const PRIMARY = display({
  id: 1,
  label: 'Built-in Display',
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  workArea: { x: 0, y: 25, width: 1512, height: 957 },
  scaleFactor: 2,
  internal: true,
  primary: true
});
const SMALL = display({
  id: 7,
  label: 'Second Display',
  bounds: { x: 1512, y: 0, width: 1180, height: 820 },
  workArea: { x: 1512, y: 24, width: 1180, height: 796 },
  scaleFactor: 2
});
const LARGE = display({
  id: 9,
  label: 'Monitor',
  bounds: { x: -2560, y: 0, width: 2560, height: 1440 },
  workArea: { x: -2560, y: 0, width: 2560, height: 1400 }
});

const ref = (d: DisplayInfo): BoardDisplayRef => displayRef(d);
const types = (effects: BoardEffect[]): string[] => effects.map((e) => e.type);

describe('matchDisplay', () => {
  it('tier 1: the same id (labels agree or one is empty)', () => {
    expect(matchDisplay(ref(SMALL), [PRIMARY, SMALL])).toMatchObject({ display: SMALL, how: 'id' });
    expect(matchDisplay({ ...ref(SMALL), label: '' }, [PRIMARY, SMALL])).toMatchObject({ display: SMALL, how: 'id' });
    expect(matchDisplay(ref(SMALL), [PRIMARY, { ...SMALL, label: '' }])?.how).toBe('id');
    // the primary display matches by id too: it was picked explicitly
    expect(matchDisplay(ref(PRIMARY), [PRIMARY, SMALL])).toMatchObject({ display: PRIMARY, how: 'id' });
  });

  it('tier 1 rejects an id that now names another display (ids are reused)', () => {
    const reused = { ...LARGE, id: SMALL.id };
    expect(matchDisplay(ref(SMALL), [PRIMARY, reused])).toBeNull();
  });

  it('tier 2: a new id, one non-primary display with the same label and size', () => {
    const back = { ...SMALL, id: 42 };
    expect(matchDisplay(ref(SMALL), [PRIMARY, back, LARGE])).toMatchObject({ display: back, how: 'label+size' });
  });

  it('tier 3: a new id and a new size, one non-primary display with the same label', () => {
    const rotated = { ...SMALL, id: 43, bounds: { ...SMALL.bounds, width: 820, height: 1180 } };
    expect(matchDisplay(ref(SMALL), [PRIMARY, rotated])).toMatchObject({ display: rotated, how: 'label' });
  });

  it('never guesses: two candidates at a tier is no match', () => {
    const a = { ...SMALL, id: 50 };
    const b = { ...SMALL, id: 51, bounds: { ...SMALL.bounds, x: 3000 } };
    expect(matchDisplay(ref(SMALL), [PRIMARY, a, b])).toBeNull();
    const c = { ...SMALL, id: 52, bounds: { ...SMALL.bounds, width: 800 } };
    const d = { ...SMALL, id: 53, bounds: { ...SMALL.bounds, width: 900 } };
    expect(matchDisplay(ref(SMALL), [PRIMARY, c, d])).toBeNull();
  });

  it('tiers 2 and 3 never pick the primary display, and need a label', () => {
    const becamePrimary = { ...SMALL, id: 60, primary: true };
    expect(matchDisplay(ref(SMALL), [becamePrimary])).toBeNull();
    const unnamed = { ...ref(SMALL), label: '' };
    expect(matchDisplay(unnamed, [PRIMARY, { ...SMALL, id: 61, label: '' }])).toBeNull();
  });

  it('nothing connected that looks like it: null', () => {
    expect(matchDisplay(ref(SMALL), [PRIMARY])).toBeNull();
    expect(matchDisplay(ref(SMALL), [])).toBeNull();
  });
});

describe('chooseBoardDisplay', () => {
  it('an explicit choice wins, also the only (primary) display', () => {
    expect(chooseBoardDisplay([PRIMARY, SMALL], ref(LARGE), PRIMARY.id)).toBe(PRIMARY);
    expect(chooseBoardDisplay([PRIMARY], undefined, PRIMARY.id)).toBe(PRIMARY);
    expect(chooseBoardDisplay([PRIMARY], undefined, 999)).toBeNull();
  });

  it('else the saved display when it is found again', () => {
    expect(chooseBoardDisplay([PRIMARY, SMALL, LARGE], ref(SMALL))).toBe(SMALL);
  });

  it('else the best second display: external first, then larger, then lower id', () => {
    expect(chooseBoardDisplay([PRIMARY, SMALL, LARGE], undefined)).toBe(LARGE);
    expect(chooseBoardDisplay([PRIMARY, SMALL, LARGE], { ...ref(SMALL), id: 99, label: 'Gone' })).toBe(LARGE);
    const internalBig = { ...LARGE, id: 3, internal: true };
    expect(bestCandidate([PRIMARY, internalBig, SMALL])).toBe(SMALL);
    const twin = { ...SMALL, id: 5 };
    expect(bestCandidate([PRIMARY, SMALL, twin])).toBe(twin);
  });

  it('never the only display unless picked', () => {
    expect(chooseBoardDisplay([PRIMARY], undefined)).toBeNull();
    expect(canEnterBoard([PRIMARY], undefined)).toBe(false);
    expect(canEnterBoard([PRIMARY], ref(PRIMARY))).toBe(true);
    expect(canEnterBoard([PRIMARY, SMALL], undefined)).toBe(true);
  });
});

describe('board window and the other windows', () => {
  it('covers the work area, whole pixels', () => {
    expect(boardWindowBounds(SMALL)).toEqual({ x: 1512, y: 24, width: 1180, height: 796 });
    const odd = display({ id: 2, workArea: { x: 0.4, y: 24.6, width: 1179.5, height: 795.2 } });
    expect(boardWindowBounds(odd)).toEqual({ x: 0, y: 25, width: 1180, height: 795 });
  });

  it('moves the main window off the board display to the primary work area, centred, same size', () => {
    const main = { x: 1600, y: 100, width: 1000, height: 600 };
    expect(relocateMainForBoard(main, SMALL, [PRIMARY, SMALL])).toEqual({ x: 256, y: 204, width: 1000, height: 600 });
  });

  it('shrinks it to the primary work area when it is larger; keeps a given normal size', () => {
    const main = { x: 1512, y: 24, width: 1180, height: 796 };
    expect(relocateMainForBoard(main, SMALL, [PRIMARY, SMALL], { width: 2000, height: 1200 })).toEqual({ x: 0, y: 25, width: 1512, height: 957 });
    expect(relocateMainForBoard(main, SMALL, [PRIMARY, SMALL], { width: 800, height: 500 })).toEqual({ x: 356, y: 254, width: 800, height: 500 });
  });

  it('leaves it alone when it is mostly elsewhere, or when the board is on the primary display', () => {
    expect(relocateMainForBoard({ x: 100, y: 100, width: 1000, height: 600 }, SMALL, [PRIMARY, SMALL])).toBeNull();
    // exactly half on the board display: not "mostly"
    expect(relocateMainForBoard({ x: 1012, y: 100, width: 1000, height: 600 }, SMALL, [PRIMARY, SMALL])).toBeNull();
    expect(relocateMainForBoard({ x: 100, y: 100, width: 1000, height: 600 }, PRIMARY, [PRIMARY, SMALL])).toBeNull();
    expect(relocateMainForBoard({ x: 1600, y: 100, width: 0, height: 0 }, SMALL, [PRIMARY, SMALL])).toBeNull();
  });

  it('hides the widget only while the board is on the widget display', () => {
    expect(widgetHiddenByBoard(7, 7)).toBe(true);
    expect(widgetHiddenByBoard(1, 7)).toBe(false);
    expect(widgetHiddenByBoard(7, null)).toBe(false);
    expect(widgetHiddenByBoard(7, undefined)).toBe(false);
    expect(widgetHiddenByBoard(undefined, 7)).toBe(false);
  });

  it('describes displays for the log: id, label, size, density, position, work area, flags', () => {
    expect(describeDisplays([PRIMARY, SMALL])).toBe(
      '#1 "Built-in Display" 1512x982@2 at 0,0 work 0,25 1512x957 primary internal; #7 "Second Display" 1180x820@2 at 1512,0 work 1512,24 1180x796'
    );
  });
});

describe('boardStep', () => {
  const shownOnSmall = (): BoardState => boardStep(INITIAL_BOARD_STATE, { type: 'enter', displays: [PRIMARY, SMALL] }).state;

  it('off + enter with a display: shown, persisted, opened', () => {
    const r = boardStep(INITIAL_BOARD_STATE, { type: 'enter', displays: [PRIMARY, SMALL] });
    expect(r.state).toEqual({ phase: 'shown', target: ref(SMALL), shownOn: 7, shownRect: boardWindowBounds(SMALL) });
    expect(r.effects).toEqual([
      { type: 'persist', patch: { enabled: true, display: ref(SMALL) } },
      { type: 'open', display: SMALL, rect: boardWindowBounds(SMALL) },
      { type: 'status' }
    ]);
  });

  it('off + enter with no second display: stays off, says why', () => {
    const r = boardStep(INITIAL_BOARD_STATE, { type: 'enter', displays: [PRIMARY] });
    expect(r.state).toEqual(INITIAL_BOARD_STATE);
    expect(r.effects).toEqual([{ type: 'status', reason: 'no-display' }]);
  });

  it('off + enter on an explicit display, also the only one', () => {
    const r = boardStep(INITIAL_BOARD_STATE, { type: 'enter', displays: [PRIMARY], requestedId: 1 });
    expect(r.state.phase).toBe('shown');
    expect(r.state.shownOn).toBe(1);
  });

  it('shown + enter on the same display: nothing; on another: move', () => {
    const s = shownOnSmall();
    expect(boardStep(s, { type: 'enter', displays: [PRIMARY, SMALL], requestedId: 7 }).effects).toEqual([]);
    const r = boardStep(s, { type: 'enter', displays: [PRIMARY, SMALL, LARGE], requestedId: 9 });
    expect(r.state).toMatchObject({ phase: 'shown', shownOn: 9, target: ref(LARGE) });
    expect(types(r.effects)).toEqual(['move', 'persist', 'status']);
  });

  it('enter with auto (picked in Settings) ignores the saved display: the best second display', () => {
    const onPrimary = boardStep(INITIAL_BOARD_STATE, { type: 'enter', displays: [PRIMARY], requestedId: 1 }).state;
    // a plain enter (tray, a re-enter) keeps the saved primary display: nothing to do
    expect(boardStep(onPrimary, { type: 'enter', displays: [PRIMARY, SMALL] }).effects).toEqual([]);
    // "automatic" picked: moved to the second display and saved there
    const r = boardStep(onPrimary, { type: 'enter', displays: [PRIMARY, SMALL], auto: true });
    expect(r.state).toMatchObject({ phase: 'shown', shownOn: 7, target: ref(SMALL) });
    expect(r.effects).toEqual([
      { type: 'move', display: SMALL, rect: boardWindowBounds(SMALL) },
      { type: 'persist', patch: { enabled: true, display: ref(SMALL) } },
      { type: 'status' }
    ]);
    // while off with a saved primary display: auto opens on the second display
    const off: BoardState = { phase: 'off', target: ref(PRIMARY) };
    expect(boardStep(off, { type: 'enter', displays: [PRIMARY, SMALL], auto: true }).state).toMatchObject({ shownOn: 7 });
    expect(boardStep(off, { type: 'enter', displays: [PRIMARY, SMALL] }).state).toMatchObject({ shownOn: 1 });
    // auto with no second display: not on the only display
    expect(boardStep(off, { type: 'enter', displays: [PRIMARY], auto: true }).effects).toEqual([{ type: 'status', reason: 'no-display' }]);
  });

  it('waiting + enter with a display chosen: shown', () => {
    const waiting: BoardState = { phase: 'waiting', target: ref(SMALL) };
    const r = boardStep(waiting, { type: 'enter', displays: [PRIMARY], requestedId: 1 });
    expect(r.state).toMatchObject({ phase: 'shown', shownOn: 1 });
    expect(types(r.effects)).toEqual(['persist', 'open', 'status']);
    // nothing to show on: stays waiting
    const none = boardStep(waiting, { type: 'enter', displays: [PRIMARY] });
    expect(none.state).toBe(waiting);
    expect(none.effects).toEqual([{ type: 'status' }]);
  });

  it('leave: shown closes, waiting just turns off; the target is kept for next time', () => {
    const r = boardStep(shownOnSmall(), { type: 'leave' });
    expect(r.state).toEqual({ phase: 'off', target: ref(SMALL) });
    expect(r.effects).toEqual([{ type: 'close' }, { type: 'persist', patch: { enabled: false } }, { type: 'status' }]);
    const w = boardStep({ phase: 'waiting', target: ref(SMALL) }, { type: 'leave' });
    expect(w.state).toEqual({ phase: 'off', target: ref(SMALL) });
    expect(types(w.effects)).toEqual(['persist', 'status']);
    expect(boardStep(INITIAL_BOARD_STATE, { type: 'leave' }).effects).toEqual([]);
  });

  it('displays changed, same display and rect: nothing (repeated metrics events are no-ops)', () => {
    const s = shownOnSmall();
    const r = boardStep(s, { type: 'displays', displays: [PRIMARY, SMALL] });
    expect(r.effects).toEqual([]);
    expect(boardStep(r.state, { type: 'displays', displays: [PRIMARY, SMALL] }).effects).toEqual([]);
  });

  it('displays changed, work area moved: move, status', () => {
    const moved = { ...SMALL, workArea: { ...SMALL.workArea, y: 0, height: 820 } };
    const r = boardStep(shownOnSmall(), { type: 'displays', displays: [PRIMARY, moved] });
    expect(r.state.shownRect).toEqual({ x: 1512, y: 0, width: 1180, height: 820 });
    expect(types(r.effects)).toEqual(['move', 'status']);
  });

  it('display lost: waiting (window closed, still enabled); back with a new id: shown, the new id saved', () => {
    const lost = boardStep(shownOnSmall(), { type: 'displays', displays: [PRIMARY] });
    expect(lost.state).toEqual({ phase: 'waiting', target: ref(SMALL) });
    expect(lost.effects).toEqual([{ type: 'close' }, { type: 'status' }]);
    expect(lost.effects.some((e) => e.type === 'persist')).toBe(false);

    expect(boardStep(lost.state, { type: 'displays', displays: [PRIMARY] }).effects).toEqual([]);
    // another display arriving is not the board's display: keep waiting, never jump to it
    expect(boardStep(lost.state, { type: 'displays', displays: [PRIMARY, LARGE] }).effects).toEqual([]);

    const back = { ...SMALL, id: 70 };
    const r = boardStep(lost.state, { type: 'displays', displays: [PRIMARY, back] });
    expect(r.state).toMatchObject({ phase: 'shown', shownOn: 70, target: ref(back) });
    expect(r.effects).toEqual([
      { type: 'open', display: back, rect: boardWindowBounds(back) },
      { type: 'persist', patch: { display: ref(back) } },
      { type: 'status' }
    ]);
  });

  it('shown, display replaced by a new id in one event: move and save the new id', () => {
    const back = { ...SMALL, id: 71 };
    const r = boardStep(shownOnSmall(), { type: 'displays', displays: [PRIMARY, back] });
    expect(r.state).toMatchObject({ phase: 'shown', shownOn: 71 });
    expect(types(r.effects)).toEqual(['move', 'persist', 'status']);
  });

  it('windowClosed: off and persisted off; ignored unless shown', () => {
    const r = boardStep(shownOnSmall(), { type: 'windowClosed' });
    expect(r.state).toEqual({ phase: 'off', target: ref(SMALL) });
    expect(r.effects).toEqual([{ type: 'persist', patch: { enabled: false } }, { type: 'status' }]);
    expect(boardStep({ phase: 'waiting', target: ref(SMALL) }, { type: 'windowClosed' }).effects).toEqual([]);
    expect(boardStep(INITIAL_BOARD_STATE, { type: 'windowClosed' }).effects).toEqual([]);
  });

  it('start disabled: off, the saved display kept as the target', () => {
    expect(boardStep(INITIAL_BOARD_STATE, { type: 'start', settings: undefined, displays: [PRIMARY, SMALL] })).toEqual({ state: { phase: 'off' }, effects: [] });
    expect(boardStep(INITIAL_BOARD_STATE, { type: 'start', settings: { enabled: false, display: ref(SMALL) }, displays: [PRIMARY, SMALL] })).toEqual({
      state: { phase: 'off', target: ref(SMALL) },
      effects: []
    });
  });

  it('start enabled: shown when the display is there, else waiting for it', () => {
    const on = boardStep(INITIAL_BOARD_STATE, { type: 'start', settings: { enabled: true, display: ref(SMALL) }, displays: [PRIMARY, SMALL] });
    expect(on.state).toMatchObject({ phase: 'shown', shownOn: 7 });
    expect(types(on.effects)).toEqual(['open', 'status']);
    const wait = boardStep(INITIAL_BOARD_STATE, { type: 'start', settings: { enabled: true, display: ref(SMALL) }, displays: [PRIMARY] });
    expect(wait.state).toEqual({ phase: 'waiting', target: ref(SMALL) });
    expect(wait.effects).toEqual([{ type: 'status' }]);
  });

  it('start enabled without a display: picks one like enter, or turns itself off', () => {
    const r = boardStep(INITIAL_BOARD_STATE, { type: 'start', settings: { enabled: true }, displays: [PRIMARY, SMALL] });
    expect(r.state).toMatchObject({ phase: 'shown', shownOn: 7 });
    const none = boardStep(INITIAL_BOARD_STATE, { type: 'start', settings: { enabled: true }, displays: [PRIMARY] });
    expect(none.state).toEqual({ phase: 'off' });
    expect(none.effects).toEqual([{ type: 'persist', patch: { enabled: false } }, { type: 'status' }]);
  });

  it('status: the phase, the display only while on, the reason when given', () => {
    expect(boardStatusOf(shownOnSmall())).toEqual({ phase: 'shown', display: ref(SMALL) });
    expect(boardStatusOf({ phase: 'off', target: ref(SMALL) })).toEqual({ phase: 'off' });
    expect(boardStatusOf(INITIAL_BOARD_STATE, 'no-display')).toEqual({ phase: 'off', reason: 'no-display' });
  });
});

describe('boardAvailable (the tray item)', () => {
  it('while off it follows the displays, although the state machine has nothing to do', () => {
    const off = INITIAL_BOARD_STATE;
    expect(boardAvailable(off, [PRIMARY])).toBe(false);
    // a second display connects while off: no effects from the state machine ...
    expect(boardStep(off, { type: 'displays', displays: [PRIMARY, SMALL] }).effects).toEqual([]);
    // ... but the item becomes usable (the controller reports every display change to the shell)
    expect(boardAvailable(off, [PRIMARY, SMALL])).toBe(true);
    // and unusable again when it goes away
    expect(boardAvailable(off, [PRIMARY])).toBe(false);
  });

  it('while off with a saved display: usable when it (or a second display) is there', () => {
    const off: BoardState = { phase: 'off', target: ref(PRIMARY) };
    expect(boardAvailable(off, [PRIMARY])).toBe(true);
    expect(boardAvailable({ phase: 'off', target: ref(SMALL) }, [PRIMARY])).toBe(false);
  });

  it('always usable while shown or waiting (it turns the board off)', () => {
    expect(boardAvailable({ phase: 'waiting', target: ref(SMALL) }, [PRIMARY])).toBe(true);
    expect(boardAvailable({ phase: 'shown', target: ref(SMALL) }, [PRIMARY, SMALL])).toBe(true);
  });
});

describe('widgetDropPlan', () => {
  it("a drop on the board's display goes back to where the drag began", () => {
    expect(widgetDropPlan(7, 7)).toBe('snapBack');
  });
  it('a drop anywhere else is placed; with no board everything is placed', () => {
    expect(widgetDropPlan(1, 7)).toBe('place');
    expect(widgetDropPlan(7, null)).toBe('place');
  });
});

describe('relocateMainPlan', () => {
  it('a hidden maximized main window is left alone until shown (maximize() would show it)', () => {
    expect(relocateMainPlan({ visible: false, maximized: true })).toBe('onShow');
  });
  it('a visible maximized one is unmaximized, moved and maximized again', () => {
    expect(relocateMainPlan({ visible: true, maximized: true })).toBe('moveMaximized');
  });
  it('a normal one is just moved, hidden or not (setBounds does not show it)', () => {
    expect(relocateMainPlan({ visible: true, maximized: false })).toBe('move');
    expect(relocateMainPlan({ visible: false, maximized: false })).toBe('move');
  });
});

describe('boardRectOnShow', () => {
  it('a move that came in while the page loaded wins over the open-time rect', () => {
    const opened = boardStep(INITIAL_BOARD_STATE, { type: 'enter', displays: [PRIMARY, SMALL, LARGE], requestedId: 7 });
    const openRect = boardWindowBounds(SMALL);
    expect(opened.effects).toContainEqual({ type: 'open', display: SMALL, rect: openRect });
    // another display picked before ready-to-show
    const moved = boardStep(opened.state, { type: 'enter', displays: [PRIMARY, SMALL, LARGE], requestedId: 9 });
    expect(types(moved.effects)).toContain('move');
    expect(boardRectOnShow(moved.state, openRect)).toEqual(boardWindowBounds(LARGE));
    // nothing moved: the open-time rect
    expect(boardRectOnShow(opened.state, openRect)).toEqual(openRect);
  });
  it('a settled work-area change while loading wins too', () => {
    const opened = boardStep(INITIAL_BOARD_STATE, { type: 'enter', displays: [PRIMARY, SMALL] });
    const settled = { ...SMALL, workArea: { ...SMALL.workArea, y: 0, height: 820 } };
    const r = boardStep(opened.state, { type: 'displays', displays: [PRIMARY, settled] });
    expect(boardRectOnShow(r.state, boardWindowBounds(SMALL))).toEqual(boardWindowBounds(settled));
  });
});

describe('boardHidingStep (the widget and the board)', () => {
  it('hides a visible widget under the board and remembers that the board hid it', () => {
    expect(boardHidingStep({ underBoard: true, visible: true, hiddenByBoard: false })).toEqual({ action: 'hide', hiddenByBoard: true });
    // repeated display events while under the board: nothing more
    expect(boardHidingStep({ underBoard: true, visible: false, hiddenByBoard: true })).toEqual({ action: 'none', hiddenByBoard: true });
  });
  it('shows it again when the board leaves, only if the board hid it', () => {
    expect(boardHidingStep({ underBoard: false, visible: false, hiddenByBoard: true })).toEqual({ action: 'show', hiddenByBoard: false });
  });
  it('a widget hidden for another reason (the app hidden) stays hidden on display events', () => {
    expect(boardHidingStep({ underBoard: false, visible: false, hiddenByBoard: false })).toEqual({ action: 'none', hiddenByBoard: false });
    // the board coming over it does not adopt it either, so it is not shown when the board leaves
    const under = boardHidingStep({ underBoard: true, visible: false, hiddenByBoard: false });
    expect(under).toEqual({ action: 'none', hiddenByBoard: false });
    expect(boardHidingStep({ underBoard: false, visible: false, hiddenByBoard: under.hiddenByBoard }).action).toBe('none');
  });
  it('a visible widget off the board stays as it is; a stale flag is cleared', () => {
    expect(boardHidingStep({ underBoard: false, visible: true, hiddenByBoard: false })).toEqual({ action: 'none', hiddenByBoard: false });
    expect(boardHidingStep({ underBoard: false, visible: true, hiddenByBoard: true })).toEqual({ action: 'none', hiddenByBoard: false });
  });
});

describe('boardClosedByUser (only a user close turns board mode off)', () => {
  it('closed by someone else while running: the user closed it', () => {
    expect(boardClosedByUser({ closedByApp: false, quitting: false, disposed: false })).toBe(true);
  });
  it('quitting (before-quit, Windows log off / shut down, update restart) or disposed: not a user close', () => {
    expect(boardClosedByUser({ closedByApp: false, quitting: true, disposed: false })).toBe(false);
    expect(boardClosedByUser({ closedByApp: false, quitting: false, disposed: true })).toBe(false);
  });
  it('closed by the controller itself (turned off, display gone): never counted', () => {
    expect(boardClosedByUser({ closedByApp: true, quitting: false, disposed: false })).toBe(false);
  });
});

describe('savedDisplayId (the display a plain "turn on" uses while off, for the Settings select)', () => {
  it('is the saved display as matched among the connected ones, also the primary one', () => {
    expect(savedDisplayId({ phase: 'off', target: ref(PRIMARY) }, [PRIMARY, SMALL])).toBe(PRIMARY.id);
    expect(savedDisplayId({ phase: 'off', target: ref(SMALL) }, [PRIMARY, SMALL, LARGE])).toBe(SMALL.id);
    // found again by label + size under a new id
    expect(savedDisplayId({ phase: 'off', target: ref(SMALL) }, [PRIMARY, { ...SMALL, id: 70 }])).toBe(70);
    // and it is the display turning on really uses
    expect(chooseBoardDisplay([PRIMARY, SMALL], ref(PRIMARY))?.id).toBe(PRIMARY.id);
  });

  it('is undefined with nothing saved, the saved display away, or the board on', () => {
    expect(savedDisplayId(INITIAL_BOARD_STATE, [PRIMARY, SMALL])).toBeUndefined();
    expect(savedDisplayId({ phase: 'off', target: ref(LARGE) }, [PRIMARY, SMALL])).toBeUndefined();
    expect(savedDisplayId({ phase: 'shown', target: ref(SMALL) }, [PRIMARY, SMALL])).toBeUndefined();
    expect(savedDisplayId({ phase: 'waiting', target: ref(LARGE) }, [PRIMARY, SMALL])).toBeUndefined();
  });
});
