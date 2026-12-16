/**
 * (WP10) `delivery:open` (docs/OFFICE.md §2.5): open or reveal a deliverable — only a path the main
 * process itself verified (the agent's current delivery, or the person's recent history). The
 * renderer's path is never trusted: it is only looked up in those lists.
 *
 * - `open` (default application) only for document / sheet / slides / image types
 *   (`canOpenWithDefaultApp`); everything else can only be revealed in its folder.
 * - The file is stat'ed again right before: gone → `delivery:not-found` ("no longer there").
 * - Demo data (`demo://` paths, demo agents, demo staff) → `delivery:demo`.
 *
 * Errors are `Error`s whose message starts with a `DeliveryOpenError` code (Electron only keeps
 * the message across IPC). No Electron imports: the caller injects open / reveal.
 */
import { canOpenWithDefaultApp, type DeliveryItem } from '@shared/delivery';
import type { DeliveryOpenError, DeliveryRef } from '@shared/ipc';

const MAX_ID = 512;
const MAX_PATH = 4096;

export interface DeliverySource {
  items: readonly DeliveryItem[];
  /** demo agent / demo staff: nothing can be opened */
  demo: boolean;
}

export interface DeliveryOpenDeps {
  /** the agent's current delivery (undefined: unknown agent / no delivery) */
  agentDelivery(agentId: string): DeliverySource | undefined;
  /** the person's recent deliveries, all items (undefined: unknown staff id) */
  staffHistory(staffId: string): DeliverySource | undefined;
  stat(path: string): Promise<{ isFile(): boolean }>;
  open(path: string): Promise<void>;
  reveal(path: string): void;
  /** case-insensitive path comparison (win32 / darwin) */
  caseInsensitive?: boolean;
}

export class DeliveryOpenFailure extends Error {
  constructor(
    readonly code: DeliveryOpenError,
    detail?: string
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

function idOf(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || !v || v.length > MAX_ID) throw new Error('INVALID_ARGS: invalid delivery ref');
  return v;
}

/** Validate the arguments and find the verified item the renderer asked for. */
export function checkDeliveryOpen(
  ref: unknown,
  path: unknown,
  action: unknown,
  deps: Pick<DeliveryOpenDeps, 'agentDelivery' | 'staffHistory' | 'caseInsensitive'>
): { item: DeliveryItem; action: 'open' | 'reveal' } {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) throw new Error('INVALID_ARGS: invalid delivery ref');
  const r = ref as DeliveryRef;
  const agentId = idOf(r.agentId);
  const staffId = idOf(r.staffId);
  if (!agentId && !staffId) throw new Error('INVALID_ARGS: delivery ref needs an agentId or a staffId');
  if (typeof path !== 'string' || !path || path.length > MAX_PATH) throw new Error('INVALID_ARGS: invalid path');
  if (action !== 'open' && action !== 'reveal') throw new Error('INVALID_ARGS: invalid action');
  if (/^demo:\/\//i.test(path)) throw new DeliveryOpenFailure('delivery:demo');

  const sources: DeliverySource[] = [];
  if (agentId) {
    const s = deps.agentDelivery(agentId);
    if (s) sources.push(s);
  }
  if (staffId) {
    const s = deps.staffHistory(staffId);
    if (s) sources.push(s);
  }
  if (sources.some((s) => s.demo)) throw new DeliveryOpenFailure('delivery:demo');
  const key = (p: string): string => (deps.caseInsensitive ? p.toLowerCase() : p);
  const want = key(path);
  let item: DeliveryItem | undefined;
  for (const s of sources) {
    item = s.items.find((i) => key(i.path) === want);
    if (item) break;
  }
  if (!item) throw new DeliveryOpenFailure('delivery:not-allowed', 'not a verified file of this delivery');
  if (action === 'open' && !canOpenWithDefaultApp(item.path)) {
    throw new DeliveryOpenFailure('delivery:not-allowed', 'this file type can only be shown in its folder');
  }
  return { item, action };
}

/** Check, stat again, then open / reveal (the verified path, never the renderer's string). */
export async function openDelivery(ref: unknown, path: unknown, action: unknown, deps: DeliveryOpenDeps): Promise<void> {
  const { item, action: act } = checkDeliveryOpen(ref, path, action, deps);
  let isFile = false;
  try {
    isFile = (await deps.stat(item.path)).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) throw new DeliveryOpenFailure('delivery:not-found', 'the file is no longer there');
  if (act === 'reveal') deps.reveal(item.path);
  else await deps.open(item.path);
}
