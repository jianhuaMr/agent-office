/**
 * (WP10) Opening deliverables from the UI: the delivery card (docs/OFFICE.md §2.5) and its files.
 *
 * Opening the card of an agent's current delivery is "the user has seen it": it acknowledges
 * (`agents:acknowledge`) once per delivery, the desk object is archived, and the card stays open
 * with its snapshot. A card of an already seen delivery acknowledges nothing.
 * Files go through `delivery:open`; the main process validates every path.
 */
import type { DeliveryItem } from '@shared/delivery';
import type { DeliveryRef } from '@shared/ipc';
import type { DeliveryRecord } from '@shared/staff';
import type { AgentId } from '@shared/types';
import { deliveryViewOfAgent, deliveryViewOfRecord, openFailureOf, type OpenFailure } from '../../store/delivery';
import { staffById, staffOfAgent } from '../../store/staff';
import { officeActions } from '../../store/store';

const acked = new Set<string>();

/** Acknowledge an agent's delivery once (`id@at`). */
export function acknowledgeOnce(agentId: AgentId, at: number): void {
  const key = `${agentId}@${at}`;
  if (acked.has(key)) return;
  acked.add(key);
  if (acked.size > 500) acked.clear();
  // only the delivery on the card: a newer one that arrived meanwhile stays unseen
  void window.office.acknowledge(agentId, at).catch(() => undefined);
}

/** Main window: open the delivery card of the agent's unseen delivery. False when there is none. */
export function openAgentDelivery(agentId: AgentId): boolean {
  const s = officeActions();
  const agent = s.agents[agentId];
  if (!agent?.delivery) return false;
  const view = deliveryViewOfAgent(agent, staffOfAgent(s.staff, agent));
  if (!view) return false;
  s.openPanel({ kind: 'delivery', view });
  acknowledgeOnce(agentId, agent.delivery.at);
  return true;
}

/** Main window: open a past delivery (already seen): from the profile, or elsewhere (the detail panel). */
export function openRecordDelivery(staffId: string, record: DeliveryRecord, from: 'profile' | 'seen' = 'profile'): void {
  const s = officeActions();
  const staff = staffById(s.staff, staffId);
  if (!staff) return;
  s.openPanel({ kind: 'delivery', view: deliveryViewOfRecord(staff, record, from) });
}

export interface OpenProblem {
  kind: OpenFailure;
  /** the raw message (shown for unexpected failures only) */
  message: string;
}

/** Open / reveal one file; resolves with what went wrong, or null. */
export async function openDeliveryFile(ref: DeliveryRef, item: DeliveryItem, action: 'open' | 'reveal'): Promise<OpenProblem | null> {
  try {
    await window.office.openDelivery(ref, item.path, action);
    return null;
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err ?? '')).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    return { kind: openFailureOf(err), message };
  }
}

/** The message key of a failure (`dlv.err.other` takes `{message}`). */
export function failureKey(f: OpenFailure): 'dlv.err.gone' | 'dlv.err.notAllowed' | 'dlv.err.openFailed' | 'dlv.demoHint' | 'dlv.err.other' {
  switch (f) {
    case 'gone':
      return 'dlv.err.gone';
    case 'notAllowed':
      return 'dlv.err.notAllowed';
    case 'demo':
      return 'dlv.demoHint';
    case 'openFailed':
      // the file is there: say so, and point at "show in folder" (never "文件已不在原处")
      return 'dlv.err.openFailed';
    default:
      return 'dlv.err.other';
  }
}
