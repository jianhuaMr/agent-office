/**
 * Right side panel: agent list on top (compact when an agent is selected) and the detail
 * of the selected agent below; (v0.3.0) with nobody selected, 【今天】 below the list. Resizable (320–520px) and collapsible on wide windows; an
 * overlay drawer below 1100px.
 */
import { useRef } from 'react';
import { clampPanelWidth, officeActions, useOffice } from '../../store/store';
import { useT } from '../hooks';
import { AgentDetail } from './AgentDetail';
import { AgentList } from './AgentList';
import { Icon } from './Icon';
import { TodayPanel } from './TodayPanel';

export function SidePanel({ narrow }: { narrow: boolean }): React.JSX.Element | null {
  const t = useT();
  const width = useOffice((s) => s.ui.panelWidth);
  const collapsed = useOffice((s) => s.ui.panelCollapsed);
  const drawerOpen = useOffice((s) => s.ui.drawerOpen);
  const selected = useOffice((s) => (s.selectedId ? s.agents[s.selectedId] : undefined));
  const drag = useRef<{ startX: number; startW: number } | null>(null);

  if (narrow ? !drawerOpen : collapsed) return null;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (narrow) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startW: width };
    document.body.classList.add('is-resizing');
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return;
    officeActions().setPanelWidth(clampPanelWidth(drag.current.startW + (drag.current.startX - e.clientX)));
  };
  const onPointerUp = (): void => {
    drag.current = null;
    document.body.classList.remove('is-resizing');
  };

  const panel = (
    <aside
      className={`ao-panel${narrow ? ' is-drawer' : ''}${selected ? ' has-selection' : ' has-today'}`}
      style={narrow ? undefined : { width }}
      data-testid="side-panel"
    >
      {narrow ? null : (
        <div
          className="ao-panel-resize"
          role="separator"
          aria-orientation="vertical"
          aria-valuemin={320}
          aria-valuemax={520}
          aria-valuenow={width}
          aria-label={t('panel.resize')}
          title={t('panel.resize')}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={() => officeActions().setPanelWidth(380)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') officeActions().setPanelWidth(width + 16);
            if (e.key === 'ArrowRight') officeActions().setPanelWidth(width - 16);
          }}
        />
      )}
      <div className="ao-panel-head">
        <span className="ao-panel-title">
          <Icon name="user" size={14} />
          {t('list.title')}
        </span>
        <AgentCount />
        <button
          type="button"
          className="ao-icon-btn sm"
          onClick={() => (narrow ? officeActions().setDrawerOpen(false) : officeActions().setPanelCollapsed(true))}
          title={t('panel.collapse')}
          aria-label={t('panel.collapse')}
        >
          <Icon name={narrow ? 'close' : 'chevronRight'} size={14} />
        </button>
      </div>
      <div className="ao-panel-list">
        <AgentList compact={!!selected} />
      </div>
      {selected ? (
        <div className="ao-panel-detail">
          <AgentDetail agent={selected} />
        </div>
      ) : (
        // (v0.3.0) nobody selected: 【今天】
        <div className="ao-panel-detail ao-panel-today">
          <TodayPanel />
        </div>
      )}
    </aside>
  );

  if (!narrow) return panel;
  return (
    <>
      <div className="ao-drawer-scrim" onClick={() => officeActions().setDrawerOpen(false)} aria-hidden="true" />
      {panel}
    </>
  );
}

function AgentCount(): React.JSX.Element {
  const total = useOffice((s) => s.order.length);
  const present = useOffice((s) => s.stats.total - s.stats.offline);
  return (
    <span className="ao-panel-count" title={`${present} / ${total}`}>
      {present}
      <span className="ao-dim">/{total}</span>
    </span>
  );
}
