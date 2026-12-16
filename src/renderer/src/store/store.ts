/**
 * Renderer store (zustand). State + actions; pure transitions live in ./reducers.ts.
 * `createOfficeStore()` builds an isolated store (tests); `officeStore` is the app singleton.
 */
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { InitialState } from '@shared/ipc';
import type { StaffDirectory, StaffInfo } from '@shared/staff';
import { defaultSettings } from '@shared/settings';
import type {
  AgentId,
  AgentsUpdate,
  ClaudeEnvInfo,
  FeedItem,
  Locale,
  RolePreset,
  Settings
} from '@shared/types';
import { navigatorLocale, resolveLocale } from '../i18n';
import type { DeliveryView } from './delivery';
import {
  applyAgentsUpdate,
  initialAgentsSlice,
  pushCapped,
  pushFeed,
  reconcileSelection,
  TOAST_LIMIT,
  type AgentsSlice,
  type SelectionState
} from './reducers';

export type SettingsTab = 'general' | 'office' | 'claude' | 'hooks' | 'widget' | 'about';
export const SETTINGS_TABS: readonly SettingsTab[] = ['general', 'office', 'claude', 'hooks', 'widget', 'about'];

export type Dialog = { kind: 'dispatch' } | { kind: 'settings'; tab: SettingsTab } | null;

/**
 * (WP10/WP12) Stacked panels over the office: the team view, a profile, the wardrobe, a
 * department's settings and the delivery card. The top one is shown above the others; Esc /
 * close pops it (team → profile → delivery card → back to the profile → back to the team).
 */
export type Panel =
  | { kind: 'team' }
  | { kind: 'profile'; staffId: string }
  | { kind: 'wardrobe'; staffId: string }
  | { kind: 'department'; departmentId: string }
  | { kind: 'delivery'; view: DeliveryView };

/** (WP9) 'maybe': a guessed wait (feed `params.certain === 0`), pale amber, never 需要你处理 */
export type ToastLevel = 'info' | 'success' | 'warning' | 'maybe' | 'error';

export interface Toast {
  id: string;
  level: ToastLevel;
  at: number;
  /** live feed item (localized at render time) */
  feed?: FeedItem;
  /** already-localized text for app-generated toasts */
  text?: string;
  agentId?: AgentId;
}

/** Feed kinds that pop an in-app toast while the window is focused. */
/**
 * (WP9) How a feed item is drawn (toast, ticker): its level, except that a guessed wait
 * (`params.certain === 0`, TRUST.md §2.4) gets the pale-amber 'maybe' look instead of 'warning'.
 */
export function feedLook(item: Pick<FeedItem, 'kind' | 'level' | 'params'>): ToastLevel {
  if (item.kind === 'waiting') {
    const c = item.params?.certain;
    return c === 0 || c === '0' ? 'maybe' : 'warning';
  }
  if (item.kind === 'error') return 'error';
  if (item.kind === 'finished') return 'success';
  return item.level;
}

export const TOAST_KINDS: ReadonlySet<FeedItem['kind']> = new Set(['waiting', 'error', 'finished']);

export const PANEL_MIN = 320;
export const PANEL_MAX = 520;
export const PANEL_DEFAULT = 380;

export interface UiState {
  panelCollapsed: boolean;
  panelWidth: number;
  /** narrow layouts (< 1100px): the side panel is an overlay drawer */
  drawerOpen: boolean;
  dialog: Dialog;
  hooksPreviewOpen: boolean;
  /** onboarding forced open (URL param / "show again") regardless of settings.onboardingDone */
  onboardingOpen: boolean;
  search: string;
  collapsedGroups: Record<string, boolean>;
  feedExpanded: boolean;
  /** (WP10/WP12) stacked panels, bottom first */
  panels: Panel[];
}

/** One-shot camera commands for the office canvas (consumed by nonce). */
export interface ViewCommand {
  kind: 'focus' | 'reset';
  id?: AgentId;
  nonce: number;
}

export interface OfficeState extends AgentsSlice, SelectionState {
  ready: boolean;
  loadError: string | null;
  appVersion: string;
  settings: Settings;
  /** locale used when settings.locale === 'auto' */
  systemLocale: Locale;
  /** resolved UI locale */
  locale: Locale;
  env: ClaudeEnvInfo | null;
  envLoading: boolean;
  roles: RolePreset[];
  feed: FeedItem[];
  toasts: Toast[];
  ui: UiState;
  viewCommand: ViewCommand | null;
  /** select (and focus) this agent as soon as it shows up (e.g. right after dispatch) */
  pendingSelectId: AgentId | null;
  /** (WP12) the staff directory (`InitialState.staff` / `staff:update`); null until known */
  staff: StaffDirectory | null;
}

export interface OfficeActions {
  init(s: InitialState): void;
  setLoadError(message: string | null): void;
  applyUpdate(u: AgentsUpdate): void;
  setSettings(s: Settings): void;
  setEnv(e: ClaudeEnvInfo): void;
  setEnvLoading(loading: boolean): void;
  setRoles(r: RolePreset[]): void;
  /** add a live feed item; `toast` pops an in-app toast for waiting/error/finished */
  addFeed(item: FeedItem, toast?: boolean): void;
  pushToast(t: Omit<Toast, 'id' | 'at'> & { id?: string }): void;
  dismissToast(id: string): void;
  select(id: AgentId | null, opts?: { focus?: boolean }): void;
  /** select + focus now if known, otherwise as soon as an update brings it */
  selectWhenAvailable(id: AgentId): void;
  setFollow(id: AgentId | null): void;
  /** follow the selected agent, or stop following */
  toggleFollow(): void;
  requestView(kind: ViewCommand['kind'], id?: AgentId): void;
  openDialog(d: Exclude<Dialog, null>): void;
  closeDialog(): void;
  setHooksPreviewOpen(open: boolean): void;
  setOnboardingOpen(open: boolean): void;
  setSearch(q: string): void;
  toggleGroup(key: string): void;
  setPanelCollapsed(collapsed: boolean): void;
  setPanelWidth(width: number): void;
  setDrawerOpen(open: boolean): void;
  setFeedExpanded(open: boolean): void;
  /** (WP12) */
  setStaff(dir: StaffDirectory): void;
  /** (WP12) an edit's answer, merged at once (the `staff:update` push is throttled and comes later) */
  mergeStaffInfo(info: StaffInfo): void;
  /** (WP10/WP12) push a panel (the same kind on top is replaced, the same panel is not stacked twice) */
  openPanel(p: Panel): void;
  /** pop the top panel */
  closePanel(): void;
  closePanels(): void;
}

export type OfficeStore = OfficeState & OfficeActions;

const UI_STORAGE_KEY = 'agent-office.ui.v1';

interface PersistedUi {
  panelCollapsed?: boolean;
  panelWidth?: number;
  collapsedGroups?: Record<string, boolean>;
}

function readPersistedUi(): PersistedUi {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(UI_STORAGE_KEY) : null;
    const v: unknown = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? (v as PersistedUi) : {};
  } catch {
    return {};
  }
}

function writePersistedUi(ui: UiState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const data: PersistedUi = {
      panelCollapsed: ui.panelCollapsed,
      panelWidth: ui.panelWidth,
      collapsedGroups: ui.collapsedGroups
    };
    localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(data));
  } catch {
    /* storage unavailable: ignore */
  }
}

export function clampPanelWidth(w: number): number {
  return Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, Number.isFinite(w) ? w : PANEL_DEFAULT)));
}

export function initialUi(persist = true): UiState {
  const p = persist ? readPersistedUi() : {};
  return {
    panelCollapsed: p.panelCollapsed === true,
    panelWidth: clampPanelWidth(typeof p.panelWidth === 'number' ? p.panelWidth : PANEL_DEFAULT),
    drawerOpen: false,
    dialog: null,
    hooksPreviewOpen: false,
    onboardingOpen: false,
    search: '',
    collapsedGroups: p.collapsedGroups && typeof p.collapsedGroups === 'object' ? { ...p.collapsedGroups } : {},
    feedExpanded: false,
    panels: []
  };
}

let toastCounter = 0;

export function createOfficeStore(opts: { persistUi?: boolean; now?: () => number } = {}): StoreApi<OfficeStore> {
  const persist = opts.persistUi ?? true;
  const now = opts.now ?? Date.now;
  const systemLocale = navigatorLocale();
  const settings = defaultSettings();

  return createStore<OfficeStore>()((set, get) => {
    const setUi = (patch: Partial<UiState>, save = false): void => {
      const ui = { ...get().ui, ...patch };
      set({ ui });
      if (save && persist) writePersistedUi(ui);
    };

    return {
      ...initialAgentsSlice(),
      selectedId: null,
      followId: null,
      ready: false,
      loadError: null,
      appVersion: '',
      settings,
      systemLocale,
      locale: resolveLocale(settings.locale, systemLocale),
      env: null,
      envLoading: false,
      roles: [],
      feed: [],
      toasts: [],
      ui: initialUi(persist),
      viewCommand: null,
      pendingSelectId: null,
      staff: null,

      init(s) {
        const sys = s.settings.locale === 'auto' ? s.locale : get().systemLocale;
        const slice = applyAgentsUpdate(initialAgentsSlice(), s.agents);
        const sel = reconcileSelection({ selectedId: get().selectedId, followId: get().followId }, slice.agents);
        set({
          ...slice,
          ...sel,
          ready: true,
          loadError: null,
          appVersion: s.appVersion,
          staff: s.staff ?? get().staff,
          settings: s.settings,
          systemLocale: sys,
          locale: resolveLocale(s.settings.locale, sys)
        });
      },
      setLoadError(message) {
        set({ loadError: message });
      },
      applyUpdate(u) {
        const st = get();
        const prevSlice: AgentsSlice = { agents: st.agents, order: st.order, stats: st.stats, seq: st.seq };
        const next = applyAgentsUpdate(prevSlice, u);
        if (next === prevSlice) return; // stale
        const sel = reconcileSelection({ selectedId: st.selectedId, followId: st.followId }, next.agents);
        const pending = st.pendingSelectId;
        if (pending && pending in next.agents) {
          set({
            ...next,
            ...sel,
            selectedId: pending,
            pendingSelectId: null,
            viewCommand: { kind: 'focus', id: pending, nonce: (st.viewCommand?.nonce ?? 0) + 1 }
          });
        } else {
          set({ ...next, ...sel });
        }
      },
      setSettings(s) {
        set({ settings: s, locale: resolveLocale(s.locale, get().systemLocale) });
      },
      setEnv(e) {
        set({ env: e, envLoading: false });
      },
      setEnvLoading(loading) {
        set({ envLoading: loading });
      },
      setRoles(r) {
        set({ roles: r });
      },
      addFeed(item, toast = false) {
        const feed = pushFeed(get().feed, item);
        if (toast && TOAST_KINDS.has(item.kind)) {
          const level = feedLook(item);
          const t: Toast = { id: `feed:${item.id}`, level, at: now(), feed: item, agentId: item.agentId };
          set({ feed, toasts: pushCapped(get().toasts, t, TOAST_LIMIT) });
        } else {
          set({ feed });
        }
      },
      pushToast(t) {
        const toast: Toast = { ...t, id: t.id ?? `toast:${++toastCounter}`, at: now() };
        set({ toasts: pushCapped(get().toasts, toast, TOAST_LIMIT) });
      },
      dismissToast(id) {
        set({ toasts: get().toasts.filter((x) => x.id !== id) });
      },
      select(id, o) {
        const st = get();
        const selectedId = id && id in st.agents ? id : null;
        // following someone else stops when the selection moves away
        const followId = st.followId && st.followId !== selectedId ? null : st.followId;
        set({
          selectedId,
          followId,
          viewCommand: o?.focus && selectedId ? { kind: 'focus', id: selectedId, nonce: (st.viewCommand?.nonce ?? 0) + 1 } : st.viewCommand
        });
      },
      selectWhenAvailable(id) {
        if (id in get().agents) {
          get().select(id, { focus: true });
          set({ pendingSelectId: null });
        } else set({ pendingSelectId: id });
      },
      setFollow(id) {
        const st = get();
        if (id && !(id in st.agents)) return;
        set(id ? { followId: id, selectedId: id } : { followId: null });
      },
      toggleFollow() {
        const st = get();
        if (st.followId) set({ followId: null });
        else if (st.selectedId) set({ followId: st.selectedId });
      },
      requestView(kind, id) {
        const nonce = (get().viewCommand?.nonce ?? 0) + 1;
        set({ viewCommand: { kind, id, nonce }, ...(kind === 'reset' ? { followId: null } : {}) });
      },
      openDialog(d) {
        setUi({ dialog: d });
      },
      closeDialog() {
        setUi({ dialog: null, hooksPreviewOpen: false });
      },
      setHooksPreviewOpen(open) {
        setUi({ hooksPreviewOpen: open });
      },
      setOnboardingOpen(open) {
        setUi({ onboardingOpen: open });
      },
      setSearch(q) {
        setUi({ search: q });
      },
      toggleGroup(key) {
        const cur = get().ui.collapsedGroups;
        const collapsedGroups = { ...cur };
        if (collapsedGroups[key]) delete collapsedGroups[key];
        else collapsedGroups[key] = true;
        setUi({ collapsedGroups }, true);
      },
      setPanelCollapsed(collapsed) {
        setUi({ panelCollapsed: collapsed }, true);
      },
      setPanelWidth(width) {
        setUi({ panelWidth: clampPanelWidth(width) }, true);
      },
      setDrawerOpen(open) {
        setUi({ drawerOpen: open });
      },
      setFeedExpanded(open) {
        setUi({ feedExpanded: open });
      },
      setStaff(dir) {
        set({ staff: dir });
      },
      mergeStaffInfo(info) {
        const dir = get().staff;
        if (!dir || !dir.staff.some((x) => x.id === info.id)) return;
        set({ staff: { ...dir, staff: dir.staff.map((x) => (x.id === info.id ? info : x)) } });
      },
      openPanel(p) {
        const panels = get().ui.panels;
        const top = panels[panels.length - 1];
        const same = (a: Panel, b: Panel): boolean => JSON.stringify(a) === JSON.stringify(b);
        const existing = panels.findIndex((x) => same(x, p));
        // reopening a panel that is already in the stack goes back to it
        if (existing >= 0) setUi({ panels: panels.slice(0, existing + 1) });
        else if (top && top.kind === p.kind) setUi({ panels: [...panels.slice(0, -1), p] });
        else setUi({ panels: [...panels, p] });
      },
      closePanel() {
        setUi({ panels: get().ui.panels.slice(0, -1) });
      },
      closePanels() {
        setUi({ panels: [] });
      }
    };
  });
}

/** App-wide singleton store. */
export const officeStore = createOfficeStore();

export function useOffice<T>(selector: (s: OfficeStore) => T): T {
  return useStore(officeStore, selector);
}

export const officeActions = (): OfficeStore => officeStore.getState();
