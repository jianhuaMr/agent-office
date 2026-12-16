/**
 * Desk / spot assignment (pure). Stable for the lifetime of the engine: an agent keeps its
 * home spot until it leaves; others coming or going never move it.
 *
 * - main agents: pods are grouped by `project.key` (join a pod of the same project with a
 *   free desk → else claim an empty pod → else any free desk) → overflow laptop seats →
 *   standing spots → synthetic standing spot on any free floor tile (office only).
 * - subagents: the stool beside the parent's desk → a free desk in the parent's pod →
 *   anywhere free (same rules as main agents).
 * - temporary reservations (lounge idle spots, sofa) are exclusive too: no two agents
 *   ever share a spot.
 */
import type { AgentId, AgentKind } from '../../../../shared/types';
import { isWalkable, type Grid } from '../world/pathfinding';
import { TILE, type SpotDef, type SpotKind, type WorldDef } from '../world/types';

export interface SeatRequest {
  id: AgentId;
  projectKey: string;
  projectName?: string;
  kind: AgentKind;
  parentId?: AgentId;
}

interface Member {
  projectKey: string;
  projectName: string;
  kind: AgentKind;
  order: number;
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
    this.members.set(req.id, { projectKey: req.projectKey, projectName: req.projectName ?? '', kind: req.kind, order: this.order++ });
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

  /** Release everything the agent holds (home + temp). */
  release(id: AgentId): void {
    const h = this.home.get(id);
    if (h) {
      if (this.occupant.get(h.id) === id) this.occupant.delete(h.id);
      this.home.delete(id);
    }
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
    const remembered = this.lastHome.get(req.id);
    if (remembered && !this.occupant.has(remembered)) {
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
    return this.spots('desk').filter((s) => !this.occupant.has(s.id));
  }

  private firstFree(kind: SpotKind): SpotDef | null {
    return this.spots(kind).find((s) => !this.occupant.has(s.id)) ?? null;
  }

  private pickDesk(req: SeatRequest): SpotDef | null {
    const desks = this.spots('desk');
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

  private syntheticSpot(): SpotDef | null {
    if (!this.allowSynthetic || !this.grid) return null;
    const { cols, rows } = this.world;
    const held = new Set<number>();
    for (const s of this.home.values()) held.add(s.ty * cols + s.tx);
    for (const s of this.temp.values()) held.add(s.ty * cols + s.tx);
    // scan from the middle of the map outwards for a deterministic, central placement
    for (let y = Math.floor(rows / 2); y < rows; y++) {
      for (let x = 2; x < cols - 2; x++) {
        const i = y * cols + x;
        if (!isWalkable(this.grid, x, y) || this.usedTiles.has(i) || held.has(i)) continue;
        // keep a free tile around so people do not form a wall
        if ((x + y) % 2 === 1) continue;
        const s: SpotDef = { id: `extra:${this.synthetic++}`, kind: 'stand', tx: x, ty: y, x: x * TILE + 8, y: y * TILE + 10, facing: 'down', seat: 'stand' };
        this.spotById.set(s.id, s);
        return s;
      }
    }
    return null;
  }
}
