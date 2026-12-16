/**
 * Mini-office form (docs/WIDGET.md §2.1): the engine's `widget` scene (island, seats by
 * priority, live bubbles, caption strip, badges — engine work) in a canvas of the native size
 * × scale. Engine events are forwarded to WidgetApp; dragging works on empty island space.
 */
import { useEffect, useRef } from 'react';
import type { StaffDirectory } from '@shared/staff';
import type { AgentId, AgentSnapshot, Locale, OfficeStats } from '@shared/types';
import { createOfficeEngine } from '../../engine';
import type { OfficeEngine } from '../../engine/api';
import { watchDevicePixelRatio } from '../lib/dpr';
import { exposeForE2E } from '../lib/e2e';
import { attachDrag } from './drag';

/** Native size of the island scene (world px), × the widget scale = CSS px (main: WIDGET_NATIVE). */
export const OFFICE_NATIVE = { width: 210, height: 124 } as const;

export interface OfficeBodyHandlers {
  /** id + horizontal centre of the agent in body CSS px */
  hover(id: AgentId | null, center: number): void;
  click(id: AgentId | null, center: number): void;
  /** (WP10) the deliverable on a desk was clicked: show that person's delivery */
  delivery(id: AgentId, center: number): void;
  activate(id: AgentId): void;
  blankDouble(): void;
  context(id: AgentId | null): void;
  over(over: boolean): void;
  drag(dx: number, dy: number): void;
  dragEnd(): void;
  dragStart(): void;
}

export interface OfficeBodyProps {
  agents: AgentSnapshot[];
  stats: OfficeStats;
  locale: Locale;
  /** (WP12) the staff directory (names, looks, departments on the island) */
  staff: StaffDirectory | null;
  scale: number;
  reducedMotion: boolean;
  sound: boolean;
  focusMode: boolean;
  handlers: OfficeBodyHandlers;
  /** receives the engine (for agentScreenRect) */
  engineRef: React.MutableRefObject<OfficeEngine | null>;
}

export function OfficeBody(p: OfficeBodyProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const h = useRef(p.handlers);
  h.current = p.handlers;
  const initial = useRef(p);
  const { engineRef } = p;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const i = initial.current;
    let engine: OfficeEngine;
    try {
      engine = createOfficeEngine({
        canvas,
        scene: 'widget',
        locale: i.locale,
        scale: i.scale,
        reducedMotion: i.reducedMotion,
        sound: i.sound,
        focusMode: i.focusMode
      });
    } catch {
      return;
    }
    engineRef.current = engine;
    const offE2E = exposeForE2E('__aoWidgetEngine', engine);
    if (i.staff) engine.setStaff(i.staff);
    engine.setAgents(i.agents);
    engine.setStats(i.stats);

    let overContent = false;
    let hovered: AgentId | null = null;
    const center = (id: AgentId | null): number => {
      const r = id ? engine.agentScreenRect(id) : null;
      return r ? r.x + r.width / 2 : canvas.clientWidth / 2;
    };
    const drag = attachDrag(canvas, {
      canStart: () => hovered === null && overContent,
      onStart: () => h.current.dragStart(),
      move: (dx, dy) => h.current.drag(dx, dy),
      end: () => h.current.dragEnd()
    });
    const offs = [
      engine.on('pointerOverContent', (over) => {
        overContent = over;
        h.current.over(over);
      }),
      engine.on('hover', (id) => {
        hovered = id;
        h.current.hover(id, center(id));
      }),
      engine.on('select', (id) => {
        if (drag.justDragged() || drag.active) return;
        h.current.click(id, center(id));
      }),
      engine.on('activate', (id) => h.current.activate(id)),
      engine.on('openDelivery', (id) => {
        if (drag.justDragged() || drag.active) return;
        h.current.delivery(id, center(id));
      }),
      engine.on('contextMenu', (id) => h.current.context(id))
    ];
    const onDbl = (): void => {
      if (hovered === null && overContent && !drag.justDragged()) h.current.blankDouble();
    };
    canvas.addEventListener('dblclick', onDbl);
    const ro = new ResizeObserver(() => engine.resize());
    ro.observe(canvas);
    const offDpr = watchDevicePixelRatio(() => engine.resize());
    const onVisibility = (): void => engine.setPaused(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      for (const off of offs) off();
      drag.detach();
      canvas.removeEventListener('dblclick', onDbl);
      ro.disconnect();
      offDpr();
      offE2E();
      document.removeEventListener('visibilitychange', onVisibility);
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
      h.current.over(false);
    };
  }, [engineRef]);

  useEffect(() => {
    if (p.staff) engineRef.current?.setStaff(p.staff);
  }, [engineRef, p.staff]);
  useEffect(() => engineRef.current?.setAgents(p.agents), [engineRef, p.agents]);
  useEffect(() => engineRef.current?.setStats(p.stats), [engineRef, p.stats]);
  useEffect(() => engineRef.current?.setLocale(p.locale), [engineRef, p.locale]);
  useEffect(
    () => engineRef.current?.setOptions({ scale: p.scale, reducedMotion: p.reducedMotion, sound: p.sound, focusMode: p.focusMode }),
    [engineRef, p.scale, p.reducedMotion, p.sound, p.focusMode]
  );

  const width = OFFICE_NATIVE.width * p.scale;
  const height = OFFICE_NATIVE.height * p.scale;
  return (
    <div className="ao-woffice" data-engine="" style={{ width, height }} data-testid="widget-office">
      <canvas ref={canvasRef} className="ao-widget-canvas" />
    </div>
  );
}
