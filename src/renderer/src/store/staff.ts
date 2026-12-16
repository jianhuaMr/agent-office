/**
 * (WP12) Staff directory selectors (pure, unit-tested): who an agent is, a department's people,
 * the team view's groups and presence, and the profile's honest numbers.
 */
import { attentionOf, type AttentionLevel } from '@shared/attention';
import type { DeliveryKind } from '@shared/delivery';
import { PERMANENT_AREAS, type DepartmentInfo, type StaffDirectory, type StaffInfo } from '@shared/staff';
import type { AgentId, AgentSnapshot } from '@shared/types';

export function staffById(dir: StaffDirectory | null, id: string | undefined): StaffInfo | undefined {
  if (!dir || !id) return undefined;
  return dir.staff.find((s) => s.id === id);
}

export function departmentById(dir: StaffDirectory | null, id: string | undefined): DepartmentInfo | undefined {
  if (!dir || !id) return undefined;
  return dir.departments.find((d) => d.id === id);
}

/** The person an agent is: `AgentSnapshot.staffId` first, then the directory's `presentAgentId`. */
export function staffOfAgent(dir: StaffDirectory | null, a: Pick<AgentSnapshot, 'id' | 'staffId'> | undefined): StaffInfo | undefined {
  if (!dir || !a) return undefined;
  return (a.staffId ? staffById(dir, a.staffId) : undefined) ?? dir.staff.find((s) => s.presentAgentId === a.id);
}

/** The agent a person is in the office as right now (undefined = not here). */
export function agentOfStaff(agents: Record<AgentId, AgentSnapshot>, s: StaffInfo): AgentSnapshot | undefined {
  const byPresent = s.presentAgentId ? agents[s.presentAgentId] : undefined;
  if (byPresent) return byPresent;
  for (const a of Object.values(agents)) if (a.staffId === s.id && a.status !== 'offline') return a;
  return undefined;
}

/** A department's people: staff by desk order, then interns by type and order. */
export function staffInDepartment(dir: StaffDirectory | null, departmentId: string): StaffInfo[] {
  if (!dir) return [];
  return dir.staff
    .filter((s) => s.departmentId === departmentId)
    .sort((a, b) => (a.kind === b.kind ? (a.internType ?? '').localeCompare(b.internType ?? '') || a.slot - b.slot : a.kind === 'staff' ? -1 : 1));
}

/** Area order for lists: top-left, top-right, bottom-left, bottom-right, then the rest by name. */
export function sortDepartments(list: readonly DepartmentInfo[]): DepartmentInfo[] {
  const rank = (d: DepartmentInfo): number => (d.area !== undefined && d.area < PERMANENT_AREAS ? d.area : d.area === undefined ? 6 : 5);
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------------ team view */

/**
 * Presence in the team view (docs/OFFICE.md §1.7):
 *   onDuty  in the office with work going on (the attention level says what)
 *   resting in the office, nothing to do
 *   left    worked today, has left the office ("已下班")
 *   absent  not here today ("今天没来")
 */
export type Presence = 'onDuty' | 'resting' | 'left' | 'absent';

export interface TeamMember {
  staff: StaffInfo;
  agent?: AgentSnapshot;
  presence: Presence;
  /** the attention level while in the office */
  level?: AttentionLevel;
}

export interface TeamGroup {
  department: DepartmentInfo;
  staff: TeamMember[];
  interns: TeamMember[];
  /** people in the office now (staff + interns) */
  present: number;
}

function sameLocalDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

export function presenceOf(s: StaffInfo, agent: AgentSnapshot | undefined, now: number): { presence: Presence; level?: AttentionLevel } {
  if (agent && agent.status !== 'offline') {
    const level = attentionOf(agent);
    return { presence: level === 'calm' ? 'resting' : 'onDuty', level };
  }
  const last = agent?.lastActivityAt ?? s.lastWorkedAt;
  return { presence: last !== undefined && sameLocalDay(last, now) ? 'left' : 'absent' };
}

export function teamGroups(dir: StaffDirectory | null, agents: Record<AgentId, AgentSnapshot>, now: number): TeamGroup[] {
  if (!dir) return [];
  return sortDepartments(dir.departments)
    .map((department) => {
      const members = staffInDepartment(dir, department.id).map((s): TeamMember => {
        const agent = agentOfStaff(agents, s);
        return { staff: s, agent, ...presenceOf(s, agent, now) };
      });
      const staff = members.filter((m) => m.staff.kind === 'staff');
      const interns = members.filter((m) => m.staff.kind === 'intern');
      // counted like the people beside it: staff only (interns are listed and counted apart)
      const present = staff.filter((m) => m.presence === 'onDuty' || m.presence === 'resting').length;
      return { department, staff, interns, present };
    })
    .filter((g) => g.staff.length + g.interns.length > 0);
}

/* ------------------------------------------------------------------ profile */

export const KIND_ORDER: readonly DeliveryKind[] = ['doc', 'sheet', 'slides', 'image', 'code', 'note'];

export interface WeekCounts {
  counts: Partial<Record<DeliveryKind, number>>;
  total: number;
  /**
   * the history keeps the last 10 deliveries only: when all 10 fall inside the week there may
   * have been more, and the numbers are a lower bound ("至少")
   */
  atLeast: boolean;
}

/** Deliveries of the last 7 days by kind, from the person's recent history. */
export function weekCounts(s: Pick<StaffInfo, 'recent'>, now: number, keep = 10): WeekCounts {
  const from = now - 7 * 86_400_000;
  const inWeek = s.recent.filter((r) => r.at >= from && r.at <= now + 60_000);
  const counts: Partial<Record<DeliveryKind, number>> = {};
  for (const r of inWeek) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
  return { counts, total: inWeek.length, atLeast: s.recent.length >= keep && inWeek.length === s.recent.length };
}

/** Local calendar date "2026-12-17" (the profile's "记录始于"). */
export function localDate(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Where this person's record starts: the later of hiring and the app's first recording (history
 * before that is not back-filled, docs/OFFICE.md §1.3).
 */
export function recordStart(s: Pick<StaffInfo, 'hiredAt'>, dir: Pick<StaffDirectory, 'recordingSince'> | null): number {
  return Math.max(s.hiredAt, dir?.recordingSince ?? 0);
}

/** The records start inside the last 7 days: the week's numbers cover less than a week ("自 12/14 起"). */
export function weekCutShort(start: number, now: number): boolean {
  return start > now - 7 * 86_400_000;
}
