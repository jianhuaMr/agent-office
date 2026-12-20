/**
 * Desktop widget (docs/WIDGET.md): one transparent window, three forms —
 *   office  the engine's mini-office island (OfficeBody)
 *   roster  a row of employee cards (forms.tsx RosterBody)
 *   pill    a minimal status capsule (forms.tsx PillBody)
 * plus overlay cards (hover / quick / away digest / pill list, overlays.tsx).
 *
 * Layout: the content "frame" sits in the window corner the widget is anchored to (main pushes
 * `widget:anchor`); overlay cards stack on the inner side of the body, so they open toward the
 * inside of the screen. The frame's size is reported with `resizeWidget`: main resizes the
 * window keeping the anchored corner fixed (grow at once, shrink after a short delay). Pointer
 * over opaque content turns click-through off (`setWidgetInteractive`).
 *
 * Interactions (§5, the same in every form): hover 300 ms → hover card; click an employee →
 * quick card (and an unseen delivery counts as seen); double-click an employee → the office
 * opens on them; double-click empty space → next form; right click → native menu; drag → move.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildRoster, countAttention, needsMe, type RosterEntry } from '@shared/attention';
import type { AgentId, AgentSnapshot, Delivery, WidgetAnchor } from '@shared/types';
import type { OfficeEngine } from '../../engine/api';
import { connectOffice } from '../../store/bridge';
import { officeStore, useOffice } from '../../store/store';
import { useNow, useT } from '../hooks';
import { dndText, useMeState } from '../lib/me';
import { readWidgetDevParams } from './devParams';
import { attachDrag } from './drag';
import { PillBody, RosterBody } from './forms';
import {
  anchorIsBottom,
  anchorIsRight,
  awayDigest,
  domZoom,
  isFocusOn,
  needsMeEntries,
  overlayOffset,
  OVERLAY_WIDTH,
  pinnedLeaveDelay,
  refAgent
} from './model';
import { OfficeBody } from './OfficeBody';
import { AwayCard, HoverCard, PillList, QuickCard, type QuickActions } from './overlays';
import './widget.css';

const HOVER_DELAY_MS = 300;
const SHRINK_DELAY_MS = 350;
/**
 * (v0.2.1) Room kept for the cards (hover, quick, away, pill list) next to the body at all times,
 * CSS px. Resizing a transparent window flashes on Windows, and the window used to grow and
 * shrink with every card: with the room always there, a card only appears in it. The room is
 * transparent and click-through; it is dropped while dragging, so the body can reach any edge.
 */
const CARD_ROOM = { width: 300, height: 340 } as const;
const AWAY_SHOW_MS = 10_000;

type Pinned =
  /** `order`: roster order when it opened — kept while it is open, so acknowledging the
   *  delivery does not move cards under the pointer */
  | { kind: 'quick'; id: AgentId; center: number; delivery?: Delivery; acked: boolean; order: AgentId[] }
  | { kind: 'away'; since: number; awayMs: number }
  | { kind: 'pillList' };

interface Hover {
  id: AgentId;
  center: number;
}

/** `entries` in the `order` captured earlier; newcomers that need the user go first, others last. */
function keepOrder(entries: RosterEntry[], order: AgentId[]): RosterEntry[] {
  const idx = new Map(order.map((id, i) => [id, i]));
  const known = entries.filter((e) => idx.has(e.agent.id)).sort((a, b) => (idx.get(a.agent.id) ?? 0) - (idx.get(b.agent.id) ?? 0));
  const fresh = entries.filter((e) => !idx.has(e.agent.id));
  return [...fresh.filter((e) => needsMe(e.level)), ...known, ...fresh.filter((e) => !needsMe(e.level))];
}

function initialAnchor(): WidgetAnchor {
  if (typeof location === 'undefined') return 'bottom-right';
  const a = new URLSearchParams(location.search).get('anchor');
  return a === 'top-left' || a === 'top-right' || a === 'bottom-left' || a === 'bottom-right' ? a : 'bottom-right';
}

export function WidgetApp(): React.JSX.Element {
  const t = useT();
  const agentsMap = useOffice((s) => s.agents);
  const order = useOffice((s) => s.order);
  const stats = useOffice((s) => s.stats);
  const staff = useOffice((s) => s.staff);
  const locale = useOffice((s) => s.locale);
  const ready = useOffice((s) => s.ready);
  const w = useOffice((s) => s.settings.widget);
  const reducedMotion = useOffice((s) => s.settings.reducedMotion);
  const sound = useOffice((s) => s.settings.sound);
  // (WP9) precise mode known to be off (hooks not installed): guessed waits say how to make them certain
  const preciseOff = useOffice((s) => s.env?.hooks.installed === false);
  const now = useNow(1000);
  const { dnd } = useMeState();
  const quietLine = dndText(dnd, now, locale);

  const agents = useMemo(() => order.map((id) => agentsMap[id]).filter((a): a is AgentSnapshot => !!a), [agentsMap, order]);
  const entries = useMemo(() => buildRoster(agents), [agents]);
  const counts = useMemo(() => countAttention(entries), [entries]);
  // demo people are drawn like everyone else: the widget says that they are a demo
  const demoCount = useMemo(() => entries.filter((e) => e.agent.origin === 'demo').length, [entries]);

  const [anchor, setAnchor] = useState<WidgetAnchor>(initialAnchor);
  const [hover, setHover] = useState<Hover | null>(null);
  const [pinned, setPinned] = useState<Pinned | null>(null);
  const dev = useRef(readWidgetDevParams());

  const focusOn = isFocusOn(w.focusUntil, now);
  const calm = focusOn || reducedMotion;
  const form = w.form;
  const zoom = domZoom(w.scale);

  const frameRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<OfficeEngine | null>(null);

  /* ------------------------------------------------------------ wiring */

  useEffect(() => connectOffice(window.office, officeStore), []);
  useEffect(() => window.office.onWidgetAnchor((a) => setAnchor(a)), []);
  const awayEnabled = useRef(w.awayDigest);
  awayEnabled.current = w.awayDigest;
  useEffect(
    () =>
      window.office.onReturned((r) => {
        if (!awayEnabled.current) return;
        setHover(null);
        setPinned((p) => (p?.kind === 'quick' ? p : { kind: 'away', since: r.since, awayMs: r.awayMs }));
      }),
    []
  );
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    const wall = dev.current.wall;
    if (wall) document.documentElement.classList.add(`ao-wall-${wall}`);
  }, []);

  // form switch: overlays belong to the old layout
  useEffect(() => {
    setHover(null);
    setPinned((p) => (p?.kind === 'away' ? p : null));
  }, [form]);

  /* ------------------------------------------------------------ click-through */

  const interactiveRef = useRef<boolean | null>(null);
  const domHit = useRef(false);
  const engineOver = useRef(false);
  const dragging = useRef(false);
  const [dragActive, setDragActive] = useState(false);
  const syncInteractive = useCallback(() => {
    const v = domHit.current || engineOver.current || dragging.current;
    if (v === interactiveRef.current) return;
    interactiveRef.current = v;
    window.office.setWidgetInteractive(v);
  }, []);
  useEffect(() => {
    syncInteractive();
    const onMove = (e: MouseEvent): void => {
      const el = e.target instanceof Element ? e.target : null;
      domHit.current = !!el?.closest('[data-hit]');
      syncInteractive();
    };
    const onLeave = (): void => {
      domHit.current = false;
      syncInteractive();
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseover', onMove);
    document.documentElement.addEventListener('mouseleave', onLeave);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseover', onMove);
      document.documentElement.removeEventListener('mouseleave', onLeave);
    };
  }, [syncInteractive]);

  /* ------------------------------------------------------------ window size */

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let last = { w: 0, h: 0 };
    let shrinkTimer: ReturnType<typeof setTimeout> | null = null;
    const send = (wpx: number, hpx: number): void => {
      last = { w: wpx, h: hpx };
      window.office.resizeWidget(wpx, hpx);
    };
    const measure = (): void => {
      const r = frame.getBoundingClientRect();
      const wpx = Math.ceil(r.width);
      const hpx = Math.ceil(r.height);
      if (wpx <= 0 || hpx <= 0) return;
      if (shrinkTimer) clearTimeout(shrinkTimer);
      shrinkTimer = null;
      if (wpx >= last.w && hpx >= last.h) {
        if (wpx !== last.w || hpx !== last.h) send(wpx, hpx);
      } else {
        // grow the dimension that grew right away, shrink a moment later (hover hops between cards)
        if (wpx > last.w || hpx > last.h) send(Math.max(wpx, last.w), Math.max(hpx, last.h));
        shrinkTimer = setTimeout(() => send(wpx, hpx), SHRINK_DELAY_MS);
      }
    };
    const ro = new ResizeObserver(measure);
    ro.observe(frame);
    measure();
    return () => {
      ro.disconnect();
      if (shrinkTimer) clearTimeout(shrinkTimer);
    };
  }, []);

  /* ------------------------------------------------------------ actions */

  const entryById = useCallback((id: AgentId): RosterEntry | undefined => entries.find((e) => e.agent.id === id), [entries]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const openQuick = useCallback((id: AgentId, center: number) => {
    const e = entriesRef.current.find((x) => x.agent.id === id);
    if (!e) return;
    const delivery = e.agent.delivery;
    // clicking an employee with an unseen delivery = the user has seen it (§1.1)
    if (delivery) void window.office.acknowledge(id, delivery.at).catch(() => undefined);
    setHover(null);
    setPinned({ kind: 'quick', id, center, delivery, acked: !!delivery, order: entriesRef.current.map((x) => x.agent.id) });
  }, []);

  const closePinned = useCallback(() => setPinned(null), []);
  const openMain = useCallback((id?: AgentId) => {
    setPinned(null);
    setHover(null);
    void window.office.showMainWindow(id);
  }, []);
  // (TRUST.md §2.6) open the one who needs the user — the intern who made the lead wait — like the top bar
  const openPerson = useCallback(
    (id: AgentId) => {
      const e = entriesRef.current.find((x) => x.agent.id === id);
      openMain(e ? refAgent(e).id : id);
    },
    [openMain]
  );
  const menu = useCallback((id?: AgentId | null) => {
    setHover(null);
    window.office.showWidgetMenu(id ?? undefined);
  }, []);

  const quickActions: QuickActions = useMemo(
    () => ({
      openDetail: (id) => openMain(id),
      acknowledge: (id, at) => {
        void window.office.acknowledge(id, at).catch(() => undefined);
        setPinned((p) => (p?.kind === 'quick' && p.id === id ? { ...p, acked: true } : p));
      },
      resume: async (id) => {
        const res = await window.office.resumeInTerminal(id);
        if (!res.ok && res.command) await window.office.copyText(res.command).catch(() => undefined);
        return res;
      },
      close: () => setPinned(null)
    }),
    [openMain]
  );

  /* ------------------------------------------------------------ hover (DOM forms) */

  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverTarget = useRef<AgentId | null>(null);
  const scheduleHover = useCallback((id: AgentId | null, center: number) => {
    if (hoverTarget.current === id) return;
    hoverTarget.current = id;
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    if (!id) {
      setHover(null);
      return;
    }
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null;
      if (!dragging.current) setHover({ id, center });
    }, HOVER_DELAY_MS);
  }, []);
  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    []
  );

  const centerOf = useCallback((el: Element): number => {
    const body = bodyRef.current?.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return r.left + r.width / 2 - (body?.left ?? 0);
  }, []);

  /* ------------------------------------------------------------ pointer (DOM forms) */

  const formRef = useRef(form);
  formRef.current = form;
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;

  useEffect(() => {
    const body = bodyRef.current;
    if (!body || form === 'office') return;
    const agentEl = (e: Event): HTMLElement | null => (e.target instanceof Element ? (e.target.closest('[data-agent-id]') as HTMLElement | null) : null);
    const drag = attachDrag(body, {
      canStart: (e) => !(e.target instanceof Element && e.target.closest('button')),
      onStart: () => {
        dragging.current = true;
        setDragActive(true);
        scheduleHover(null, 0);
        setPinned((p) => (p?.kind === 'away' ? p : null));
        syncInteractive();
      },
      onEnd: () => {
        dragging.current = false;
        setDragActive(false);
        syncInteractive();
      },
      move: (dx, dy) => window.office.dragWidget(dx, dy),
      end: () => window.office.endWidgetDrag()
    });
    const onOver = (e: MouseEvent): void => {
      const el = agentEl(e);
      scheduleHover(el?.dataset.agentId ?? null, el ? centerOf(el) : 0);
    };
    const onLeave = (): void => scheduleHover(null, 0);
    const onClick = (e: MouseEvent): void => {
      if (drag.justDragged()) return;
      const el = agentEl(e);
      const id = el?.dataset.agentId;
      if (id && el) {
        const p = pinnedRef.current;
        if (p?.kind === 'quick' && p.id === id) setPinned(null);
        else openQuick(id, centerOf(el));
        return;
      }
      if (formRef.current === 'pill') setPinned((p) => (p?.kind === 'pillList' ? null : { kind: 'pillList' }));
      else setPinned((p) => (p?.kind === 'quick' ? null : p));
    };
    // (v0.2.1) a double click on blank space does nothing: the form is chosen in Settings only
    const onDbl = (e: MouseEvent): void => {
      if (drag.justDragged()) return;
      const id = agentEl(e)?.dataset.agentId;
      if (id) openPerson(id);
    };
    const onCtx = (e: MouseEvent): void => {
      e.preventDefault();
      menu(agentEl(e)?.dataset.agentId);
    };
    body.addEventListener('mouseover', onOver);
    body.addEventListener('mouseleave', onLeave);
    body.addEventListener('click', onClick);
    body.addEventListener('dblclick', onDbl);
    body.addEventListener('contextmenu', onCtx);
    return () => {
      drag.detach();
      body.removeEventListener('mouseover', onOver);
      body.removeEventListener('mouseleave', onLeave);
      body.removeEventListener('click', onClick);
      body.removeEventListener('dblclick', onDbl);
      body.removeEventListener('contextmenu', onCtx);
    };
  }, [form, ready, scheduleHover, centerOf, openQuick, openMain, menu, syncInteractive]);

  /* ------------------------------------------------------------ dismissal */

  // the pill list folds 2 s after the pointer leaves; the away card shows 10 s or until the pointer leaves it;
  // the quick card too when the window has no focus, so no blur will close it (pinnedLeaveDelay)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerInside = useRef(false);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const clear = (): void => {
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    };
    const onEnter = (): void => {
      pointerInside.current = true;
      clear();
    };
    const onLeave = (): void => {
      pointerInside.current = false;
      clear();
      const p = pinnedRef.current;
      const delay = p ? pinnedLeaveDelay(p.kind, document.hasFocus()) : null;
      if (p && delay !== null) leaveTimer.current = setTimeout(() => setPinned((q) => (q?.kind === p.kind ? null : q)), delay);
    };
    frame.addEventListener('mouseenter', onEnter);
    frame.addEventListener('mouseleave', onLeave);
    return () => {
      frame.removeEventListener('mouseenter', onEnter);
      frame.removeEventListener('mouseleave', onLeave);
      clear();
    };
  }, []);
  useEffect(() => {
    if (pinned?.kind !== 'away') return;
    const timer = setTimeout(() => {
      if (!pointerInside.current) setPinned((q) => (q?.kind === 'away' ? null : q));
    }, AWAY_SHOW_MS);
    return () => clearTimeout(timer);
  }, [pinned]);
  useEffect(() => {
    const onBlur = (): void => setPinned((p) => (p?.kind === 'quick' || p?.kind === 'pillList' ? null : p));
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPinned(null);
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  /* ------------------------------------------------------------ dev params (browser mock only) */

  useEffect(() => {
    if (!ready) return;
    const d = dev.current;
    if (d.hover === undefined && d.quick === undefined && !d.pillOpen) return;
    const timer = setTimeout(() => {
      const list = entriesRef.current;
      const pick = (i: number): { id: AgentId; center: number } | null => {
        const e = list[i];
        if (!e) return null;
        const id = e.agent.id;
        if (formRef.current === 'office') {
          const r = engineRef.current?.agentScreenRect(id);
          return { id, center: r ? r.x + r.width / 2 : 0 };
        }
        const el = bodyRef.current?.querySelector(`[data-agent-id="${CSS.escape(id)}"]`);
        return { id, center: el ? centerOf(el) : 0 };
      };
      if (d.quick !== undefined) {
        const p = pick(d.quick);
        if (p) openQuick(p.id, p.center);
      } else if (d.hover !== undefined) {
        const p = pick(d.hover);
        if (p) setHover(p);
      } else if (d.pillOpen) setPinned({ kind: 'pillList' });
    }, 900);
    return () => clearTimeout(timer);
  }, [ready, centerOf, openQuick]);

  /* ------------------------------------------------------------ office form handlers */

  const officeHandlers = useMemo(
    () => ({
      hover: (id: AgentId | null, center: number) => scheduleHover(id, center),
      delivery: (id: AgentId, center: number) => openQuick(id, center),
      click: (id: AgentId | null, center: number) => {
        if (id) {
          const p = pinnedRef.current;
          if (p?.kind === 'quick' && p.id === id) setPinned(null);
          else openQuick(id, center);
        } else setPinned((p) => (p?.kind === 'quick' ? null : p));
      },
      activate: (id: AgentId) => openPerson(id),
      context: (id: AgentId | null) => menu(id),
      over: (over: boolean) => {
        engineOver.current = over;
        syncInteractive();
      },
      drag: (dx: number, dy: number) => window.office.dragWidget(dx, dy),
      dragStart: () => {
        dragging.current = true;
        setDragActive(true);
        scheduleHover(null, 0);
        setPinned((p) => (p?.kind === 'away' ? p : null));
        syncInteractive();
      },
      dragEnd: () => {
        dragging.current = false;
        setDragActive(false);
        window.office.endWidgetDrag();
        syncInteractive();
      }
    }),
    [scheduleHover, openQuick, openMain, menu, syncInteractive]
  );

  /* ------------------------------------------------------------ render */

  const bodyWidth = bodyRef.current?.getBoundingClientRect().width ?? 0;
  const precise = { off: preciseOff, open: () => void window.office.showMainWindow(undefined, { settingsTab: 'hooks' }) };
  const common = { t, locale, now, still: calm, precise };
  let overlay: React.JSX.Element | null = null;
  let overlayMargin = 0;
  const quickEntry = pinned?.kind === 'quick' ? entryById(pinned.id) : undefined;
  // the same person delivered again while their quick card is open: show the new one, and the
  // open card counts as having seen it (docs/OFFICE.md §2.6)
  const newerDelivery = pinned?.kind === 'quick' && quickEntry?.agent.delivery && quickEntry.agent.delivery.at !== pinned.delivery?.at ? quickEntry.agent.delivery : undefined;
  useEffect(() => {
    if (!newerDelivery || pinned?.kind !== 'quick') return;
    const id = pinned.id;
    void window.office.acknowledge(id, newerDelivery.at).catch(() => undefined);
    setPinned((p) => (p?.kind === 'quick' && p.id === id ? { ...p, delivery: newerDelivery, acked: true } : p));
  }, [newerDelivery, pinned]);
  const hoverEntry = hover ? entryById(hover.id) : undefined;
  if (pinned?.kind === 'quick' && quickEntry) {
    overlay = <QuickCard {...common} entry={quickEntry} delivery={pinned.delivery} acked={pinned.acked} actions={quickActions} />;
    overlayMargin = overlayOffset(pinned.center, OVERLAY_WIDTH.quick, bodyWidth, anchor);
  } else if (hover && hoverEntry) {
    overlay = <HoverCard {...common} entry={hoverEntry} />;
    overlayMargin = overlayOffset(hover.center, OVERLAY_WIDTH.hover, bodyWidth, anchor);
  } else if (pinned?.kind === 'away') {
    const digest = awayDigest(agents, pinned.since, pinned.awayMs, now);
    if (digest) {
      overlay = (
        <AwayCard
          {...common}
          digest={digest}
          onPick={(e) => {
            const el = bodyRef.current?.querySelector(`[data-agent-id="${CSS.escape(e.agent.id)}"]`);
            openQuick(e.agent.id, el ? centerOf(el) : bodyWidth / 2);
          }}
        />
      );
    }
  } else if (pinned?.kind === 'pillList') {
    const needs = needsMeEntries(entries);
    overlay = (
      <PillList
        {...common}
        entries={needs.length > 0 ? needs : entries.slice(0, 5)}
        needsMe={needs.length > 0}
        onPick={(e) => openQuick(e.agent.id, bodyWidth / 2)}
      />
    );
  }

  const frameClass = [
    'ao-wframe',
    anchorIsBottom(anchor) ? 'is-bottom' : 'is-top',
    anchorIsRight(anchor) ? 'is-right' : 'is-left',
    `form-${form}`,
    focusOn ? 'is-focus' : '',
    reducedMotion ? 'is-reduced' : ''
  ]
    .filter(Boolean)
    .join(' ');

  const frozen = pinned?.kind === 'quick' ? pinned.order : null;
  const shownEntries = useMemo(() => (frozen ? keepOrder(entries, frozen) : entries), [entries, frozen]);
  const formProps = { entries: shownEntries, counts, t, locale, now, calm, focus: focusOn, zoom };
  return (
    <div className="ao-widget-root" data-testid="widget" data-form={form} data-anchor={anchor}>
      <div className={frameClass} ref={frameRef} data-testid="widget-frame" style={dragActive ? undefined : { minWidth: CARD_ROOM.width }}>
        <div className="ao-wbody" ref={bodyRef} style={form === 'office' ? undefined : { zoom }}>
          {form === 'office' ? (
            <OfficeBody
              staff={staff}
              agents={agents}
              stats={stats}
              locale={locale}
              scale={w.scale}
              reducedMotion={reducedMotion}
              sound={sound}
              focusMode={focusOn}
              handlers={officeHandlers}
              engineRef={engineRef}
            />
          ) : !ready ? null : form === 'roster' ? (
            <RosterBody {...formProps} max={w.rosterMax} />
          ) : (
            <PillBody {...formProps} open={pinned?.kind === 'pillList'} />
          )}
          {demoCount > 0 ? (
            <span className="ao-wdemo" title={t('top.demoHint')} data-testid="widget-demo-tag">
              {t('wdg.demo')}
            </span>
          ) : null}
        </div>
        {quietLine ? (
          <span className="ao-wdnd" data-testid="widget-dnd">
            {quietLine}
          </span>
        ) : null}
        {overlay || !dragActive ? (
          <div
            className="ao-woverlay-slot"
            style={{
              ...(anchorIsRight(anchor) ? { marginRight: overlayMargin } : { marginLeft: overlayMargin }),
              ...(dragActive ? {} : { minHeight: CARD_ROOM.height })
            }}
          >
            {overlay}
          </div>
        ) : null}
      </div>
    </div>
  );
}
