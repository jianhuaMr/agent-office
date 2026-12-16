/**
 * (WP10) What a delivery card shows (docs/OFFICE.md §2.5), from either source:
 *   - an agent's current delivery (the deliverable on the desk), or
 *   - a record of a person's history (the profile's "recent work").
 * Pure, unit-tested. The card keeps this snapshot: acknowledging clears the agent's delivery,
 * the card stays open with the files.
 */
import { canOpenWithDefaultApp, type DeliveryItem, type DeliveryKind } from '@shared/delivery';
import type { DeliveryRef } from '@shared/ipc';
import type { DeliveryRecord, StaffInfo } from '@shared/staff';
import { deliveryKind, type AgentId, type AgentSnapshot } from '@shared/types';

export interface DeliveryView {
  /** who may open the files (`delivery:open`) */
  ref: DeliveryRef;
  agentId?: AgentId;
  staffId?: string;
  /** who delivered (the person's name, else the agent's) */
  name: string;
  /** epoch ms the turn ended */
  at: number;
  /** turn duration (unknown for history records) */
  durationSec?: number;
  kind: DeliveryKind;
  /** verified files (may be empty: a note) */
  items: DeliveryItem[];
  /** the reply in full (agent deliveries), else the summary */
  text?: string;
  summary?: string;
  edits?: number;
  commands?: number;
  /** demo data: files cannot be opened */
  demo: boolean;
  /**
   * where the card comes from: 'desk' = the agent's unseen delivery (opening acknowledges it);
   * 'profile' = the person's history, opened from the profile; 'seen' = an already seen delivery
   * opened elsewhere (the detail panel). Only 'desk' acknowledges.
   */
  source: 'desk' | 'profile' | 'seen';
}

export function isDemoPath(path: string): boolean {
  return path.startsWith('demo://');
}

export function deliveryViewOfAgent(a: AgentSnapshot, staff?: StaffInfo): DeliveryView | null {
  const d = a.delivery;
  if (!d) return null;
  const items = d.items ?? [];
  return {
    ref: { agentId: a.id, ...(staff ? { staffId: staff.id } : {}) },
    agentId: a.id,
    staffId: staff?.id,
    name: staff?.name ?? a.displayName,
    at: d.at,
    durationSec: d.durationSec,
    kind: deliveryKind(d),
    items,
    text: d.text ?? d.summary,
    summary: d.summary,
    edits: d.edits,
    commands: d.commands,
    demo: a.origin === 'demo' || items.some((i) => isDemoPath(i.path)),
    source: 'desk'
  };
}

export function deliveryViewOfRecord(s: StaffInfo, r: DeliveryRecord, source: 'profile' | 'seen' = 'profile'): DeliveryView {
  const items = r.items ?? [];
  return {
    ref: { staffId: s.id },
    staffId: s.id,
    agentId: s.presentAgentId,
    name: s.name,
    at: r.at,
    kind: r.kind,
    items,
    text: r.summary,
    summary: r.summary,
    demo: items.some((i) => isDemoPath(i.path)),
    source
  };
}

/** What the file row offers: open (documents, sheets, slides, images, PDF, text) or only reveal. */
export function fileActions(item: DeliveryItem): { open: boolean; reveal: true } {
  return { open: canOpenWithDefaultApp(item.path), reveal: true };
}

/** The folder of a verified path (no trailing separator; '' for a bare name). */
export function folderOf(path: string): string {
  const p = path.replace(/^demo:\/\//, '');
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i > 0 ? p.slice(0, i) : '';
}

/** "/work/finance/reports/2026/12" → "/work/…/2026/12": middle-truncated to about `max` chars. */
export function middleTruncate(s: string, max: number): string {
  const chars = [...s];
  if (chars.length <= max) return s;
  const keep = Math.max(2, max - 1);
  const head = Math.ceil(keep * 0.4);
  const tail = keep - head;
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`;
}

/** The first `n` non-empty lines of a reply (the collapsed card); `more` = something is hidden. */
export function previewLines(text: string, n: number): { lines: string; more: boolean } {
  const all = text.replace(/\r\n?/g, '\n').split('\n');
  let seen = 0;
  let cut = all.length;
  for (let i = 0; i < all.length; i++) {
    if ((all[i] ?? '').trim()) seen++;
    if (seen === n) {
      cut = i + 1;
      break;
    }
  }
  const rest = all.slice(cut).some((l) => l.trim());
  return { lines: all.slice(0, cut).join('\n').trimEnd(), more: rest };
}

/** Which kind of user-facing message a `delivery:open` rejection maps to. */
/** 'openFailed': the file is still there, but nothing on this computer could open it */
export type OpenFailure = 'gone' | 'notAllowed' | 'demo' | 'openFailed' | 'other';

export function openFailureOf(err: unknown): OpenFailure {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (msg.includes('delivery:not-found')) return 'gone';
  if (msg.includes('delivery:not-allowed')) return 'notAllowed';
  if (msg.includes('delivery:demo')) return 'demo';
  if (msg.includes('delivery:open-failed')) return 'openFailed';
  return 'other';
}
