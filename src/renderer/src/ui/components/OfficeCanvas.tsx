/**
 * The office scene: owns ONE engine instance (`scene: 'office'`) and keeps it in sync with
 * the store (agents, stats, selection, follow, locale, options). Handles resize/dpr,
 * visibility pause, camera commands, floating zoom/fit/follow controls and the empty state.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentSnapshot } from '@shared/types';
import { createOfficeEngine } from '../../engine';
import type { OfficeEngine } from '../../engine/api';
import { presentCount } from '../../store/selectors';
import { officeActions, useOffice } from '../../store/store';
import { useT } from '../hooks';
import { watchDevicePixelRatio } from '../lib/dpr';
import { openAgentDelivery } from '../lib/deliveries';
import { exposeForE2E } from '../lib/e2e';
import { Icon } from './Icon';
import { Toasts } from './Toasts';

/** one +/− click zooms by this factor (the engine clamps and snaps, see engine/api.ts) */
const ZOOM_BUTTON_FACTOR = 1.2;

/**
 * Narrow layout: a click on a person opens the roster drawer only after this long (the common
 * system double-click interval), and not at all when it turns out to be a double-click. Opened
 * at once, the drawer and its scrim cover the canvas before the second click lands, so a
 * double-click on a person (follow) could never reach the office.
 */
const DRAWER_AFTER_CLICK_MS = 500;

export function OfficeCanvas({ narrow }: { narrow: boolean }): React.JSX.Element {
  const t = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<OfficeEngine | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | 'auto'>('auto');

  const agentsMap = useOffice((s) => s.agents);
  const order = useOffice((s) => s.order);
  const stats = useOffice((s) => s.stats);
  const selectedId = useOffice((s) => s.selectedId);
  const followId = useOffice((s) => s.followId);
  const locale = useOffice((s) => s.locale);
  const sound = useOffice((s) => s.settings.sound);
  const reducedMotion = useOffice((s) => s.settings.reducedMotion);
  const viewCommand = useOffice((s) => s.viewCommand);
  const ready = useOffice((s) => s.ready);
  const drawerOpen = useOffice((s) => s.ui.drawerOpen);
  const staff = useOffice((s) => s.staff);

  const agents = useMemo(
    () => order.map((id) => agentsMap[id]).filter((a): a is AgentSnapshot => !!a),
    [agentsMap, order]
  );
  const present = useMemo(() => presentCount(agentsMap), [agentsMap]);
  const followName = followId ? agentsMap[followId]?.displayName : undefined;

  // latest values for the (once-created) engine
  const initial = useRef({ locale, sound, reducedMotion });
  initial.current = { locale, sound, reducedMotion };
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;

  /* ---------- engine lifecycle ---------- */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let engine: OfficeEngine;
    try {
      engine = createOfficeEngine({
        canvas,
        scene: 'office',
        locale: initial.current.locale,
        scale: 'auto',
        sound: initial.current.sound,
        reducedMotion: initial.current.reducedMotion
      });
    } catch (err) {
      setEngineError(err instanceof Error ? err.message : String(err));
      return;
    }
    engineRef.current = engine;
    const offE2E = exposeForE2E('__aoEngine', engine);
    let drawerTimer: ReturnType<typeof setTimeout> | undefined;
    const cancelDrawer = (): void => {
      if (drawerTimer !== undefined) clearTimeout(drawerTimer);
      drawerTimer = undefined;
    };
    const offs = [
      engine.on('select', (id) => {
        officeActions().select(id);
        cancelDrawer();
        if (!id || !narrowRef.current) return;
        drawerTimer = setTimeout(() => {
          drawerTimer = undefined;
          const s = officeActions();
          if (narrowRef.current && s.selectedId === id) s.setDrawerOpen(true);
        }, DRAWER_AFTER_CLICK_MS);
      }),
      engine.on('activate', (id) => {
        cancelDrawer(); // a double-click follows the person on the canvas: no drawer over it
        officeActions().setFollow(id);
      }),
      cancelDrawer,
      // (WP10/WP12) the desk object, a department sign, a person's name tag
      engine.on('openDelivery', (id) => void openAgentDelivery(id)),
      engine.on('openDepartment', (departmentId) => officeActions().openPanel({ kind: 'department', departmentId })),
      engine.on('openStaff', (staffId) => officeActions().openPanel({ kind: 'profile', staffId }))
    ];
    // push current state immediately (effects below only fire on change)
    const s = officeActions();
    if (s.staff) engine.setStaff(s.staff);
    engine.setAgents(s.order.map((id) => s.agents[id]).filter((a): a is AgentSnapshot => !!a));
    engine.setStats(s.stats);
    engine.select(s.selectedId);
    engine.follow(s.followId);

    const ro = new ResizeObserver(() => engine.resize());
    ro.observe(canvas);

    // moved to a display with another scale factor: the ResizeObserver does not fire
    const offDpr = watchDevicePixelRatio(() => engine.resize());

    const onVisibility = (): void => engine.setPaused(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();

    return () => {
      for (const off of offs) off();
      offE2E();
      ro.disconnect();
      offDpr();
      document.removeEventListener('visibilitychange', onVisibility);
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  /* ---------- store → engine ---------- */
  useEffect(() => {
    if (staff) engineRef.current?.setStaff(staff);
  }, [staff]);
  useEffect(() => engineRef.current?.setAgents(agents), [agents]);
  useEffect(() => engineRef.current?.setStats(stats), [stats]);
  useEffect(() => engineRef.current?.select(selectedId), [selectedId]);
  useEffect(() => engineRef.current?.follow(followId), [followId]);
  useEffect(() => engineRef.current?.setLocale(locale), [locale]);
  useEffect(() => engineRef.current?.setOptions({ sound, reducedMotion }), [sound, reducedMotion]);
  useEffect(() => engineRef.current?.setOptions({ scale: zoom }), [zoom]);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !viewCommand) return;
    if (viewCommand.kind === 'focus' && viewCommand.id) engine.focus(viewCommand.id);
    else if (viewCommand.kind === 'reset') {
      setZoom('auto');
      engine.setOptions({ scale: 'auto' });
      engine.resetView();
    }
  }, [viewCommand]);

  // multiply the scale the engine actually uses (also right after an 'auto' fit); the engine
  // clamps it to its range and snaps it to whole device pixels when close (anchored at the centre)
  const zoomBy = (dir: 1 | -1): void => {
    const engine = engineRef.current;
    if (!engine) return;
    setZoom(engine.getScale() * (dir > 0 ? ZOOM_BUTTON_FACTOR : 1 / ZOOM_BUTTON_FACTOR));
  };

  const showEmpty = ready && present === 0 && !engineError;

  return (
    <section className="ao-office" aria-label={t('office.label')} data-testid="office">
      <canvas ref={canvasRef} className="ao-office-canvas" data-testid="office-canvas" />

      {engineError ? <div className="ao-office-error">{engineError}</div> : null}

      {followName ? (
        <div className="ao-follow-chip">
          <Icon name="eye" size={14} />
          <span>{t('office.following', { name: followName })}</span>
          <button type="button" className="ao-chip-close" onClick={() => officeActions().setFollow(null)} aria-label={t('office.stopFollow')} title={t('office.stopFollow')}>
            <Icon name="close" size={7} />
          </button>
        </div>
      ) : null}

      <div className="ao-office-controls" role="toolbar" aria-label={t('office.label')}>
        <button type="button" className="ao-tool-btn" onClick={() => zoomBy(1)} title={t('office.zoomIn')} aria-label={t('office.zoomIn')}>
          <Icon name="plus" size={14} />
        </button>
        <button type="button" className="ao-tool-btn" onClick={() => zoomBy(-1)} title={t('office.zoomOut')} aria-label={t('office.zoomOut')}>
          <Icon name="minus" size={14} />
        </button>
        <button type="button" className="ao-tool-btn" onClick={() => officeActions().requestView('reset')} title={`${t('office.fit')} (0)`} aria-label={t('office.fit')}>
          <Icon name="fit" size={14} />
        </button>
        <span className="ao-tool-sep" />
        <button
          type="button"
          className={`ao-tool-btn${followId ? ' is-toggled' : ''}`}
          onClick={() => officeActions().toggleFollow()}
          disabled={!selectedId && !followId}
          aria-pressed={!!followId}
          title={t('office.follow')}
          aria-label={t('office.follow')}
        >
          <Icon name="eye" size={14} />
        </button>
      </div>

      {/* narrow layouts: the drawer covers the right edge, toasts move next to it */}
      <Toasts besideDrawer={narrow && drawerOpen} />

      {showEmpty ? <EmptyOffice /> : null}
    </section>
  );
}

function EmptyOffice(): React.JSX.Element {
  const t = useT();
  return (
    <div className="ao-empty" data-testid="empty-office">
      <div className="ao-empty-card">
        <div className="ao-empty-art" aria-hidden="true">
          <span className="ao-empty-desk" />
          <span className="ao-empty-desk" />
          <span className="ao-empty-desk" />
          <span className="ao-empty-plant" />
        </div>
        <h2>{t('office.empty.title')}</h2>
        <p>{t('office.empty.body')}</p>
        <div className="ao-empty-actions">
          <button
            type="button"
            className="ao-btn primary"
            onClick={() => void window.office.updateSettings({ demoMode: 'on' })}
            data-testid="empty-demo"
          >
            <Icon name="sparkle" size={14} />
            {t('office.empty.demo')}
          </button>
          <button type="button" className="ao-btn" onClick={() => officeActions().openDialog({ kind: 'dispatch' })}>
            <Icon name="plus" size={14} />
            {t('office.empty.dispatch')}
          </button>
          <button type="button" className="ao-btn ghost" onClick={() => officeActions().openDialog({ kind: 'settings', tab: 'claude' })}>
            <Icon name="plug" size={14} />
            {t('office.empty.howto')}
          </button>
        </div>
      </div>
    </div>
  );
}
