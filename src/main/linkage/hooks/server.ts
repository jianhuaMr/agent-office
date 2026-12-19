/**
 * Local HTTP endpoint for Claude Code hooks (`type: "http"` hooks, or the curl of our async
 * `type: "command"` hooks).
 *
 *   POST http://127.0.0.1:<port>/hooks/<token>   (JSON hook input, <= 1 MB)  → 200 {}
 *
 * - binds 127.0.0.1 only; if the preferred port is busy, tries the next ports
 * - any other path (or a wrong token, compared in constant time) → 404
 * - wrong method → 405, non-JSON content type → 415, bad JSON → 400
 * - an authenticated body over 1 MB is dropped (one log line) but still answered 200 {}, so
 *   Claude Code never reports a hook error for it; over 8 MB the connection is cut
 * - browser requests (an `Origin` header) → 403: Claude Code never sends one
 * - answers before processing so Claude Code is never blocked; events go to the sink
 *   on the next tick
 * - (v0.3.0) `stats`: every accepted request (with its body, for counting only) and every
 *   refused one (with the reason) is reported, for the self-check's counters
 * No Electron imports.
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { EventSink } from '../../contracts';
import { mapHookInput } from './mapping';

export const HOOK_HOST = '127.0.0.1';
export const MAX_HOOK_BODY_BYTES = 1024 * 1024;
const PATH_RE = /^\/hooks\/([A-Za-z0-9_-]{1,128})$/;

export interface HookServerDeps {
  sink: EventSink;
  /** current token (settings.hooks.token) */
  token: () => string;
  now?: () => number;
  log?: (line: string) => void;
  maxBodyBytes?: number;
  /** called after each accepted hook request (after events were emitted) */
  onHook?: (eventName: string, at: number) => void;
  /** (v0.3.0) counting only: accepted requests (parsed body) and refused ones (reason) */
  stats?: HookServerStats;
}

/** Why a request was refused (or, for `too-large` / `unrecognized`, answered but dropped). */
export type HookRejectReason = 'bad-token' | 'not-found' | 'method' | 'origin' | 'content-type' | 'too-large' | 'bad-json' | 'unrecognized';

export interface HookServerStats {
  accepted(body: unknown, at: number): void;
  rejected(reason: HookRejectReason, at: number): void;
}

/** Constant-time comparison; false for an empty expected token. */
export function tokenMatches(candidate: string, expected: string): boolean {
  if (!expected) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function reply(res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void {
  if (res.headersSent) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  });
  res.end(body);
}

export class HookServer {
  private server: Server | null = null;
  private boundPort: number | undefined;
  private last: number | undefined;
  private received = 0;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly maxBody: number;

  constructor(private readonly deps: HookServerDeps) {
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((line) => console.log(`[hooks] ${line}`));
    this.maxBody = deps.maxBodyBytes ?? MAX_HOOK_BODY_BYTES;
  }

  get running(): boolean {
    return this.server !== null;
  }

  get port(): number | undefined {
    return this.boundPort;
  }

  get lastEventAt(): number | undefined {
    return this.last;
  }

  get requestCount(): number {
    return this.received;
  }

  /**
   * Listens on `preferredPort`, or the next free one among the following `extraTries`
   * ports. `preferredPort = 0` picks an ephemeral port. Resolves with the bound port.
   * `busyRetries`: when the preferred port is taken, try it again that many times (every
   * `busyRetryDelayMs`) before moving on — an earlier instance that is still shutting down
   * frees it within moments, and installed hooks only reach the port they were written for.
   */
  async start(preferredPort: number, extraTries = 10, opts: { busyRetries?: number; busyRetryDelayMs?: number } = {}): Promise<number> {
    if (this.server && this.boundPort !== undefined) return this.boundPort;
    let lastError: unknown;
    const range =
      preferredPort === 0
        ? [0]
        : Array.from({ length: extraTries + 1 }, (_, i) => preferredPort + i).filter((p) => p > 0 && p <= 65535);
    const retries = preferredPort === 0 ? 0 : Math.max(0, opts.busyRetries ?? 0);
    const candidates = range.length ? [...Array.from({ length: retries }, () => range[0]!), ...range] : range;
    let attempt = 0;
    for (const port of candidates) {
      if (attempt++ > 0 && attempt <= retries + 1) await new Promise((r) => setTimeout(r, opts.busyRetryDelayMs ?? 500));
      const server = createServer((req, res) => this.handle(req, res));
      server.keepAliveTimeout = 5_000;
      server.headersTimeout = 10_000;
      server.requestTimeout = 15_000;
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (err: Error): void => {
            server.off('listening', onListening);
            reject(err);
          };
          const onListening = (): void => {
            server.off('error', onError);
            resolve();
          };
          server.once('error', onError);
          server.once('listening', onListening);
          server.listen({ host: HOOK_HOST, port, exclusive: true });
        });
      } catch (err) {
        lastError = err;
        server.close();
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EADDRINUSE' || code === 'EACCES') continue;
        throw err;
      }
      server.on('error', (err) => this.log(`server error: ${err.message}`));
      this.server = server;
      this.boundPort = (server.address() as AddressInfo).port;
      this.log(`listening on http://${HOOK_HOST}:${this.boundPort}/hooks/<token>`);
      return this.boundPort;
    }
    const detail = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(`No free port for the hook server in ${range[0]}-${range.at(-1)} (${detail})`);
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.boundPort = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    this.log('stopped');
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', `http://${HOOK_HOST}`).pathname;
    } catch {
      this.refused('not-found');
      reply(res, 404, '{"error":"not found"}');
      return;
    }
    const match = PATH_RE.exec(pathname);
    if (!match || !tokenMatches(match[1] ?? '', this.deps.token())) {
      this.refused(match ? 'bad-token' : 'not-found');
      req.resume();
      reply(res, 404, '{"error":"not found"}');
      return;
    }
    if (req.method !== 'POST') {
      this.refused('method');
      req.resume();
      reply(res, 405, '{"error":"method not allowed"}', { Allow: 'POST' });
      return;
    }
    if (req.headers.origin) {
      this.refused('origin');
      req.resume();
      reply(res, 403, '{"error":"forbidden"}');
      return;
    }
    const ctype = String(req.headers['content-type'] ?? '').toLowerCase();
    if (ctype && !ctype.includes('json')) {
      this.refused('content-type');
      req.resume();
      reply(res, 415, '{"error":"expected application/json"}');
      return;
    }
    // Oversized bodies are drained (not stored), dropped and answered 200 {} once complete (an
    // error status would surface as a hook error in Claude Code); absurd sizes get the
    // connection closed instead.
    const hardLimit = this.maxBody * 8;
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > hardLimit) {
      this.refused('too-large');
      reply(res, 413, '{"error":"payload too large"}', { Connection: 'close' });
      res.on('finish', () => req.destroy());
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > hardLimit && !failed) {
        failed = true;
        this.refused('too-large');
        reply(res, 413, '{"error":"payload too large"}', { Connection: 'close' });
        req.destroy();
        return;
      }
      if (size <= this.maxBody) chunks.push(chunk);
    });
    req.on('error', () => {
      failed = true;
    });
    req.on('end', () => {
      if (failed) return;
      if (size > this.maxBody) {
        this.log(`dropped an oversized hook body (${size} bytes > ${this.maxBody})`);
        this.refused('too-large');
        reply(res, 200, '{}');
        return;
      }
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        this.refused('bad-json');
        reply(res, 400, '{"error":"invalid json"}');
        return;
      }
      // Answer first: never keep Claude Code waiting on our processing.
      reply(res, 200, '{}');
      setImmediate(() => this.process(body));
    });
  }

  private refused(reason: HookRejectReason): void {
    try {
      this.deps.stats?.rejected(reason, this.now());
    } catch {
      /* counting never breaks the server */
    }
  }

  private process(body: unknown): void {
    try {
      const at = this.now();
      const events = mapHookInput(body, at);
      if (events.length === 0) {
        this.refused('unrecognized');
        return;
      }
      this.received += 1;
      this.last = at;
      this.deps.sink.emitMany(events);
      const name = (body as Record<string, unknown>).hook_event_name;
      this.deps.onHook?.(typeof name === 'string' ? name : 'unknown', at);
      try {
        this.deps.stats?.accepted(body, at);
      } catch {
        /* counting never breaks the server */
      }
    } catch (err) {
      this.log(`failed to process hook: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
