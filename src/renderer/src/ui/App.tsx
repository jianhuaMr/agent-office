/**
 * Main window root: wires the OfficeAPI into the store, lays out TopBar / office / side
 * panel / feed ticker, renders dialogs and handles global keyboard shortcuts.
 */
import { useEffect } from 'react';
import { connectOffice, reloadInitialState } from '../store/bridge';
import { neighborId } from '../store/reducers';
import { buildGroups, navigableIds } from '../store/selectors';
import { officeActions, officeStore, useOffice } from '../store/store';
import { DispatchDialog } from './components/DispatchDialog';
import { FeedTicker } from './components/FeedTicker';
import { HooksPreviewModal } from './components/HooksPreviewModal';
import { Icon } from './components/Icon';
import { OfficeCanvas } from './components/OfficeCanvas';
import { Panels } from './components/Panels';
import { acknowledgeOnce, openAgentDelivery } from './lib/deliveries';
import { Onboarding } from './components/Onboarding';
import { SettingsDialog } from './components/SettingsDialog';
import { SidePanel } from './components/SidePanel';
import { TopBar } from './components/TopBar';
import { isTypingTarget, useMediaQuery, useT } from './hooks';
import './app.css';

/** below this width the side panel becomes an overlay drawer */
export const NARROW_QUERY = '(max-width: 1099px)';

function focusSearch(narrow: boolean): void {
  const s = officeActions();
  if (narrow) s.setDrawerOpen(true);
  else if (s.ui.panelCollapsed) s.setPanelCollapsed(false);
  requestAnimationFrame(() => document.getElementById('ao-agent-search')?.focus());
}

function useKeyboard(narrow: boolean): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const s = officeActions();
      const onboarding = s.ready && (!s.settings.onboardingDone || s.ui.onboardingOpen);
      if (e.key === 'Escape') {
        if (s.ui.hooksPreviewOpen) s.setHooksPreviewOpen(false);
        else if (s.ui.dialog) s.closeDialog();
        else if (s.ui.panels.length > 0) s.closePanel();
        else if (onboarding) return;
        else if (s.ui.feedExpanded) s.setFeedExpanded(false);
        else if (s.selectedId) s.select(null);
        else if (narrow && s.ui.drawerOpen) s.setDrawerOpen(false);
        else return;
        e.preventDefault();
        return;
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      if (s.ui.dialog || s.ui.hooksPreviewOpen || s.ui.panels.length > 0 || onboarding) return;
      switch (e.key) {
        case '/':
          focusSearch(narrow);
          break;
        case 'n':
        case 'N':
          s.openDialog({ kind: 'dispatch' });
          break;
        case 'f':
        case 'F':
          s.toggleFollow();
          break;
        case '0':
          s.requestView('reset');
          break;
        case '[':
        case ']': {
          const groups = buildGroups(s.agents, s.order, s.ui.search, s.locale);
          const next = neighborId(navigableIds(groups, s.ui.collapsedGroups), s.selectedId, e.key === ']' ? 1 : -1);
          if (next) {
            s.select(next, { focus: true });
            document.querySelector(`[data-agent-id="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' });
          }
          break;
        }
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [narrow]);
}

/**
 * Selecting an employee who holds an unseen delivery (list or canvas) opens it (docs/OFFICE.md
 * §2.5): the delivery card, which acknowledges it once (docs/WIDGET.md §1.1), so the widget
 * takes the file away too. Not while another panel is open (that would bury it).
 */
function openDeliveryOnSelect(): () => void {
  let prevSelected: string | null = officeStore.getState().selectedId;
  return officeStore.subscribe((s) => {
    if (s.selectedId === prevSelected) return;
    prevSelected = s.selectedId;
    const id = s.selectedId;
    const d = id ? s.agents[id]?.delivery : undefined;
    if (!id || !d) return;
    if (s.ui.panels.length > 0 || s.ui.dialog) acknowledgeOnce(id, d.at);
    else openAgentDelivery(id);
  });
}

export function App(): React.JSX.Element {
  const t = useT();
  const narrow = useMediaQuery(NARROW_QUERY);
  const ready = useOffice((s) => s.ready);
  const loadError = useOffice((s) => s.loadError);
  const locale = useOffice((s) => s.locale);
  const dialog = useOffice((s) => s.ui.dialog);
  const hooksPreviewOpen = useOffice((s) => s.ui.hooksPreviewOpen);
  const showOnboarding = useOffice((s) => s.ready && (!s.settings.onboardingDone || s.ui.onboardingOpen));
  const reducedMotion = useOffice((s) => s.settings.reducedMotion);

  useEffect(() => connectOffice(window.office, officeStore), []);
  useEffect(() => openDeliveryOnSelect(), []);
  useKeyboard(narrow);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', reducedMotion);
  }, [reducedMotion]);
  // leaving the narrow layout closes the drawer
  useEffect(() => {
    if (!narrow) officeActions().setDrawerOpen(false);
  }, [narrow]);

  return (
    <div className={`ao-app${narrow ? ' is-narrow' : ''}`} data-testid="app" data-ready={ready || undefined}>
      <TopBar narrow={narrow} />
      <div className="ao-main">
        <OfficeCanvas narrow={narrow} />
        <SidePanel narrow={narrow} />
        {!ready ? (
          <div className="ao-boot" data-testid={loadError ? 'load-error' : 'loading'}>
            {loadError ? (
              <div className="ao-boot-card">
                <Icon name="warning" size={28} />
                <h2>{t('app.loadFailed')}</h2>
                <p className="ao-mono-small">{loadError}</p>
                <button type="button" className="ao-btn primary" onClick={() => void reloadInitialState(window.office, officeStore)}>
                  <Icon name="refresh" size={14} />
                  {t('app.retry')}
                </button>
              </div>
            ) : (
              <div className="ao-boot-card is-loading">
                <span className="ao-boot-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <p>{t('app.loading')}</p>
              </div>
            )}
          </div>
        ) : null}
      </div>
      <FeedTicker />

      {dialog?.kind === 'dispatch' ? <DispatchDialog /> : null}
      {dialog?.kind === 'settings' ? <SettingsDialog tab={dialog.tab} /> : null}
      <Panels />
      {hooksPreviewOpen ? <HooksPreviewModal /> : null}
      {showOnboarding && !dialog ? <Onboarding /> : null}
    </div>
  );
}
