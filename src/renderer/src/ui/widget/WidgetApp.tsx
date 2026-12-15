/**
 * Desktop widget: transparent window with the engine's `widget` scene (floating office
 * island), a status chip, hover tooltips, click-through handling, drag-to-move, click an
 * agent → open the main window, right click → native widget menu.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentId, AgentSnapshot } from '@shared/types';
import { createOfficeEngine } from '../../engine';
import type { OfficeEngine } from '../../engine/api';
import { agentPhrase } from '../../i18n/agentText';
import { connectOffice } from '../../store/bridge';
import { officeStore, useOffice } from '../../store/store';
import { useT } from '../hooks';
import { watchDevicePixelRatio } from '../lib/dpr';
import { exposeForE2E } from '../lib/e2e';
import './widget.css';

interface Tip {
  id: AgentId;
  x: number;
  y: number;
}

const DRAG_THRESHOLD = 3;

export function WidgetApp(): React.JSX.Element {
  const t = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<OfficeEngine | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  const agentsMap = useOffice((s) => s.agents);
  const order = useOffice((s) => s.order);
  const stats = useOffice((s) => s.stats);
  const locale = useOffice((s) => s.locale);
  const scale = useOffice((s) => s.settings.widget.scale);
  const reducedMotion = useOffice((s) => s.settings.reducedMotion);
  const sound = useOffice((s) => s.settings.sound);
  const ready = useOffice((s) => s.ready);
  const agents = useMemo(() => order.map((id) => agentsMap[id]).filter((a): a is AgentSnapshot => !!a), [agentsMap, order]);
  const present = agents.filter((a) => a.status !== 'offline').length;

  const initial = useRef({ locale, scale, reducedMotion, sound });
  initial.current = { locale, scale, reducedMotion, sound };

  useEffect(() => connectOffice(window.office, officeStore), []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let engine: OfficeEngine;
    try {
      engine = createOfficeEngine({
        canvas,
        scene: 'widget',
        locale: initial.current.locale,
        scale: initial.current.scale,
        reducedMotion: initial.current.reducedMotion,
        sound: initial.current.sound
      });
    } catch {
      return;
    }
    engineRef.current = engine;
    const offE2E = exposeForE2E('__aoWidgetEngine', engine);
    const s = officeStore.getState();
    engine.setAgents(s.order.map((id) => s.agents[id]).filter((a): a is AgentSnapshot => !!a));
    engine.setStats(s.stats);

    let overContent = false;
    let hovered: AgentId | null = null;
    let interactive: boolean | null = null;
    const setInteractive = (v: boolean): void => {
      if (v === interactive) return;
      interactive = v;
      window.office.setWidgetInteractive(v);
    };
    setInteractive(false);

    // drag state (screen coordinates: the window itself moves under the pointer)
    let drag: { id: number; lastX: number; lastY: number; moved: number; dx: number; dy: number; raf: number } | null = null;
    let suppressClickUntil = 0;

    const tipFor = (id: AgentId | null): void => {
      if (!id) return setTip(null);
      const r = engine.agentScreenRect(id);
      setTip(r ? { id, x: r.x + r.width / 2, y: r.y } : null);
    };

    const offs = [
      engine.on('pointerOverContent', (over) => {
        overContent = over;
        setInteractive(over || drag !== null);
      }),
      engine.on('hover', (id) => {
        hovered = id;
        tipFor(id);
      }),
      engine.on('select', (id) => {
        if (!id || Date.now() < suppressClickUntil) return;
        void window.office.showMainWindow(id);
      }),
      engine.on('contextMenu', () => window.office.showWidgetMenu())
    ];

    const flush = (): void => {
      if (!drag) return;
      drag.raf = 0;
      if (drag.dx !== 0 || drag.dy !== 0) {
        window.office.dragWidget(Math.round(drag.dx), Math.round(drag.dy));
        drag.dx = 0;
        drag.dy = 0;
      }
    };
    const onDown = (e: PointerEvent): void => {
      if (e.button !== 0 || hovered !== null || !overContent) return;
      drag = { id: e.pointerId, lastX: e.screenX, lastY: e.screenY, moved: 0, dx: 0, dy: 0, raf: 0 };
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('is-dragging');
      setInteractive(true);
    };
    const onMove = (e: PointerEvent): void => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.screenX - drag.lastX;
      const dy = e.screenY - drag.lastY;
      drag.lastX = e.screenX;
      drag.lastY = e.screenY;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved < DRAG_THRESHOLD) return;
      drag.dx += dx;
      drag.dy += dy;
      if (!drag.raf) drag.raf = requestAnimationFrame(flush);
    };
    const onUp = (e: PointerEvent): void => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.raf) cancelAnimationFrame(drag.raf);
      flush();
      if (drag.moved >= DRAG_THRESHOLD) suppressClickUntil = Date.now() + 250;
      drag = null;
      canvas.classList.remove('is-dragging');
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      setInteractive(overContent);
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    const ro = new ResizeObserver(() => engine.resize());
    ro.observe(canvas);
    // dragged to a display with another scale factor: the ResizeObserver does not fire
    const offDpr = watchDevicePixelRatio(() => engine.resize());
    const onVisibility = (): void => engine.setPaused(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      for (const off of offs) off();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      ro.disconnect();
      offDpr();
      offE2E();
      document.removeEventListener('visibilitychange', onVisibility);
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => engineRef.current?.setAgents(agents), [agents]);
  useEffect(() => engineRef.current?.setStats(stats), [stats]);
  useEffect(() => engineRef.current?.setLocale(locale), [locale]);
  useEffect(() => engineRef.current?.setOptions({ scale, reducedMotion, sound }), [scale, reducedMotion, sound]);
  // keep the tooltip anchored while agents move
  useEffect(() => {
    if (!tip) return;
    const r = engineRef.current?.agentScreenRect(tip.id);
    if (!r) setTip(null);
    else if (Math.abs(r.x + r.width / 2 - tip.x) > 1 || Math.abs(r.y - tip.y) > 1) setTip({ id: tip.id, x: r.x + r.width / 2, y: r.y });
  }, [agents, tip]);

  const tipAgent = tip ? agentsMap[tip.id] : undefined;

  return (
    <div className="ao-widget-root" data-testid="widget">
      <canvas ref={canvasRef} className="ao-widget-canvas" />
      {ready ? (
        <div
          className="ao-widget-chip"
          onMouseEnter={() => window.office.setWidgetInteractive(true)}
          onMouseLeave={() => window.office.setWidgetInteractive(false)}
          onClick={() => void window.office.showMainWindow()}
          onContextMenu={(e) => {
            e.preventDefault();
            window.office.showWidgetMenu();
          }}
          data-testid="widget-chip"
        >
          {present === 0 ? (
            <span className="ao-widget-empty">{t('widget.empty')}</span>
          ) : (
            <>
              <span className="ao-wchip st-working" title={t('widget.chipWorking', { n: stats.working })}>
                <i />
                {stats.working}
              </span>
              <span className={`ao-wchip st-waiting${stats.waiting > 0 ? ' is-hot' : ''}`} title={t('widget.chipWaiting', { n: stats.waiting })}>
                <i />
                {stats.waiting}
              </span>
            </>
          )}
        </div>
      ) : null}
      {tip && tipAgent ? (
        <div className="ao-widget-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">
          <b>{tipAgent.displayName}</b>
          <span>{agentPhrase(tipAgent, locale)}</span>
        </div>
      ) : null}
    </div>
  );
}
