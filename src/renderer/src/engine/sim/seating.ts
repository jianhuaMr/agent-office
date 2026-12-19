/**
 * Desk / spot assignment (pure). Stable for the lifetime of the engine: an agent keeps its
 * home spot until it leaves; others coming or going never move it.
 *
 * (WP11) With a staff directory (`setStaff`), people sit at their own desks (docs/OFFICE.md §3.4):
 * - a staff member's desk = desk `slot` of the area of their department (slot < 4, area 0..3);
 *   the desk is theirs while they are present, also while they rest in the lounge;
 * - otherwise (temporary group, no area yet, slot >= 4): the first free desk of the temporary
 *   project group → the hot desk next to it (laptop seats) → a standing spot;
 * - interns: the stool beside their supervisor's desk (unchanged);
 * - agents without a staff binding: the project grouping below, never on a desk that belongs
 *   to someone (present or not). The meeting room is never an overflow seat.
 * Without a directory everything works as before (project grouping over all desks).
 *
 * - main agents: pods are grouped by `project.key` (join a pod of the same project with a
 *   free desk → else claim an empty pod → else any free desk) → overflow laptop seats →
 *   standing spots → a synthetic standing desk (front wall first, then any free floor tile; office only).
 * - subagents: the stool beside the parent's desk → a free desk in the parent's pod →
 *   anywhere free (same rules as main agents).
 * - temporary reservations (lounge idle spots, sofa) are exclusive too: no two agents
 *   ever share a spot.
 */
import { deskIndexOf, PERMANENT_AREAS, TEMP_AREA, type DepartmentInfo, type StaffDirectory, type StaffInfo } from '../../../../shared/staff';
import type { AgentId, AgentKind } from '../../../../shared/types';
import { isWalkable, type Grid } from '../world/pathfinding';
import { TILE, type SpotDef, type SpotKind, type WorldDef } from '../world/types';

export interface SeatRequest {
  id: AgentId;
  projectKey: string;
  projectName?: string;
  kind: AgentKind;
  parentId?: AgentId;
  /** (WP11) the person this agent is (`AgentSnapshot.staffId`); also learnt via `bindAgents` / `presentAgentId` */
  staffId?: string;
}

interface Member {
  projectKey: string;
  projectName: string;
  kind: AgentKind;
  order: number;
  /** a subagent's lead: the intern's stool follows the lead's desk */
  parentId?: AgentId;
}

export class Seating {
  private readonly spotsByKind = new Map<SpotKind, SpotDef[]>();
  private readonly spotById = new Map<string, SpotDef>();
  private readonly home = new Map<AgentId, SpotDef>();
  private readonly temp = new Map<AgentId, SpotDef>();
  private readonly occupant = new Map<string, AgentId>();
  private readonly members = new Map<AgentId, Member>();
  private readonly lastHome = new Map<AgentId, string>();
  private readonly usedTiles = new Set<number>();
  private order = 0;
  private synthetic = 0;
  // (WP11) staff directory
  private dir: StaffDirectory | null = null;
  private readonly staffById = new Map<string, StaffInfo>();
  private readonly deptById = new Map<string, DepartmentInfo>();
  /** agent → staff id: snapshots (`bindAgents`) first, then the directory's `presentAgentId` */
  private readonly agentStaff = new Map<AgentId, string>();
  private readonly hinted = new Map<AgentId, string>();
  /** desk spot id → the staff member it belongs to (present or not) */
  private readonly deskOwner = new Map<string, StaffInfo>();
  private readonly ownDesk = new Map<string, SpotDef>();
  private readonly tempDesks = new Set<string>();
  /** (v0.3.0) people without a session: their actor id → staff id (sim/presence.ts) */
  private readonly residents = new Map<AgentId, string>();
  /** (v0.3.0) the user's desk as `reserve` set it (the plan's `world.mySeat` is always theirs too: `isMine`) */
  private reserved: string | null = null;

  constructor(
    readonly world: WorldDef,
    private readonly grid: Grid | null = null,
    /** create synthetic standing spots when everything is full (office) */
    private readonly allowSynthetic = true
  ) {
    for (const s of world.spots) {
      this.spotById.set(s.id, s);
      const list = this.spotsByKind.get(s.kind) ?? [];
      list.push(s);
      this.spotsByKind.set(s.kind, list);
      this.usedTiles.add(s.ty * world.cols + s.tx);
    }
    const temp = world.areas[TEMP_AREA];
    if (temp) for (const d of temp.desks) this.tempDesks.add(d);
  }

  // ------------------------------------------------------------------ (WP11) staff

  /**
   * The staff directory changed: desks follow their owners. Returns the present agents whose home
   * spot changed (their owner moved area, they just got bound, or someone unbound had to make
   * room); the caller re-targets them.
   */
  setStaff(dir: StaffDirectory | null): AgentId[] {
    this.dir = dir;
    this.staffById.clear();
    this.deptById.clear();
    this.deskOwner.clear();
    this.ownDesk.clear();
    if (dir) {
      for (const d of dir.departments) this.deptById.set(d.id, d);
      for (const s of dir.staff) this.staffById.set(s.id, s);
      for (const s of dir.staff) {
        const desk = this.permanentDeskOf(s);
        if (!desk || this.deskOwner.has(desk.id)) continue;
        this.deskOwner.set(desk.id, s);
        this.ownDesk.set(s.id, desk);
      }
    }
    return this.rebind();
  }

  /** agent → staff bindings from the snapshots (`AgentSnapshot.staffId`); returns re-homed agents */
  bindAgents(map: ReadonlyMap<AgentId, string>): AgentId[] {
    let same = map.size === this.hinted.size;
    if (same) for (const [k, v] of map) if (this.hinted.get(k) !== v) same = false;
    if (same) return [];
    this.hinted.clear();
    for (const [k, v] of map) this.hinted.set(k, v);
    return this.rebind();
  }

  /**
   * (v0.3.0) A person without a session (`staffId`), or no longer (null): they sit at their own
   * desk like the agent that is bound to them would.
   */
  setResident(id: AgentId, staffId: string | null): void {
    if (staffId) {
      this.residents.set(id, staffId);
      if (this.staffById.has(staffId)) this.agentStaff.set(id, staffId);
    } else if (this.residents.delete(id)) this.agentStaff.delete(id);
  }

  /** (v0.3.0) the own desk of a person (their department's area, their slot), if any */
  ownDeskOf(staffId: string): SpotDef | undefined {
    return this.ownDesk.get(staffId);
  }

  /**
   * (v0.3.0) Reserve the user's desk (null: none): it belongs to nobody of the staff and is never
   * given to anyone; whoever sits there now is moved (`takeMoves`).
   */
  reserve(spotId: string | null): void {
    if (spotId === this.reserved) return;
    this.reserved = spotId;
    if (spotId) {
      const who = this.occupant.get(spotId);
      if (who && this.home.get(who)?.id === spotId) {
        this.release(who, true);
        this.pendingMoves.push(who);
      } else if (who) this.releaseTemp(who);
    }
    this.pendingMoves.push(...this.rebind());
  }

  /** the staff member an agent is bound to */
  staffOf(id: AgentId): StaffInfo | undefined {
    const sid = this.agentStaff.get(id);
    return sid ? this.staffById.get(sid) : undefined;
  }

  /** the person a desk belongs to (present or not) */
  ownerOfDesk(spotId: string): StaffInfo | undefined {
    return this.deskOwner.get(spotId);
  }

  /** every owned desk: spot id → owner */
  ownedDesks(): ReadonlyMap<string, StaffInfo> {
    return this.deskOwner;
  }

  get directory(): StaffDirectory | null {
    return this.dir;
  }

  department(id: string | undefined): DepartmentInfo | undefined {
    return id ? this.deptById.get(id) : undefined;
  }

  private permanentDeskOf(s: StaffInfo): SpotDef | null {
    if (s.kind !== 'staff') return null;
    const d = this.deptById.get(s.departmentId);
    if (!d || d.area === undefined || d.area < 0 || d.area >= PERMANENT_AREAS) return null;
    const idx = deskIndexOf(s.slot);
    const id = idx === undefined ? undefined : this.world.areas[d.area]?.desks[idx];
    // (v0.3.0) the user's desk is nobody's
    if (id && this.isMine(id)) return null;
    return id ? (this.spotById.get(id) ?? null) : null;
  }

  private rebind(): AgentId[] {
    this.agentStaff.clear();
    // (v0.3.0) the desk owners again (the user's desk may have been reserved meanwhile)
    if (this.dir) {
      this.deskOwner.clear();
      this.ownDesk.clear();
      for (const s of this.dir.staff) {
        const desk = this.permanentDeskOf(s);
        if (!desk || this.deskOwner.has(desk.id)) continue;
        this.deskOwner.set(desk.id, s);
        this.ownDesk.set(s.id, desk);
      }
    }
    if (this.dir) {
      for (const [k, v] of this.residents) if (this.staffById.has(v)) this.agentStaff.set(k, v);
      for (const s of this.dir.staff) if (s.presentAgentId) this.agentStaff.set(s.presentAgentId, s.id);
      for (const [k, v] of this.hinted) if (this.staffById.has(v)) this.agentStaff.set(k, v);
    }
    const moved: AgentId[] = [];
    // 1) people whose own desk is elsewhere move there (whoever unbound sits there makes room)
    for (const [id, home] of [...this.home]) {
      const s = this.staffOf(id);
      if (!s) continue;
      const own = this.ownDesk.get(s.id);
      if (!own || own.id === home.id) continue;
      const other = this.occupant.get(own.id);
      if (other && other !== id) {
        const os = this.staffOf(other);
        if (os && this.ownDesk.get(os.id)?.id === own.id) continue; // a data clash: first come keeps it
        this.release(other, true);
        moved.push(other);
      }
      if (this.occupant.get(home.id) === id) this.occupant.delete(home.id);
      this.home.set(id, own);
      this.occupant.set(own.id, id);
      this.lastHome.set(id, own.id);
      moved.push(id);
    }
    // 2) unbound agents never keep a desk that belongs to someone; staff without an own desk leave
    //    the permanent areas for the temporary group
    for (const [id, home] of [...this.home]) {
      if (home.kind !== 'desk') continue;
      const s = this.staffOf(id);
      const owner = this.deskOwner.get(home.id);
      const mine = s && owner && owner.id === s.id;
      const misplaced = owner ? !mine : !!s && s.kind === 'staff' && !this.ownDesk.has(s.id) && !this.tempDesks.has(home.id) && !!this.dir;
      if (!misplaced) continue;
      this.release(id, true);
      moved.push(id);
    }
    // 3) whoever was displaced gets a new home now
    for (const id of moved) {
      if (!this.home.has(id) && this.members.has(id)) {
        const m = this.members.get(id)!;
        const spot = this.pick({ id, projectKey: m.projectKey, projectName: m.projectName, kind: m.kind, parentId: m.parentId });
        if (spot) {
          this.home.set(id, spot);
          this.occupant.set(spot.id, id);
          this.lastHome.set(id, spot.id);
        }
      }
    }
    // 4) interns follow a lead who moved to the stool beside the lead's new desk
    moved.push(...this.followLeads(moved));
    return [...new Set(moved)];
  }

  /**
   * Interns (subagents) whose lead is in `leads` move to the stool beside the lead's new desk (or
   * the nearest place `pick` finds). Returns the interns whose home changed.
   */
  private followLeads(leads: readonly AgentId[]): AgentId[] {
    if (leads.length === 0) return [];
    const set = new Set(leads);
    const going: [AgentId, Member, SpotDef | undefined][] = [];
    for (const [id, m] of this.members) {
      if (m.kind !== 'subagent' || !m.parentId || !set.has(m.parentId)) continue;
      const ph = this.home.get(m.parentId);
      if (!ph) continue;
      const before = this.home.get(id);
      const stool = ph.kind === 'desk' ? this.spots('stool').find((s) => s.pod === ph.pod && s.desk === ph.desk) : undefined;
      if (before && stool && before.id === stool.id) continue;
      going.push([id, m, before]);
    }
    // everyone leaves first (two interns may swap stools), then each takes the place by their lead
    for (const [id] of going) {
      this.release(id, true);
      this.lastHome.delete(id);
    }
    const out: AgentId[] = [];
    for (const [id, m, before] of going) {
      const spot = this.pick({ id, projectKey: m.projectKey, projectName: m.projectName, kind: m.kind, parentId: m.parentId });
      if (spot) {
        this.home.set(id, spot);
        this.occupant.set(spot.id, id);
        this.lastHome.set(id, spot.id);
      }
      if (spot?.id !== before?.id) out.push(id);
    }
    return out;
  }


  spots(kind: SpotKind): readonly SpotDef[] {
    return this.spotsByKind.get(kind) ?? [];
  }

  homeOf(id: AgentId): SpotDef | undefined {
    return this.home.get(id);
  }

  tempOf(id: AgentId): SpotDef | undefined {
    return this.temp.get(id);
  }

  occupantOf(spotId: string): AgentId | undefined {
    return this.occupant.get(spotId);
  }

  isFree(spotId: string): boolean {
    return !this.occupant.has(spotId);
  }

  /** all spot ids currently held (home + temp) */
  heldSpots(): string[] {
    return [...this.occupant.keys()];
  }

  /** Assign (or return the existing) home spot. Returns null when nothing is free. */
  assign(req: SeatRequest): SpotDef | null {
    const existing = this.home.get(req.id);
    if (existing) return existing;
    if (req.staffId && this.staffById.has(req.staffId) && !this.agentStaff.has(req.id)) this.agentStaff.set(req.id, req.staffId);
    this.members.set(req.id, { projectKey: req.projectKey, projectName: req.projectName ?? '', kind: req.kind, order: this.order++, parentId: req.parentId });
    const spot = this.pick(req);
    if (!spot) {
      this.members.delete(req.id);
      return null;
    }
    this.home.set(req.id, spot);
    this.occupant.set(spot.id, req.id);
    this.lastHome.set(req.id, spot.id);
    return spot;
  }

  /**
   * (WP8) widget priority seating: make `spot` the agent's home (its previous home is released).
   * The caller has already made sure nobody else holds the spot as a home.
   */
  assignTo(id: AgentId, spot: SpotDef): void {
    const h = this.home.get(id);
    if (h && this.occupant.get(h.id) === id) this.occupant.delete(h.id);
    if (!this.members.has(id)) this.members.set(id, { projectKey: '', projectName: '', kind: 'main', order: this.order++ });
    this.home.set(id, spot);
    this.occupant.set(spot.id, id);
    this.lastHome.set(id, spot.id);
  }

  /** (WP8) the spot the agent last had as its home (kept after release) */
  lastHomeOf(id: AgentId): string | undefined {
    return this.lastHome.get(id);
  }

  /** Release everything the agent holds (home + temp). `keepMember`: only the home (re-seat next). */
  release(id: AgentId, keepMember = false): void {
    const h = this.home.get(id);
    if (h) {
      if (this.occupant.get(h.id) === id) this.occupant.delete(h.id);
      this.home.delete(id);
    }
    if (keepMember) return;
    this.releaseTemp(id);
    this.members.delete(id);
  }

  /** Reserve a temporary spot of the given kinds; `choose` picks among the free ones. */
  reserveTemp(id: AgentId, kinds: readonly SpotKind[], choose: (free: SpotDef[]) => SpotDef | undefined): SpotDef | null {
    const cur = this.temp.get(id);
    if (cur && kinds.includes(cur.kind)) return cur;
    this.releaseTemp(id);
    const free: SpotDef[] = [];
    for (const k of kinds) for (const s of this.spots(k)) if (!this.occupant.has(s.id)) free.push(s);
    if (free.length === 0) return null;
    const s = choose(free) ?? free[0]!;
    this.temp.set(id, s);
    this.occupant.set(s.id, id);
    return s;
  }

  releaseTemp(id: AgentId): void {
    const t = this.temp.get(id);
    if (!t) return;
    if (this.occupant.get(t.id) === id) this.occupant.delete(t.id);
    this.temp.delete(id);
  }

  /** Project shown on a pod's name plate: the project with most main agents in it. */
  podProject(pod: number): { key: string; name: string } | null {
    const count = new Map<string, { n: number; order: number; name: string }>();
    for (const s of this.world.spots) {
      if (s.pod !== pod || (s.kind !== 'desk' && s.kind !== 'stool')) continue;
      const who = this.occupant.get(s.id);
      if (!who) continue;
      const m = this.members.get(who);
      if (!m) continue;
      const w = m.kind === 'main' ? 1 : 0.25;
      const c = count.get(m.projectKey);
      if (c) {
        c.n += w;
        c.order = Math.min(c.order, m.order);
      } else count.set(m.projectKey, { n: w, order: m.order, name: m.projectName });
    }
    let best: { key: string; name: string } | null = null;
    let bestN = -1;
    let bestOrder = Infinity;
    for (const [key, c] of count) {
      if (c.n > bestN || (c.n === bestN && c.order < bestOrder)) {
        best = { key, name: c.name };
        bestN = c.n;
        bestOrder = c.order;
      }
    }
    return best;
  }

  // ------------------------------------------------------------------------------------

  private pick(req: SeatRequest): SpotDef | null {
    const staff = this.staffOf(req.id);
    if (staff && staff.kind === 'staff' && req.kind !== 'subagent') {
      const own = this.ownDesk.get(staff.id);
      if (own) {
        const who = this.occupant.get(own.id);
        if (!who) return own;
        // somebody unbound sits there: they make room
        if (!this.staffOf(who) || this.ownDesk.get(this.staffOf(who)!.id)?.id !== own.id) {
          this.release(who, true);
          this.pendingMoves.push(who);
          return own;
        }
      }
      // no permanent desk: the temporary project group, then the hot desk, then standing
      return this.firstFreeOf(this.tempDesks) ?? this.firstFree('laptop') ?? this.firstFree('stand') ?? this.syntheticSpot();
    }
    const remembered = this.lastHome.get(req.id);
    if (remembered && !this.taken(remembered) && !this.deskOwner.has(remembered)) {
      const s = this.spotById.get(remembered);
      if (s) return s;
    }
    if (req.kind === 'subagent' && req.parentId) {
      const ph = this.home.get(req.parentId);
      if (ph && ph.kind === 'desk' && ph.pod !== undefined && ph.desk !== undefined) {
        const stool = this.spots('stool').find((s) => s.pod === ph.pod && s.desk === ph.desk);
        if (stool && !this.occupant.has(stool.id)) return stool;
        const desk = this.freeDesks().find((s) => s.pod === ph.pod);
        if (desk) return desk;
      }
    }
    return this.pickDesk(req) ?? this.firstFree('laptop') ?? this.firstFree('stand') ?? this.syntheticSpot();
  }

  private freeDesks(): SpotDef[] {
    return this.spots('desk').filter((s) => !this.taken(s.id) && !this.deskOwner.has(s.id));
  }

  /** (v0.3.0) held by someone, or the user's desk */
  private taken(spotId: string): boolean {
    return this.occupant.has(spotId) || this.isMine(spotId);
  }

  /**
   * (v0.3.0) The user's desk: the one the floor plan reserves (`world.mySeat`), whether or not the
   * user's figure is shown (with or without a staff directory, before `reserve`, after
   * `reserve(null)`), and any desk `reserve` named. Never handed to anyone else.
   */
  private isMine(spotId: string): boolean {
    return spotId === this.reserved || spotId === this.world.mySeat;
  }

  private firstFreeOf(ids: ReadonlySet<string>): SpotDef | null {
    for (const id of ids) if (!this.taken(id)) return this.spotById.get(id) ?? null;
    return null;
  }

  /**
   * (WP11) agents that lost their home to its owner inside `assign` (re-seat them: the caller
   * marks them for a new walk). Drained by `takeMoves`.
   */
  private readonly pendingMoves: AgentId[] = [];

  takeMoves(): AgentId[] {
    const out: AgentId[] = [];
    while (this.pendingMoves.length) {
      const id = this.pendingMoves.shift()!;
      if (this.home.has(id) || !this.members.has(id)) continue;
      const m = this.members.get(id)!;
      const spot = this.pick({ id, projectKey: m.projectKey, projectName: m.projectName, kind: m.kind, parentId: m.parentId });
      if (spot) {
        this.home.set(id, spot);
        this.occupant.set(spot.id, id);
        this.lastHome.set(id, spot.id);
      }
      out.push(id);
    }
    // interns follow the leads who moved
    out.push(...this.followLeads(out));
    return out;
  }

  private firstFree(kind: SpotKind): SpotDef | null {
    return this.spots(kind).find((s) => !this.taken(s.id)) ?? null;
  }

  private pickDesk(req: SeatRequest): SpotDef | null {
    // (WP11) with a directory, unbound agents start in the temporary project group
    if (this.dir) {
      const t = this.firstFreeOf(this.tempDesks);
      if (t) return t;
    }
    const desks = this.spots('desk').filter((s) => !this.deskOwner.has(s.id) && !this.isMine(s.id));
    if (desks.length === 0) return null;
    const pods = new Map<number, { free: SpotDef[]; same: number; total: number }>();
    for (const s of desks) {
      const p = s.pod ?? 0;
      const e = pods.get(p) ?? { free: [], same: 0, total: 0 };
      pods.set(p, e);
      const who = this.occupant.get(s.id);
      if (!who) e.free.push(s);
      else {
        e.total++;
        if (this.members.get(who)?.projectKey === req.projectKey) e.same++;
      }
    }
    // stools count as pod membership too
    for (const s of this.spots('stool')) {
      const who = this.occupant.get(s.id);
      if (!who) continue;
      const e = pods.get(s.pod ?? 0);
      if (!e) continue;
      e.total++;
      if (this.members.get(who)?.projectKey === req.projectKey) e.same++;
    }
    const entries = [...pods.entries()].sort((a, b) => a[0] - b[0]);
    // 1) a pod of the same project with a free desk
    let best: { free: SpotDef[]; same: number } | null = null;
    for (const [, e] of entries) if (e.same > 0 && e.free.length > 0 && (!best || e.same > best.same)) best = e;
    if (best) return best.free[0]!;
    // 2) an empty pod
    for (const [, e] of entries) if (e.total === 0 && e.free.length > 0) return e.free[0]!;
    // 3) any free desk, in the pod with most room
    let roomy: { free: SpotDef[] } | null = null;
    for (const [, e] of entries) if (e.free.length > 0 && (!roomy || e.free.length > roomy.free.length)) roomy = e;
    return roomy ? roomy.free[0]! : null;
  }

  /**
   * When every desk, hot-desk stool and standing spot is taken: a standing desk of its own (the
   * scene draws one at every `extra:` home), first on the floor plan's standing row
   * (`world.standingRow`, in its order), then on any free floor tile scanned from the middle of
   * the map.
   */
  private syntheticSpot(): SpotDef | null {
    if (!this.allowSynthetic || !this.grid) return null;
    const { cols, rows } = this.world;
    const held = new Set<number>();
    for (const s of this.home.values()) held.add(s.ty * cols + s.tx);
    for (const s of this.temp.values()) held.add(s.ty * cols + s.tx);
    const free = (x: number, y: number): boolean => {
      const i = y * cols + x;
      return isWalkable(this.grid!, x, y) && !this.usedTiles.has(i) && !held.has(i);
    };
    const make = (x: number, y: number): SpotDef => {
      const s: SpotDef = { id: `extra:${this.synthetic++}`, kind: 'stand', tx: x, ty: y, x: x * TILE + 8, y: y * TILE + 10, facing: 'down', seat: 'stand' };
      this.spotById.set(s.id, s);
      return s;
    };
    for (const [x, y] of this.world.standingRow ?? []) if (free(x, y)) return make(x, y);
    // scan from the middle of the map outwards for a deterministic, central placement
    for (let y = Math.floor(rows / 2); y < rows; y++) {
      for (let x = 2; x < cols - 2; x++) {
        // keep a free tile around so people do not form a wall
        // and the desk in front of them needs the floor below it (not a board or a shelf's top),
        // and nobody's seat right behind them
        if ((x + y) % 2 === 1 || !free(x, y) || (y + 1 < rows && !isWalkable(this.grid, x, y + 1)) || this.usedTiles.has((y - 1) * cols + x)) continue;
        return make(x, y);
      }
    }
    return null;
  }
}
