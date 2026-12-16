/**
 * (WP10 / WP12) What the registry exchanges with the staff directory and the delivery verifier.
 * PURE types: the registry stays free of Node / Electron; the implementations live in
 * core/staff/service.ts and core/delivery/verify.ts.
 */
import type { DeliveryItem, DeliveryKind } from '@shared/delivery';
import type { AgentId, AgentKind, AgentOrigin, AgentStatus } from '@shared/types';
import type { DeliveryCandidate } from '../delivery/candidates';

/** The persistent person an agent is (docs/OFFICE.md §1.2). */
export interface AgentIdentity {
  staffId: string;
  departmentId: string;
  /** the person's name in the current language */
  name: string;
  seed: number;
}

/** Light view of an agent for binding decisions (no snapshot, no copies of history). */
export interface AgentPresence {
  id: AgentId;
  kind: AgentKind;
  origin: AgentOrigin;
  status: AgentStatus;
  createdAt: number;
  lastActivityAt: number;
  /** session cwd ('' until known) */
  cwd: string;
  /** subagent_type (subagents) / role preset (office agents) */
  role?: string;
  parentId?: AgentId;
  /** the agent's own avatar seed (before any identity) */
  avatarSeed: number;
  /** the name the agent shows now (identity, nickname, dispatch name or generated) */
  displayName: string;
  /** the name without any staff identity (nickname, dispatch name or generated, in the current locale) */
  baseName: string;
  identity?: AgentIdentity;
}

/** A turn that ended normally, after its deliverables were verified. */
export interface TurnOutcome {
  agentId: AgentId;
  kind: AgentKind;
  /** epoch ms the turn ended */
  endedAt: number;
  /** main agents: what lies on the desk ('note' without verified files) */
  deliveryKind: DeliveryKind;
  summary?: string;
  items?: DeliveryItem[];
  /** the same turn again (its reply arrived after it ended and was verified again) */
  revision?: boolean;
}

/** The staff directory as seen from the registry (all calls synchronous and cheap). */
export interface StaffHooks {
  /**
   * The identity of a live agent that has none yet, when it can be decided right now (known
   * folder, binding rules); undefined = later (the directory calls `setIdentity` then). Also
   * asked again when a session comes back into the office.
   * `arriving`: the agent is coming into the office now (before its arrival is announced): a
   * person another present session holds is not taken back, the agent gets another seat
   */
  identify(agent: AgentPresence, arriving?: boolean): AgentIdentity | undefined;
  /** an event of `id` at `at` (work days) */
  activity(id: AgentId, at: number): void;
  /** would a turn of `id` ending at `endedAt` still be counted? (else nothing is verified for it) */
  wantsTurn(id: AgentId, endedAt: number): boolean;
  turnDone(o: TurnOutcome): void;
}

export interface DeliveryVerifyRequest {
  candidates: DeliveryCandidate[];
  cwd: string;
  turnStartedAt: number;
  /** (WP10) files modified after this (+ slack) were written by a later turn */
  turnEndedAt?: number;
}

/** Verifies candidates on disk (never rejects; see delivery/verify.ts). */
export type DeliveryVerifier = (req: DeliveryVerifyRequest) => Promise<DeliveryItem[]>;
