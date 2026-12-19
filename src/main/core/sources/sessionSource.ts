/**
 * The seam between the state core and the tool whose sessions it mirrors (docs/DESIGN.md §5.4).
 *
 * A `SessionSource` finds that tool's sessions (where its records live, which hook names it
 * fires, which field says who typed a prompt) and turns them into `NormalizedEvent`s; the state
 * core consumes those events only. What the core still has to know about the tool — the meaning
 * of a few tool names and permission modes — comes from the source's `SourceDialect`, so no tool
 * name is spelled inside the state machine. Structure only: one source exists today.
 */
import type { EventSink } from '../../contracts';

/** How a guessed permission wait applies under a session's permission mode. */
export type PermissionPolicy =
  /** the tool never stops for permission in this mode: no guessed wait */
  | 'never'
  /** writing tools run without asking in this mode; others may ask */
  | 'notEdits'
  /** something decides before the person is asked (a classifier): guess only after a longer silence */
  | 'slow'
  /** any call that may need permission may be waiting for it */
  | 'normal';

/** The words of the source's tools the state machine needs (docs/STATE-TABLE.md rows tool.ask, permission.guess). */
export interface SourceDialect {
  /** a call that writes one file (an edit; its target is a delivery candidate) */
  isEditTool(name: string): boolean;
  /** a call that hands part of the work to a helper (a subagent is linked to it) */
  isDelegationTool(name: string): boolean;
  /** a call that asks the person a question and blocks until it is answered (a certain wait) */
  isQuestionTool(name: string): boolean;
  /** a call that may stop and wait for the person's permission */
  mayAskPermission(name: string): boolean;
  /** what a permission mode reported by the session means for guessed waits */
  permissionPolicy(mode: string | undefined): PermissionPolicy;
}

/** One kind of session the office can see. */
export interface SessionSource {
  /** internal identifier (logs, diagnostics); never shown in the windows */
  readonly id: string;
  readonly dialect: SourceDialect;
  /** where the normalized events go (the state core's intake) */
  readonly sink: EventSink;
  /** find the sessions and replay their recent history (events marked `historical`), then follow them */
  start(): Promise<void>;
  stop(): Promise<void>;
  /** how far back history is replayed, and how long a quiet session is still followed closely */
  setWindows(w: { historyHours?: number; activeWindowMinutes?: number }): void;
}
