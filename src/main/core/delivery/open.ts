/**
 * (WP10) `delivery:open` (docs/OFFICE.md §2.5): open or reveal a deliverable — only a path the main
 * process itself verified (the agent's current delivery or the one just acknowledged, or the
 * person's recent history). The
 * renderer's path is never trusted: it is only looked up in those lists.
 *
 * - `open` (default application) only for document / sheet / slides / image types
 *   (`canOpenWithDefaultApp`); everything else can only be revealed in its folder.
 * - The file is checked again right before (`lstat`, never following a link): gone →
 *   `delivery:not-found` ("no longer there"); replaced by a symbolic link → `delivery:not-allowed`.
 *   The type rule is applied again to the real path (`realpath`), which is what gets opened.
 * - The system could not open an existing file (no application for it…) → `delivery:open-failed`.
 * - The check itself is refused (EPERM / EACCES: on macOS a privacy-protected folder the user did
 *   not allow) → a plain `NO_PERMISSION: …` error, never `delivery:not-found`: the file may well
 *   be there, we are only not allowed to look.
 * - Network / device paths are never touched (`isRemotePath`) → `delivery:not-allowed`.
 * - Demo data (`demo://` paths, demo agents, demo staff) → `delivery:demo`.
 *
 * Errors are `Error`s whose message starts with a `DeliveryOpenError` code (Electron only keeps
 * the message across IPC). No Electron imports: the caller injects open / reveal.
 */
import { canOpenWithDefaultApp, type DeliveryItem } from '@shared/delivery';
import type { DeliveryOpenError, DeliveryRef } from '@shared/ipc';
import { isRemotePath } from './verify';

const MAX_ID = 512;
const MAX_PATH = 4096;

export interface DeliverySource {
  items: readonly DeliveryItem[];
  /** demo agent / demo staff: nothing can be opened */
  demo: boolean;
}

export interface DeliveryOpenDeps {
  /**
   * the agent's current delivery, plus the one it last had acknowledged while that stays openable
   * (registry.deliveryFiles; undefined: unknown agent)
   */
  agentDelivery(agentId: string): DeliverySource | undefined;
  /** the person's recent deliveries, all items (undefined: unknown staff id) */
  staffHistory(staffId: string): DeliverySource | undefined;
  /** must not follow a final symbolic link (fs.promises.lstat) */
  lstat(path: string): Promise<{ isFile(): boolean; isSymbolicLink(): boolean }>;
  realpath(path: string): Promise<string>;
  /** rejects when the system could not open the file */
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

/** EPERM / EACCES: "not allowed to look" — say so instead of "no longer there". */
function refuseIfDenied(err: unknown): void {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'EPERM' || code === 'EACCES') {
    throw new Error(
      'NO_PERMISSION: Agent Office is not allowed to read this folder (macOS: System Settings → Privacy & Security → Files and Folders)'
    );
  }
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
  if (isRemotePath(item.path)) throw new DeliveryOpenFailure('delivery:not-allowed', 'not a local file');
  if (action === 'open' && !canOpenWithDefaultApp(item.path)) {
    throw new DeliveryOpenFailure('delivery:not-allowed', 'this file type can only be shown in its folder');
  }
  return { item, action };
}

/** Check, look at the file again, then open / reveal (the verified path, never the renderer's string). */
export async function openDelivery(ref: unknown, path: unknown, action: unknown, deps: DeliveryOpenDeps): Promise<void> {
  const { item, action: act } = checkDeliveryOpen(ref, path, action, deps);
  let st: { isFile(): boolean; isSymbolicLink(): boolean } | undefined;
  try {
    st = await deps.lstat(item.path);
  } catch (err) {
    refuseIfDenied(err);
    st = undefined;
  }
  if (st?.isSymbolicLink()) throw new DeliveryOpenFailure('delivery:not-allowed', 'the file was replaced by a link');
  if (!st?.isFile()) throw new DeliveryOpenFailure('delivery:not-found', 'the file is no longer there');
  if (act === 'reveal') {
    deps.reveal(item.path);
    return;
  }
  // a parent folder may be a link: open what the path really is, after the type rule again
  let real: string;
  try {
    real = await deps.realpath(item.path);
  } catch (err) {
    refuseIfDenied(err);
    throw new DeliveryOpenFailure('delivery:not-found', 'the file is no longer there');
  }
  if (isRemotePath(real) || !canOpenWithDefaultApp(real)) {
    throw new DeliveryOpenFailure('delivery:not-allowed', 'this file type can only be shown in its folder');
  }
  let realSt: { isFile(): boolean; isSymbolicLink(): boolean } | undefined;
  try {
    realSt = await deps.lstat(real);
  } catch (err) {
    refuseIfDenied(err);
    realSt = undefined;
  }
  if (!realSt?.isFile() || realSt.isSymbolicLink()) throw new DeliveryOpenFailure('delivery:not-found', 'the file is no longer there');
  try {
    await deps.open(real);
  } catch (err) {
    if (err instanceof DeliveryOpenFailure) throw err;
    throw new DeliveryOpenFailure('delivery:open-failed', err instanceof Error ? err.message : String(err));
  }
}
