/**
 * (v0.3.0) Presence of the people in the office (docs/OFFICE.md §8), pure. The team is always in:
 * every person of a department with a desk in the office is there all day, whether a session is
 * attached to them or not.
 *
 * - 'bound'   — a session is attached: the person is that session's agent (works, waits …)
 * - 'unbound' — no session: monitor dark, grey name tag, not counted as working; the person hangs
 *               out at a break spot (rest area, study) or at their own desk, in the existing idle
 *               looks only (no new behaviour, held still: it costs no frames)
 * - 'offDuty' — gone home: at night (OFF_DUTY_FROM … OFF_DUTY_UNTIL) a person without work leaves
 *               through the elevator, and comes back in the morning; the office gets quiet
 * - 'helper'  — a subagent (帮手): sits on the same chair as everyone, never on a stool
 * - 'me'      — the user: an ordinary staff figure at an ordinary desk, a small "我" tag
 *
 * A known colleague whose session starts is never a newcomer walking out of the elevator: the
 * person who was hanging out puts the cup down and walks back to the desk (sim.ts `adopt`); when the
 * session ends they stay in the office (sim.ts `unbind`).
 */
import type { AppearanceOverride, StaffInfo, StaffPresence } from '../../../../shared/staff';
import type { AgentId, AgentSnapshot, ProjectInfo } from '../../../../shared/types';
import type { SpotDef, WorldDef } from '../world/types';
import type { Behaviour } from './director';

export type Presence = 'bound' | 'unbound' | 'offDuty' | 'helper' | 'me';

/** actor id of a person without a session (never a session id: those are UUIDs or "sid/sub") */
export function residentId(staffId: string): AgentId {
  return `staff:${staffId}`;
}

export function isResidentId(id: AgentId): boolean {
  return id.startsWith('staff:');
}

/** the staff id behind a resident actor id */
export function staffIdOfResident(id: AgentId): string | null {
  return isResidentId(id) ? id.slice(6) : null;
}

/** actor id of the user ("me") */
export const ME_ID: AgentId = '@me';

/** local hour from which people without work go home … */
export const OFF_DUTY_FROM = 20;
/** … and the hour they are back */
export const OFF_DUTY_UNTIL = 7;

/** whether people without work are off duty at local hour `hour` (0 … 24, fractional) */
export function offDutyHour(hour: number): boolean {
  const h = ((hour % 24) + 24) % 24;
  return h >= OFF_DUTY_FROM || h < OFF_DUTY_UNTIL;
}

/**
 * Where a person of the team is while no session is attached to them: null — not part of the
 * always-present team (the producer sends no presence, an intern, or no own desk in the office);
 * 'unbound' — in the office; 'offDuty' — gone home (the producer says so, or it is night). Whether
 * a session is attached right now is the simulation's to know (its agents): a bound person is that
 * agent, and is in this state again the moment the session ends.
 */
export function residentPresence(st: Pick<StaffInfo, 'kind' | 'presence'>, hasDesk: boolean, hour: number): 'unbound' | 'offDuty' | null {
  const p: StaffPresence | undefined = st.presence;
  if (p === undefined || st.kind !== 'staff' || !hasDesk) return null;
  if (p === 'offDuty' || offDutyHour(hour)) return 'offDuty';
  return 'unbound';
}

/** one person without a session, as the engine feeds them to the simulation */
export interface ResidentSpec {
  staffId: string;
  name: string;
  seed: number;
  departmentId: string;
  project: ProjectInfo;
  /** 'offDuty': walks out (or stays away); 'unbound': in the office */
  presence: 'unbound' | 'offDuty';
}

/** the snapshot an actor without a session carries (never counted: the counts come from the agents) */
export function residentSnapshot(spec: ResidentSpec): AgentSnapshot {
  return {
    id: residentId(spec.staffId),
    sessionId: '',
    kind: 'main',
    origin: 'cli',
    displayName: spec.name,
    avatarSeed: spec.seed,
    project: spec.project,
    status: 'idle',
    activity: 'none',
    statusSince: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: 0,
    lastActivityAt: 0,
    staffId: spec.staffId,
    departmentId: spec.departmentId
  };
}

/**
 * The user's desk: the spot the floor plan reserves for "me" (`world.mySeat`, a spot id of the layout
 * table), an ordinary desk among the staff's. null when the plan reserves none (then there is no
 * figure for the user and no beat goes to the user's desk).
 */
export function meSeatOf(world: WorldDef): SpotDef | null {
  const id = world.mySeat;
  if (!id) return null;
  return world.spots.find((s) => s.id === id) ?? null;
}

/** (v0.3.0) the user's look when no seed is given (`setMe`; the wardrobe in Settings → 我 starts from it) */
export const ME_SEED = 0x6d65;

/**
 * (v0.3.0) Do-not-disturb on my figure (docs/OFFICE.md §8.5): headphones in blue
 * (`ACCESSORY_COLORS[5]`) — small, and never amber (amber means "someone is waiting for you").
 */
export const DND_HEADPHONES = { accessory: 'headphones', accColor: 5 } as const satisfies AppearanceOverride;

/** my look: the wardrobe, with the do-not-disturb headphones over its accessory while it is on */
export function meLook(appearance: AppearanceOverride | undefined, dnd: boolean): AppearanceOverride | undefined {
  return dnd ? { ...(appearance ?? {}), ...DND_HEADPHONES } : appearance;
}

/** the user, as the engine is told about them (`OfficeEngine.setMe`) */
export interface MeSpec {
  /** the name tag: "我" unless the user chose a name (never the OS user name) */
  name: string;
  seed: number;
  /** the user's computer is in use: the figure sits at the desk; else the chair is empty */
  present: boolean;
}

export function meSnapshot(spec: MeSpec): AgentSnapshot {
  return {
    id: ME_ID,
    sessionId: '',
    kind: 'main',
    origin: 'cli',
    displayName: spec.name,
    avatarSeed: spec.seed,
    project: { key: '', cwd: '', name: '' },
    status: 'idle',
    activity: 'none',
    statusSince: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: 0,
    lastActivityAt: 0
  };
}

/** a person without a session: monitor and lamp off, no icon, a break or the desk */
export const UNBOUND_LOOK: Behaviour = { zone: 'lounge', pose: 'idle', headIcon: null, toolIcon: null, screen: 'off', lamp: 'off', hurry: false, sweat: false };

/** the user at the desk: the monitor on (we never read what they do), nothing else */
export const ME_LOOK: Behaviour = { zone: 'desk', pose: 'idle', headIcon: null, toolIcon: null, screen: 'idle', lamp: 'off', hurry: false, sweat: false };

/** the user away from the computer: the chair is empty */
export const ME_AWAY: Behaviour = { zone: 'desk', pose: 'idle', headIcon: null, toolIcon: null, screen: 'off', lamp: 'off', hurry: false, sweat: false };
