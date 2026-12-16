/**
 * Main-process errors arrive as rejected promises whose message starts with a code
 * (`CLI_NOT_FOUND: …`). Known codes map to friendly localized messages.
 */
import type { Locale } from '@shared/types';
import { translate, type MessageKey } from '../../i18n';

export const KNOWN_ERROR_CODES = [
  'CLI_NOT_FOUND',
  'SDK_LOAD_FAILED',
  'CWD_INVALID',
  'NOT_FOUND',
  'NOT_OFFICE_AGENT',
  'BUSY',
  'CLI_TOO_OLD'
] as const;

export type ErrorCode = (typeof KNOWN_ERROR_CODES)[number];

const CODE_RE = /^\s*(?:Error:\s*)?([A-Z][A-Z0-9_]{2,}):\s*([\s\S]*)$/;

/** Electron wraps a main-process rejection: "Error invoking remote method 'x': Error: CODE: …". */
const INVOKE_PREFIX_RE = /^\s*Error invoking remote method '[^']*':\s*(?:Error:\s*)?/;

export function parseError(err: unknown): { code: string | null; detail: string } {
  const raw = (err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '')).replace(INVOKE_PREFIX_RE, '');
  const m = CODE_RE.exec(raw);
  if (m) return { code: m[1] ?? null, detail: (m[2] ?? '').trim() };
  return { code: null, detail: raw.trim() };
}

export function isKnownCode(code: string | null): code is ErrorCode {
  return code !== null && (KNOWN_ERROR_CODES as readonly string[]).includes(code);
}

/** Oldest Claude Code that gets precise mode (main: hooks/installer.ts MIN_HOOKS_CLI_VERSION). */
export const MIN_HOOKS_CLI_VERSION = '2.1.75';

/** Friendly localized message for any rejection (`CLI_TOO_OLD:2.1.75` → the version in the text). */
/** (WP12) the staff record's own refusals ('staff:…', lower case, so not caught by CODE_RE) */
const STAFF_ERRORS: Record<string, MessageKey> = {
  'staff:unavailable': 'error.staffUnavailable',
  'staff:demo-area': 'error.staffDemoArea',
  'staff:name-taken': 'pf.nameTaken'
};

export function localizeError(err: unknown, locale: Locale): string {
  const { code, detail } = parseError(err);
  for (const [k, key] of Object.entries(STAFF_ERRORS)) if (detail.includes(k)) return translate(locale, key);
  if (isKnownCode(code)) return translate(locale, `error.${code}` as MessageKey, { version: detail || MIN_HOOKS_CLI_VERSION });
  return translate(locale, 'error.generic', { message: detail || translate(locale, 'common.unknown') });
}

/**
 * (WP12) Saving a profile or a wardrobe: a taken name gets its own short line; everything else
 * goes through `localizeError` (known codes friendly, never Electron's "Error invoking remote method").
 */
export function localizeStaffError(err: unknown, locale: Locale): string {
  return localizeError(err, locale);
}
