/**
 * (WP12) The staff directory at run time: binds agents to persistent people, keeps their
 * statistics, answers the IPC (`staff:*`, `departments:edit`) and pushes `staff:update`.
 *
 * - The registry asks `identify()` synchronously for a live agent without identity: a known
 *   folder binds at once (the feed's "arrived" already carries the person's name). Unknown
 *   folders resolve their department key asynchronously and are bound on the next reconcile.
 * - History replay binds nothing while it runs; `afterInitialLoad()` resolves the folders,
 *   migrates on the very first run (no staff.json) and binds everything eligible in creation
 *   order. Eligible: in the office, or active at or after `recordingSince`.
 * - Activity and finished turns of agents not bound yet wait in a small queue.
 * - Demo agents get an in-memory directory (`buildDemoDirectory`); their edits stay in memory.
 * - A staff.json that cannot be read (the store is read-only: nobody hired, edits refused) is
 *   read again in the background (`RECOVER_DELAYS_MS`, the last pause repeating) and once more
 *   on an edit or a directory request; when it can be read the directory loads it, binds the
 *   sessions present and pushes the update.
 *
 * Rules are in logic.ts (pure), I/O in store.ts.
 */
import { buildDemoDirectory, type DemoStaffResult } from '@shared/demoStaff';
import type { DeliveryItem } from '@shared/delivery';
import type { StaffPreview } from '@shared/ipc';
import { PERMANENT_AREAS, TEMP_AREA, type DepartmentInfo, type StaffDirectory, type StaffInfo } from '@shared/staff';
import type { AgentId, AgentSnapshot, Locale } from '@shared/types';
import type { AgentIdentity, AgentPresence, StaffHooks, TurnOutcome } from '../model/identity';
import { findDepartmentKey, normalizeDir, TEMP_PROJECT_KEY, type DepartmentKey, type DepartmentKeyEnv, type GitProbe } from './departments';
import { emptyStaffFile, type StaffFile, type StoredDepartment, type StoredStaff } from './file';
import {
  assignArea,
  bindStaff,
  departmentByKey,
  departmentName,
  editDepartment,
  editStaff,
  ensureDepartment,
  findDepartment,
  findStaff,
  localDayKey,
  migrate,
  nextFreeStaff,
  DAY_MS,
  foldTemporaryDepartments,
  pruneFile,
  TEMP_DEPARTMENT_NAME,
  turnCountable,
  recordActivity,
  recordTurn,
  refreshAutoTheme,
  reviseTurn,
  staffName,
  toDirectory,
  toStaffInfo,
  type MigrationAgent
} from './logic';
import type { StaffStore } from './store';

/** what the service needs from the registry */
export interface StaffRegistryPort {
  presence(): AgentPresence[];
  setIdentity(id: AgentId, identity: AgentIdentity | undefined): void;
  /** snapshots (demo directory only) */
  list(): AgentSnapshot[];
}

export interface StaffServiceOptions {
  store: StaffStore;
  locale: () => Locale;
  /** settings.nicknames (read once, for the migration) */
  nicknames: () => Record<string, string>;
  env: DepartmentKeyEnv;
  now?: () => number;
  /** min interval between `staff:update` pushes (default 500 ms = 2 Hz) */
  emitIntervalMs?: number;
  /** `.git` probe (default: the store's); 'unknown' = could not be checked */
  hasGitEntry?: (dir: string) => Promise<GitProbe>;
  /** a folder whose key could not be determined is looked at again after this (default 5 min) */
  uncertainRetryMs?: number;
  /** pauses between background reads of a staff.json that could not be read (the last repeats) */
  recoverDelaysMs?: readonly number[];
  log?: (msg: string) => void;
}

/** a subagent whose type is still unknown waits this long before it is taken as general-purpose */
export const INTERN_TYPE_WAIT_MS = 2_000;
/**
 * a folder whose `.git` probe could not answer (no permission, timed out) is probed again at most
 * this often: never a retry storm against a protected folder or a hung mount
 */
export const UNCERTAIN_KEY_RETRY_MS = 5 * 60_000;
/** pauses between background attempts to read a staff.json that could not be read; the last repeats */
export const RECOVER_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000, 60_000];
/** an edit or a directory request tries to read it again at most this often */
const RECOVER_ON_DEMAND_MS = 1_000;
/** "last worked" moves are saved / pushed at most this often per person */
const ACTIVITY_SAVE_MS = 60_000;
const PENDING_MAX = 500;
const MAX_ID = 512;
const MAX_PATH = 4096;
const DEMO_PREFIX = 'demo-';

interface DemoState {
  result: DemoStaffResult;
  sig: string;
}

export class StaffService implements StaffHooks {
  private readonly store: StaffStore;
  /** the store's data (replaced when a staff.json that could not be read is read after all) */
  private file: StaffFile;
  private readonly opts: StaffServiceOptions;
  private readonly clock: () => number;
  private readonly hasGit: (dir: string) => Promise<GitProbe>;
  private registry?: StaffRegistryPort;
  private ready = false;
  private disposed = false;

  /** agent -> person, for the agents of this run */
  private readonly bound = new Map<AgentId, string>();
  /** agents whose persisted person was taken by an agent present before them: bind anew */
  private readonly reseat = new Set<AgentId>();
  /** when each bound agent was last seen arriving in the office (who keeps a contested person) */
  private readonly presentSince = new Map<AgentId, number>();
  private presentMap = new Map<string, AgentId>();
  private readonly pendingDays = new Map<AgentId, Map<string, number>>();
  private readonly pendingTurns = new Map<AgentId, TurnOutcome[]>();
  private readonly activitySavedAt = new Map<string, number>();

  private readonly keys = new Map<string, DepartmentKey>();
  private readonly inflight = new Map<string, Promise<DepartmentKey>>();
  /** folders whose key came out uncertain: not before this time again (epoch ms) */
  private readonly uncertainUntil = new Map<string, number>();

  private demo?: DemoState;
  private demoEpoch?: number;
  private readonly demoStaffEdits = new Map<string, Partial<Pick<StaffInfo, 'name' | 'title' | 'appearance'>> & { resetAppearance?: boolean }>();
  private readonly demoDeptEdits = new Map<string, Partial<Pick<DepartmentInfo, 'name' | 'theme' | 'themeSource' | 'area' | 'pinned'>>>();

  private readonly listeners = new Set<(dir: StaffDirectory) => void>();
  private emitTimer: ReturnType<typeof setTimeout> | undefined;
  private lastEmitAt = Number.NEGATIVE_INFINITY;
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  private reconcileTimerAt = 0;
  private recoverTimer: ReturnType<typeof setTimeout> | undefined;
  private recoverAttempts = 0;
  private recovering?: Promise<boolean>;
  private lastRecoverAt = Number.NEGATIVE_INFINITY;

  constructor(opts: StaffServiceOptions) {
    this.opts = opts;
    this.store = opts.store;
    this.file = opts.store.data;
    this.clock = opts.now ?? (() => Date.now());
    this.hasGit = opts.hasGitEntry ?? ((d) => this.store.hasGitEntry(d));
    this.tidyFile();
    if (this.store.readOnly) this.scheduleRecover();
  }

  private tidyFile(): void {
    const folded = foldTemporaryDepartments(this.file, this.opts.env.homeDir, this.clock());
    if (pruneFile(this.file, this.clock()) || folded) this.store.changed();
  }

  attach(registry: StaffRegistryPort): void {
    this.registry = registry;
  }

  get recordingSince(): number {
    return this.file.recordingSince;
  }

  /* ------------------------------------------------------------ registry hooks */

  identify(agent: AgentPresence, arriving = false): AgentIdentity | undefined {
    if (!this.ready || this.disposed || agent.origin === 'demo' || !this.registry) return undefined;
    return this.tryBind(agent, this.registry.presence(), arriving);
  }

  activity(id: AgentId, at: number): void {
    if (!Number.isFinite(at) || at < this.file.recordingSince) return;
    const sid = this.bound.get(id);
    if (sid) {
      this.touchBinding(id, at);
      return this.recordAct(sid, at);
    }
    let days = this.pendingDays.get(id);
    if (!days) this.pendingDays.set(id, (days = new Map()));
    const key = localDayKey(at);
    if ((days.get(key) ?? 0) < at && (days.has(key) || days.size < 64)) days.set(key, at);
  }

  wantsTurn(id: AgentId, endedAt: number): boolean {
    return turnCountable(this.file, id, endedAt);
  }

  turnDone(o: TurnOutcome): void {
    const sid = this.bound.get(o.agentId);
    if (sid) return this.applyTurn(sid, o);
    const q = this.pendingTurns.get(o.agentId) ?? [];
    if (q.length < PENDING_MAX) q.push(o);
    this.pendingTurns.set(o.agentId, q);
  }

  /* ------------------------------------------------------------ lifecycle */

  /**
   * History replay is done: resolve every folder, migrate on the first run (staff.json did not
   * exist), then bind what is eligible. Windows open after this.
   */
  async afterInitialLoad(): Promise<void> {
    if (!this.registry || this.disposed) return;
    const all = this.registry.presence().filter((a) => a.origin !== 'demo' && a.cwd);
    await Promise.all([...new Set(all.map((a) => a.cwd))].map((cwd) => this.resolveKey(cwd).catch(() => undefined)));
    // first run only (no staff.json, or a corrupt one moved aside) — never when it can't be read
    if ((this.store.state === 'new' || this.store.state === 'reset') && this.file.staff.length === 0) this.migrate(all);
    this.ready = true;
    this.reconcile();
  }

  /** Bind what can be bound, follow presence, keep identities current. Cheap; call on updates. */
  reconcile(): void {
    if (!this.ready || this.disposed || !this.registry) return;
    const now = this.clock();
    const all = this.registry.presence();
    const ids = new Set(all.map((a) => a.id));
    for (const id of [...this.bound.keys()]) if (!ids.has(id)) this.bound.delete(id);
    for (const m of [this.pendingDays, this.pendingTurns, this.presentSince] as Map<AgentId, unknown>[]) {
      for (const id of [...m.keys()]) if (!ids.has(id)) m.delete(id);
    }
    for (const id of [...this.reseat]) if (!ids.has(id)) this.reseat.delete(id);
    this.reconcileDemo(all);

    const real = all.filter((a) => a.origin !== 'demo');
    for (const a of real) {
      if (a.status === 'offline') this.presentSince.delete(a.id);
      else if (!this.presentSince.has(a.id)) this.presentSince.set(a.id, now);
    }
    // two agents in the office on one person (a session came back while its person was taken):
    // whoever arrived later gets another seat
    const holder = new Map<string, AgentId>();
    const present = real
      .filter((a) => a.status !== 'offline' && this.bound.has(a.id))
      .sort((x, y) => (this.presentSince.get(x.id) ?? 0) - (this.presentSince.get(y.id) ?? 0) || x.createdAt - y.createdAt);
    for (const a of present) {
      const sid = this.bound.get(a.id)!;
      if (!holder.has(sid)) holder.set(sid, a.id);
      else {
        this.bound.delete(a.id);
        this.reseat.add(a.id); // its persisted person is taken by someone present: another seat
      }
    }

    const unbound = real
      .filter((a) => !this.bound.has(a.id) && a.cwd && (a.status !== 'offline' || a.lastActivityAt >= this.file.recordingSince))
      .sort((x, y) => x.createdAt - y.createdAt || x.id.localeCompare(y.id));
    for (const a of unbound) this.tryBind(a, all);

    const nextPresent = new Map<string, AgentId>();
    for (const a of real) {
      const sid = this.bound.get(a.id);
      if (sid) {
        const s = findStaff(this.file, sid);
        this.registry.setIdentity(a.id, s ? this.identityOf(s) : undefined);
        if (s && a.status !== 'offline') nextPresent.set(sid, a.id);
      } else if (a.identity) {
        this.registry.setIdentity(a.id, undefined);
      }
    }
    if (!sameMap(nextPresent, this.presentMap)) {
      this.presentMap = nextPresent;
      this.changed();
    }
  }

  setLocale(): void {
    this.reconcile();
    this.changed();
  }

  /** Write pending changes now. */
  flush(): Promise<void> {
    return this.store.flush();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer);
    if (this.recoverTimer) clearTimeout(this.recoverTimer);
    this.emitTimer = undefined;
    this.reconcileTimer = undefined;
    this.recoverTimer = undefined;
    this.listeners.clear();
    await this.store.dispose();
  }

  /* ------------------------------------------------------------ directory / IPC */

  /** `staff:get` and the like: also a moment to read a staff.json that could not be read */
  directory(): StaffDirectory {
    if (this.store.readOnly) this.recoverOnDemand();
    return this.buildDirectory();
  }

  private buildDirectory(): StaffDirectory {
    const locale = this.opts.locale();
    const real = toDirectory(this.file, locale, this.presentMap);
    // staff.json could not be read: shown, but nothing is hired and nothing can be edited
    if (this.store.readOnly) real.readOnly = true;
    const demo = this.demoDirectory();
    if (!demo) return real;
    const held = new Set(real.departments.map((d) => d.area).filter((a): a is number => a !== undefined && a < PERMANENT_AREAS));
    const departments = demo.departments.map((d) => (d.area !== undefined && held.has(d.area) ? { ...d, area: TEMP_AREA } : d));
    return { ...real, departments: [...real.departments, ...departments], staff: [...real.staff, ...demo.staff] };
  }

  onChange(cb: (dir: StaffDirectory) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /** `staff:edit` */
  edit(staffId: unknown, patch: unknown): StaffInfo {
    const id = requireId(staffId, 'staffId');
    this.requireWritable();
    if (id.startsWith(DEMO_PREFIX)) return this.editDemoStaff(id, patch);
    const s = editStaff(this.file, id, patch);
    this.store.changed();
    this.reconcile();
    this.changed();
    return toStaffInfo(this.file, s, this.opts.locale(), this.presentMap.get(s.id));
  }

  /** `departments:edit` */
  editDepartment(departmentId: unknown, patch: unknown): StaffDirectory {
    const id = requireId(departmentId, 'departmentId');
    this.requireWritable();
    if (id.startsWith(DEMO_PREFIX)) this.editDemoDepartment(id, patch);
    else {
      editDepartment(this.file, id, patch, this.clock());
      this.store.changed();
    }
    this.changed();
    return this.buildDirectory();
  }

  /** staff.json could not be read: an edit would look saved and be lost at quit */
  private requireWritable(): void {
    if (!this.store.readOnly) return;
    this.recoverOnDemand(); // the next try may work
    throw new Error('staff:unavailable');
  }

  /* ------------------------------------------------------------ a staff.json that could not be read */

  private scheduleRecover(): void {
    if (this.recoverTimer || this.disposed || !this.store.readOnly) return;
    const delays = this.opts.recoverDelaysMs ?? RECOVER_DELAYS_MS;
    const ms = delays[Math.min(this.recoverAttempts, delays.length - 1)] ?? 60_000;
    this.recoverAttempts++;
    this.recoverTimer = setTimeout(() => {
      this.recoverTimer = undefined;
      void this.recover().then((ok) => {
        if (!ok) this.scheduleRecover();
      });
    }, ms);
    this.recoverTimer.unref?.();
  }

  private recoverOnDemand(): void {
    const now = this.clock();
    if (this.recovering || now - this.lastRecoverAt < RECOVER_ON_DEMAND_MS) return;
    this.lastRecoverAt = now;
    void this.recover();
  }

  /**
   * Read staff.json again. On success: its data replaces the empty in-memory directory, the
   * first-run migration runs if it turned out missing or corrupt (as at start), the sessions
   * present are bound (their queued activity is credited) and the directory is pushed.
   */
  private recover(): Promise<boolean> {
    if (this.recovering) return this.recovering;
    if (this.disposed || !this.store.readOnly) return Promise.resolve(false);
    const p = this.store
      .recover()
      .then(async (ok) => {
        if (!ok || this.disposed) return false;
        if (this.recoverTimer) clearTimeout(this.recoverTimer);
        this.recoverTimer = undefined;
        this.file = this.store.data;
        this.tidyFile();
        if (this.ready && this.registry) {
          const all = this.registry.presence().filter((a) => a.origin !== 'demo' && a.cwd);
          await Promise.all([...new Set(all.map((a) => a.cwd))].map((cwd) => this.resolveKey(cwd).catch(() => undefined)));
          if (this.disposed) return false;
          if ((this.store.state === 'new' || this.store.state === 'reset') && this.file.staff.length === 0) this.migrate(all);
          this.reconcile();
        }
        this.changed();
        return true;
      })
      .catch((err: unknown) => {
        (this.opts.log ?? console.warn)(`reading staff.json again failed: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      })
      .finally(() => {
        this.recovering = undefined;
      });
    this.recovering = p;
    return p;
  }

  /** `agents:rename`: the agent's person gets the name (null / '' = back to the generated one). */
  renameAgent(agentId: AgentId, name: string | null): void {
    this.requireWritable();
    const sid = this.bound.get(agentId) ?? this.demo?.result.byAgent[agentId]?.staffId;
    if (!sid) throw new Error('NOT_FOUND: this agent has no staff identity yet');
    this.edit(sid, { name: name && name.trim() ? name : null });
  }

  /** `staff:preview(cwd)`: who would take a dispatched task there. No side effects on disk. */
  async preview(cwd: unknown): Promise<StaffPreview> {
    if (typeof cwd !== 'string' || !cwd.trim() || cwd.length > MAX_PATH) throw new Error('INVALID_ARGS: invalid cwd');
    const key = await this.resolveKey(cwd);
    const d = departmentByKey(this.file, key.projectKey);
    const locale = this.opts.locale();
    if (!d) return { departmentName: key.projectKey === TEMP_PROJECT_KEY ? TEMP_DEPARTMENT_NAME[locale] : key.folderName };
    const occupied = new Set(this.presentMap.keys());
    const s = nextFreeStaff(this.file, d.id, occupied);
    const name = departmentName(d, locale);
    return s ? { departmentName: name, staffName: staffName(s, locale) } : { departmentName: name };
  }

  /** the verified files of a person's recent deliveries (delivery:open) */
  history(staffId: string): { items: DeliveryItem[]; demo: boolean } | undefined {
    if (staffId.startsWith(DEMO_PREFIX)) {
      const s = this.demo?.result.directory.staff.find((x) => x.id === staffId);
      return s ? { items: s.recent.flatMap((r) => r.items ?? []), demo: true } : undefined;
    }
    const s = findStaff(this.file, staffId);
    return s ? { items: s.recent.flatMap((r) => r.items ?? []), demo: false } : undefined;
  }

  /** the person an agent is bound to (tests, rename) */
  staffOf(agentId: AgentId): string | undefined {
    return this.bound.get(agentId) ?? this.demo?.result.byAgent[agentId]?.staffId;
  }

  /* ------------------------------------------------------------ binding */

  private tryBind(a: AgentPresence, all: readonly AgentPresence[], arriving = false): AgentIdentity | undefined {
    const now = this.clock();
    if (!a.cwd || this.store.readOnly) return undefined; // nobody is hired into a record we cannot keep
    if (a.kind === 'subagent' && !a.role && a.status !== 'offline' && now - a.createdAt < INTERN_TYPE_WAIT_MS) {
      this.scheduleReconcile(INTERN_TYPE_WAIT_MS);
      return undefined;
    }
    // a session that already has a person keeps it (OFFICE §1.2): never recomputed, whatever
    // happened while the app was closed — unless someone present holds that person right now and
    // this session is the later one: arriving now, or found sharing by reconcile (`reseat`)
    const prev = this.file.bindings[a.id];
    const known = prev ? findStaff(this.file, prev.staffId) : undefined;
    const contested = !!known && (arriving || this.reseat.has(a.id)) && a.status !== 'offline' && this.occupiedFor(a, all).has(known.id);
    if (known && !contested) {
      prev!.at = Math.max(prev!.at, now);
      this.reseat.delete(a.id);
      this.bound.set(a.id, known.id);
      this.flushPending(a.id, known.id);
      const d = findDepartment(this.file, known.departmentId);
      if (d) assignArea(this.file, d, now);
      this.store.changed();
      this.changed();
      return this.identityOf(known);
    }
    const key = this.keyNow(a.cwd);
    let dept: StoredDepartment;
    if (key) {
      dept = ensureDepartment(this.file, key, now).dept;
      if (this.file.cwdKeys[a.cwd] !== key.projectKey) this.file.cwdKeys[a.cwd] = key.projectKey;
    } else {
      // its folder is still being resolved. A contested person is never kept (or announced)
      // meanwhile: inside its department's own folder the session takes another seat there now;
      // elsewhere it goes without a person until reconcile binds it, as a later arrival
      const home = contested ? findDepartment(this.file, known!.departmentId) : undefined;
      if (!home || home.temporary || !this.isWithin(a.cwd, home.cwd)) {
        if (contested) {
          this.bound.delete(a.id);
          this.reseat.add(a.id);
        }
        return undefined;
      }
      dept = home;
    }
    const { staff } = bindStaff(
      this.file,
      {
        agentId: a.id,
        departmentId: dept.id,
        kind: a.kind === 'subagent' ? 'intern' : 'staff',
        ...(a.kind === 'subagent' && a.role ? { internType: a.role } : {}),
        seed: a.avatarSeed
      },
      this.occupiedFor(a, all),
      now
    );
    assignArea(this.file, dept, now);
    refreshAutoTheme(this.file, dept);
    this.reseat.delete(a.id);
    this.bound.set(a.id, staff.id);
    this.flushPending(a.id, staff.id);
    this.store.changed();
    this.changed();
    return this.identityOf(staff);
  }

  /** `cwd` is `root` or inside it (the platform's path rules) */
  private isWithin(cwd: string, root: string): boolean {
    const { platform } = this.opts.env;
    const c = normalizeDir(cwd, platform);
    const r = normalizeDir(root, platform);
    const sep = platform === 'win32' ? '\\' : '/';
    return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep);
  }

  /** people bound to other agents that are in the office now (only they can block a seat) */
  private occupiedFor(a: AgentPresence, all: readonly AgentPresence[]): Set<string> {
    const out = new Set<string>();
    for (const y of all) {
      if (y.id === a.id || y.status === 'offline') continue;
      const sid = this.bound.get(y.id);
      if (sid) out.add(sid);
    }
    return out;
  }

  /** the binding is in use (pruning keeps bindings — and their counted marks — that are used) */
  private touchBinding(agentId: AgentId, at: number): void {
    const b = this.file.bindings[agentId];
    if (b && at > b.at + DAY_MS) {
      b.at = at;
      this.store.changed();
    }
  }

  private identityOf(s: StoredStaff): AgentIdentity {
    return { staffId: s.id, departmentId: s.departmentId, name: staffName(s, this.opts.locale()), seed: s.seed };
  }

  private flushPending(agentId: AgentId, staffId: string): void {
    const days = this.pendingDays.get(agentId);
    this.pendingDays.delete(agentId);
    for (const at of days?.values() ?? []) this.recordAct(staffId, at);
    const turns = this.pendingTurns.get(agentId);
    this.pendingTurns.delete(agentId);
    for (const t of turns ?? []) this.applyTurn(staffId, t);
  }

  private recordAct(staffId: string, at: number): void {
    const r = recordActivity(this.file, staffId, at);
    if (!r.day && !r.time) return;
    const last = this.activitySavedAt.get(staffId) ?? Number.NEGATIVE_INFINITY;
    if (r.day || at - last >= ACTIVITY_SAVE_MS) {
      this.activitySavedAt.set(staffId, at);
      this.store.changed();
      this.changed();
    }
  }

  private applyTurn(staffId: string, o: TurnOutcome): void {
    this.touchBinding(o.agentId, o.endedAt);
    const rec = { endedAt: o.endedAt, kind: o.deliveryKind, ...(o.summary ? { summary: o.summary } : {}), ...(o.items ? { items: o.items } : {}) };
    const done = o.revision ? reviseTurn(this.file, staffId, o.agentId, rec) : recordTurn(this.file, staffId, o.agentId, rec);
    if (!done) return;
    const s = findStaff(this.file, staffId);
    const d = s ? findDepartment(this.file, s.departmentId) : undefined;
    if (d) refreshAutoTheme(this.file, d);
    this.store.changed();
    this.changed();
  }

  /* ------------------------------------------------------------ migration */

  private migrate(all: readonly AgentPresence[]): void {
    const now = this.clock();
    this.file.recordingSince = now; // "记录始于": the migration moment, nothing earlier is counted
    const nick = this.opts.nicknames();
    const list: MigrationAgent[] = [];
    for (const a of all) {
      if (a.kind !== 'main' || a.status === 'offline') continue;
      const key = this.keys.get(a.cwd);
      if (!key) continue;
      const { dept } = ensureDepartment(this.file, key, now);
      this.file.cwdKeys[a.cwd] = key.projectKey;
      const nickname = typeof nick[a.id] === 'string' && nick[a.id]!.trim() ? nick[a.id]!.trim() : undefined;
      list.push({ agentId: a.id, departmentId: dept.id, createdAt: a.createdAt, displayName: a.displayName, avatarSeed: a.avatarSeed, ...(nickname ? { nickname } : {}) });
    }
    const map = migrate(this.file, list, this.opts.locale(), now);
    // departments get their areas in the order their first person arrived
    const seen = new Set<string>();
    for (const m of [...list].sort((x, y) => x.createdAt - y.createdAt)) {
      if (seen.has(m.departmentId)) continue;
      seen.add(m.departmentId);
      const d = findDepartment(this.file, m.departmentId);
      if (d) {
        assignArea(this.file, d, now);
        refreshAutoTheme(this.file, d);
      }
    }
    for (const [agentId, staffId] of map) {
      this.bound.set(agentId, staffId);
      this.pendingDays.delete(agentId); // before recordingSince: nothing to count
      this.pendingTurns.delete(agentId);
    }
    this.store.changed();
    (this.opts.log ?? ((m: string) => console.log(`[staff] ${m}`)))(`first run: ${map.size} people hired for the sessions in the office`);
  }

  /* ------------------------------------------------------------ department keys */

  /**
   * the key of a folder if known right now; otherwise resolve it and reconcile later. A folder
   * whose `.git` probe could not answer is not looked at again before its retry time: meanwhile
   * only a key found earlier (staff.json `cwdKeys`) is used — a guess is never bound.
   */
  private keyNow(cwd: string): DepartmentKey | undefined {
    const k = this.keys.get(cwd);
    if (k) return k;
    const retryAt = this.uncertainUntil.get(cwd);
    const wait = retryAt === undefined ? 0 : retryAt - this.clock();
    if (wait > 0) this.scheduleReconcile(wait);
    else {
      void this.resolveKey(cwd)
        .then(() => this.scheduleReconcile(0))
        .catch(() => undefined);
    }
    const pk = this.file.cwdKeys[cwd];
    const d = pk ? departmentByKey(this.file, pk) : undefined;
    return d ? { projectKey: d.projectKey, root: d.cwd, folderName: d.folderName, temporary: d.temporary } : undefined;
  }

  /**
   * Resolve a folder's key. A certain key is kept for the process (and persisted when a session is
   * bound with it); an uncertain one (a probe could not answer) is returned to the caller but
   * neither kept nor persisted, and the folder is retried after `uncertainRetryMs`.
   */
  private resolveKey(cwd: string): Promise<DepartmentKey> {
    const k = this.keys.get(cwd);
    if (k) return Promise.resolve(k);
    let p = this.inflight.get(cwd);
    if (!p) {
      p = findDepartmentKey(cwd, this.opts.env, this.hasGit).then(
        (key) => {
          this.inflight.delete(cwd);
          if (key.uncertain) {
            this.uncertainUntil.set(cwd, this.clock() + (this.opts.uncertainRetryMs ?? UNCERTAIN_KEY_RETRY_MS));
          } else {
            this.uncertainUntil.delete(cwd);
            this.keys.set(cwd, key);
          }
          return key;
        },
        (err: unknown) => {
          this.inflight.delete(cwd);
          throw err;
        }
      );
      this.inflight.set(cwd, p);
    }
    return p;
  }

  private scheduleReconcile(ms: number): void {
    if (this.disposed) return;
    // one timer: an earlier request replaces a later one (a far retry never delays a near one)
    const at = Date.now() + ms;
    if (this.reconcileTimer) {
      if (this.reconcileTimerAt <= at) return;
      clearTimeout(this.reconcileTimer);
    }
    this.reconcileTimerAt = at;
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = undefined;
      this.reconcile();
    }, ms + 10);
    this.reconcileTimer.unref?.();
  }

  /* ------------------------------------------------------------ push (<= 2 Hz) */

  private changed(): void {
    if (this.disposed || this.emitTimer) return;
    const interval = this.opts.emitIntervalMs ?? 500;
    const delay = Math.max(0, interval - (this.clock() - this.lastEmitAt));
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      this.lastEmitAt = this.clock();
      if (this.listeners.size === 0) return;
      const dir = this.buildDirectory();
      for (const cb of [...this.listeners]) {
        try {
          cb(dir);
        } catch (err) {
          console.warn('[staff] listener failed', err);
        }
      }
    }, delay);
    this.emitTimer.unref?.();
  }

  /* ------------------------------------------------------------ demo (memory only) */

  private reconcileDemo(all: readonly AgentPresence[]): void {
    if (!this.registry) return;
    const locale = this.opts.locale();
    const hasDemo = all.some((a) => a.origin === 'demo' && a.status !== 'offline');
    if (!hasDemo) {
      if (this.demo) {
        this.demo = undefined;
        this.demoEpoch = undefined;
        this.demoStaffEdits.clear();
        this.demoDeptEdits.clear();
        this.changed();
      }
      return;
    }
    // built from the demo agents as they are without a demo identity (their own names and seeds,
    // in the current locale) — never from snapshots that already carry the previous build's names
    const base = new Map(all.map((p) => [p.id, p] as const));
    const agents = this.registry
      .list()
      .filter((a) => a.origin === 'demo' && a.status !== 'offline')
      .map((a) => {
        const p = base.get(a.id);
        return p ? { ...a, displayName: p.baseName, avatarSeed: p.avatarSeed } : a;
      });
    const sig = JSON.stringify([
      locale,
      agents.map((a) => [a.id, a.kind, a.role ?? '', a.project.cwd, a.createdAt, a.delivery?.at ?? 0, a.avatarSeed, a.displayName])
    ]);
    if (this.demo?.sig !== sig) {
      this.demoEpoch ??= this.clock();
      // names the demo agents had before any identity (renames are re-applied below)
      const result = buildDemoDirectory(agents, this.demoEpoch, locale);
      this.demo = { result, sig };
      this.changed();
    }
    const dir = this.demoDirectory()!;
    for (const a of agents) {
      const b = this.demo.result.byAgent[a.id];
      const s = b ? dir.staff.find((x) => x.id === b.staffId) : undefined;
      this.registry.setIdentity(a.id, s && b ? { staffId: s.id, departmentId: b.departmentId, name: s.name, seed: s.seed } : undefined);
    }
  }

  /** the demo directory with the in-memory edits applied */
  private demoDirectory(): StaffDirectory | undefined {
    if (!this.demo) return undefined;
    const base = this.demo.result.directory;
    const departments = base.departments.map((d) => ({ ...d, ...(this.demoDeptEdits.get(d.id) ?? {}) }));
    const staff = base.staff.map((s) => {
      const e = this.demoStaffEdits.get(s.id);
      if (!e) return s;
      const out: StaffInfo = { ...s };
      if (e.name !== undefined) {
        out.name = e.name;
        out.customName = true;
      }
      if (e.title !== undefined) {
        out.title = e.title;
        out.titleSource = 'user';
      }
      if (e.appearance !== undefined) out.appearance = e.appearance;
      if (e.resetAppearance) delete out.appearance;
      return out;
    });
    return { departments, staff, recordingSince: base.recordingSince };
  }

  /** validate a demo edit with the real rules on a scratch file, keep the result in memory */
  private editDemoStaff(id: string, patch: unknown): StaffInfo {
    const dir = this.demoDirectory();
    const cur = dir?.staff.find((s) => s.id === id);
    if (!dir || !cur) throw new Error('NOT_FOUND: no such staff member');
    const scratch = emptyStaffFile(1);
    scratch.departments.push({ id: cur.departmentId, folderName: 'demo', projectKey: 'demo', cwd: 'demo', theme: 'general', themeSource: 'auto', pinned: false, temporary: true, createdAt: 1, lastActiveAt: 1 });
    const stored: StoredStaff = {
      id,
      departmentId: cur.departmentId,
      kind: cur.kind,
      slot: cur.slot,
      names: { 'zh-CN': cur.name, en: cur.name },
      seed: cur.seed,
      hiredAt: cur.hiredAt,
      days: [],
      tasksDone: 0,
      kindCounts: {},
      recent: []
    };
    scratch.staff.push(stored);
    // everyone else in the demo directory, by the name shown: a rename is checked against them
    for (const o of dir.staff) {
      if (o.id === id) continue;
      scratch.staff.push({ ...stored, id: o.id, departmentId: o.departmentId, kind: o.kind, slot: o.slot, names: { 'zh-CN': o.name, en: o.name }, seed: o.seed });
    }
    editStaff(scratch, id, patch);
    const p = patch as { name?: unknown; title?: unknown; appearance?: unknown };
    const e = { ...(this.demoStaffEdits.get(id) ?? {}) };
    if (p.name !== undefined) {
      if (stored.customName !== undefined) e.name = stored.customName;
      else delete e.name;
    }
    if (p.title !== undefined) {
      if (stored.title !== undefined) e.title = stored.title;
      else delete e.title;
    }
    if (p.appearance !== undefined) {
      if (stored.appearance) {
        e.appearance = stored.appearance;
        delete e.resetAppearance;
      } else {
        delete e.appearance;
        e.resetAppearance = true;
      }
    }
    this.demoStaffEdits.set(id, e);
    if (this.registry) this.reconcileDemo(this.registry.presence());
    this.changed();
    return this.demoDirectory()!.staff.find((s) => s.id === id)!;
  }

  private editDemoDepartment(id: string, patch: unknown): void {
    const dir = this.demoDirectory();
    if (!dir || !dir.departments.some((d) => d.id === id)) throw new Error('NOT_FOUND: no such department');
    // played on a scratch copy of the office as shown: the demo departments where they are drawn
    // (moved aside from the areas real departments hold) next to the real ones, so a swap with
    // another demo department or a free area is real, and area:null picks what the office would
    const shown = new Map(this.buildDirectory().departments.map((d) => [d.id, d] as const));
    const scratch = emptyStaffFile(1);
    for (const d of this.file.departments) scratch.departments.push({ ...d });
    for (const base of dir.departments) {
      const d = shown.get(base.id) ?? base;
      const sd: StoredDepartment = {
        id: d.id,
        folderName: d.folderName,
        projectKey: d.projectKey,
        cwd: d.cwd,
        theme: d.theme,
        themeSource: d.themeSource,
        pinned: d.pinned,
        temporary: d.temporary,
        createdAt: d.createdAt,
        lastActiveAt: d.lastActiveAt
      };
      if (d.name !== d.folderName) sd.customName = d.name;
      if (d.area !== undefined) sd.area = d.area;
      scratch.departments.push(sd);
    }
    editDepartment(scratch, id, patch, this.clock());
    // real departments own the areas they hold: a demo move that would take one (a swap with a
    // real holder, or area:null landing on an idle real department's area) could only be
    // reported, never shown — refuse it rather than claim a move that did not happen
    for (const real of this.file.departments) {
      if (scratch.departments.find((x) => x.id === real.id)?.area !== real.area) throw new Error('staff:demo-area');
    }
    for (const base of dir.departments) {
      const sd = scratch.departments.find((x) => x.id === base.id)!;
      const before = shown.get(base.id) ?? base;
      const after: Partial<DepartmentInfo> = { name: departmentName(sd), theme: sd.theme, themeSource: sd.themeSource, pinned: sd.pinned, area: sd.area };
      if (after.name !== before.name || after.theme !== before.theme || after.area !== before.area || after.pinned !== before.pinned || after.themeSource !== before.themeSource) {
        this.demoDeptEdits.set(sd.id, { ...(this.demoDeptEdits.get(sd.id) ?? {}), ...after });
      }
    }
  }

}

function requireId(v: unknown, what: string): string {
  if (typeof v !== 'string' || !v || v.length > MAX_ID) throw new Error(`INVALID_ARGS: invalid ${what}`);
  return v;
}

function sameMap<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
