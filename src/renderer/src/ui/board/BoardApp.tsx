/**
 * Board page (docs/BOARD.md): the office, full size and read-only, on a second display.
 *
 * - Its own store instance (`persistUi: false`): the main window's saved UI preferences are never
 *   read or written from here.
 * - One office engine at the largest whole number of device pixels per art pixel that fits
 *   (`autoMinFill: 0`), everyone's name tag drawn, no sound, 20 fps (15 with reduced motion), no
 *   pointer listeners and no engine event subscriptions: nothing here selects, opens or
 *   acknowledges anything. The canvas also has `pointer-events: none`.
 * - Esc turns board mode off (main also catches it before the page does).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { AgentSnapshot } from '@shared/types';
import { createOfficeEngine } from '../../engine';
import type { OfficeEngine } from '../../engine/api';
import { connectOffice } from '../../store/bridge';
import { BeatFeed, feedBeats } from '../../store/beats';
import { collabRecord, createOfficeStore, type OfficeStore } from '../../store/store';
import { watchDevicePixelRatio } from '../lib/dpr';
import { exposeForE2E } from '../lib/e2e';
import { useMeView } from '../lib/me';
import { makeT } from '../../i18n';
import { boardLayout } from './layout';
import { BoardStrip } from './BoardStrip';
import { demoCount } from './strip';
import './board.css';

export const boardStore = createOfficeStore({ persistUi: false });

function useBoard<T>(selector: (s: OfficeStore) => T): T {
  return useStore(boardStore, selector);
}

interface Viewport {
  w: number;
  h: number;
  dpr: number;
}

function viewport(): Viewport {
  return { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 };
}

export function BoardApp(): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<OfficeEngine | null>(null);
  const [vp, setVp] = useState<Viewport>(viewport);
  const layout = useMemo(() => boardLayout(vp.w, vp.h, vp.dpr), [vp]);

  const ready = useBoard((s) => s.ready);
  const agentsMap = useBoard((s) => s.agents);
  const order = useBoard((s) => s.order);
  const stats = useBoard((s) => s.stats);
  const staff = useBoard((s) => s.staff);
  const feed = useBoard((s) => s.feed);
  const locale = useBoard((s) => s.locale);
  const meSettings = useBoard((s) => s.settings.me);
  const meView = useMeView({ me: meSettings }, locale);
  const reducedMotion = useBoard((s) => s.settings.reducedMotion);
  const collab = useBoard(collabRecord);
  const beatFeed = useRef<BeatFeed | null>(null);
  const agents = useMemo(() => order.map((id) => agentsMap[id]).filter((a): a is AgentSnapshot => !!a), [agentsMap, order]);
  // invented people present: say so on the board itself, as the top bar and the widget do
  const demo = useMemo(() => demoCount(agents), [agents]);

  const initial = useRef({ locale, reducedMotion });
  initial.current = { locale, reducedMotion };

  /* ---------- data: the same streams as every window; no toasts (never "focused") ---------- */
  useEffect(() => connectOffice(window.office, boardStore, { isFocused: () => false }), []);

  /* ---------- viewport ---------- */
  useEffect(() => {
    const update = (): void => setVp(viewport());
    window.addEventListener('resize', update);
    const offDpr = watchDevicePixelRatio(update);
    return () => {
      window.removeEventListener('resize', update);
      offDpr();
    };
  }, []);

  /* ---------- leave ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void window.office.setBoard?.(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ---------- engine ---------- */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reduced = initial.current.reducedMotion;
    const engine = createOfficeEngine({
      canvas,
      scene: 'office',
      locale: initial.current.locale,
      scale: 'auto',
      autoMinFill: 0,
      tagsAlways: true,
      pointerInput: false,
      sound: false,
      reducedMotion: reduced,
      maxFps: reduced ? 15 : 20
    });
    engineRef.current = engine;
    const offE2E = exposeForE2E('__aoBoardEngine', engine);
    const s = boardStore.getState();
    if (s.staff) engine.setStaff(s.staff);
    engine.setAgents(s.order.map((id) => s.agents[id]).filter((a): a is AgentSnapshot => !!a));
    engine.setStats(s.stats);
    const onVisibility = (): void => engine.setPaused(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();
    return () => {
      offE2E();
      document.removeEventListener('visibilitychange', onVisibility);
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (staff) engineRef.current?.setStaff(staff);
  }, [staff]);
  useEffect(() => engineRef.current?.setAgents(agents), [agents]);
  // (v0.3.0) the same beats as the main window's office, after the agents of the same update
  useEffect(() => {
    beatFeed.current ??= new BeatFeed();
    engineRef.current?.setCollab?.(collab);
    feedBeats(engineRef.current, beatFeed.current, collab, Date.now());
  }, [collab, agents]);
  useEffect(() => engineRef.current?.setStats(stats), [stats]);
  useEffect(() => engineRef.current?.setLocale(locale), [locale]);
  // (v0.3.0) my figure, as in the main window
  useEffect(() => engineRef.current?.setMe?.(meView), [meView]);
  useEffect(() => engineRef.current?.setOptions({ reducedMotion, maxFps: reducedMotion ? 15 : 20 }), [reducedMotion]);
  // the canvas got its new CSS size from the layout: measure it now
  useLayoutEffect(() => engineRef.current?.resize(), [layout]);

  useEffect(() => {
    if (ready) window.__aoReady = true;
  }, [ready]);

  const c = layout.canvas;
  return (
    <div className="ao-board" data-testid="board" data-ready={ready ? 'true' : 'false'} data-k={layout.k}>
      <canvas ref={canvasRef} className="ao-board-canvas" style={{ left: c.x, top: c.y, width: c.w, height: c.h }} />
      {ready ? <BoardStrip rect={layout.strip} agents={agentsMap} feed={feed} staff={staff} locale={locale} /> : null}
      {ready && demo > 0 ? (
        <div className="ao-board-demo-badge" data-testid="board-demo">
          {makeT(locale)('top.demo', { n: demo })}
        </div>
      ) : null}
    </div>
  );
}
