/**
 * (v0.3.0) The one redaction step every line of the local log file goes through (./log.ts).
 * Pure, no Electron or fs imports (unit-tested with adversarial inputs in
 * tests/unit/diagnostics/logRedact.test.ts).
 *
 * The log is for whoever helps the user find a fault; it may be pasted into a public issue. So a
 * line keeps the time, level, event type and an error's name / short message, and loses:
 *   - the home directory (→ `~`) and every other absolute path (→ `…/<last segment>`, `~/…/<last
 *     segment>` under a home directory, any user's): no user names, no project trees;
 *   - the user name and the computer name wherever they still appear (→ `<user>`, `<host>`);
 *   - URL paths and queries (→ `https://host/…`), e-mail addresses, session ids (UUIDs → first 8
 *     characters), tokens and other long random strings (→ `***`);
 *   - quoted text that is not a short single token (→ `"…"`): error messages that quote input
 *     (a JSON parse error quotes the text it could not parse) never carry that text;
 *   - line breaks and control characters (one line per entry), and anything past MAX_TEXT chars.
 */
import { redactSecrets } from '../shell/updateLogic';

export interface RedactContext {
  /** the user's home directory (`os.homedir()`) */
  home?: string;
  /** the user's login name (`os.userInfo().username`) */
  user?: string;
  /** the computer's name (`os.hostname()`) */
  host?: string;
}

/** a redacted text never exceeds this many characters */
export const MAX_TEXT = 240;
/** names shorter than this are not searched for (they would match ordinary words) */
const MIN_NAME = 3;
/** the last segment of a shortened path is clipped to this many characters */
const MAX_SEGMENT = 40;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `C:\Users\x\a` → `C:/Users/x/a` (comparisons and segment splits work on one separator) */
function slashes(p: string): string {
  return p.replace(/\\/g, '/');
}

function clipSegment(seg: string): string {
  return seg.length > MAX_SEGMENT ? seg.slice(0, MAX_SEGMENT - 1) + '…' : seg;
}

/**
 * Some user's home directory at the start of an absolute path (`/home/<name>`, `/Users/<name>`,
 * `/root`, `X:/Users/<name>`, `/var/home/<name>`): the rest of the path after it, or null.
 */
function afterAnyHome(p: string): string | null {
  const m = /^(?:[A-Za-z]:)?\/(?:(?:var\/)?home|Users|users)\/[^/]+(\/.*)?$/.exec(p) ?? /^\/root(\/.*)?$/.exec(p);
  return m ? (m[1] ?? '') : null;
}

/** One absolute path → its short form (see the file comment). */
export function shortenPath(path: string, ctx: RedactContext = {}): string {
  let p = slashes(path).replace(/\/+$/, '');
  const home = ctx.home ? slashes(ctx.home).replace(/\/+$/, '') : '';
  let underHome = false;
  if (p === '~' || p.startsWith('~/')) {
    underHome = true;
    p = p.slice(1);
  } else if (home && (p === home || p.toLowerCase().startsWith(home.toLowerCase() + '/'))) {
    underHome = true;
    p = p.slice(home.length);
  } else {
    const rest = afterAnyHome(p);
    if (rest !== null) {
      underHome = true;
      p = rest;
    }
  }
  const segments = p.split('/').filter((s) => s.length > 0 && !/^[A-Za-z]:$/.test(s));
  const last = segments[segments.length - 1];
  if (underHome) return last === undefined ? '~' : `~/…/${clipSegment(last)}`;
  return last === undefined ? '/' : `…/${clipSegment(last)}`;
}

const URL_RE = String.raw`\b[a-zA-Z][a-zA-Z0-9+.-]{1,15}:\/\/[^\s'"<>()\[\]{},]*`;
/** characters that end a path (besides whitespace) */
const STOP = String.raw`'"<>|,;()\[\]{}`;
/**
 * Spaces inside a path: between two path characters, when the words after them (spaces apart)
 * run into another separator (`Mobile Documents/…`, `OneDrive - Contoso Ltd\…`,
 * `Client Work\repo`). So every folder of a path with spaces is part of the match, while the
 * last segment stops at its first space (`…/settings.json: EPERM`). Words after a path that run
 * into a slash further on (`/a/b to c/d`) are taken in as well: more is cut, never less.
 */
const JOIN = String.raw`(?<=[^\s${STOP}]) +(?=[^\s${STOP}\\/]+(?: +[^\s${STOP}\\/]+)*[\\/])`;
/** one character of a path: a path character, or a space as above */
const PC = String.raw`(?:[^\s${STOP}]|${JOIN})`;
/** the same within a UNC segment (backslash is the separator there) */
const UC = String.raw`(?:[^\s${STOP}\\]|${JOIN})`;
const WIN_PATH_RE = String.raw`(?<![\w])[A-Za-z]:[\\/]${PC}*`;
const UNC_RE = String.raw`\\\\${UC}+(?:\\${UC}*)*`;
const POSIX_PATH_RE = String.raw`(?<![\w.~/:…-])\/${PC}+`;
const TILDE_PATH_RE = String.raw`(?<![\w])~(?:[\\/]${PC}*)?`;
const PATHS = new RegExp(`(${URL_RE})|(${WIN_PATH_RE})|(${UNC_RE})|(${TILDE_PATH_RE})|(${POSIX_PATH_RE})`, 'g');

function shortenUrl(url: string, ctx: RedactContext): string {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)(.*)$/.exec(url);
  if (!m) return '…';
  const scheme = m[1]!.toLowerCase();
  if (scheme === 'file') {
    // `file://~/…`: the home directory was already replaced by `~`
    let p = (m[2] === '~' ? '~' : '') + (m[3] ?? '');
    try {
      p = decodeURIComponent(p);
    } catch {
      /* keep it encoded */
    }
    return `file://${shortenPath(p.replace(/[?#].*$/, '') || '/', ctx)}`;
  }
  // the host is kept without user info (user:password@host); the path and query go
  const host = (m[2] ?? '').replace(/^.*@/, '');
  const rest = m[3] ?? '';
  return `${scheme}://${host}${rest && rest !== '/' ? '/…' : ''}`;
}

/** short single tokens may stay quoted ('h', "EACCES", '…/settings.json'); anything else is dropped */
const SAFE_QUOTED = /^[\w.~…/<>:+-]{0,48}$/;

/** The redaction (see the file comment). Any input; always one line of at most MAX_TEXT chars. */
export function redactLogText(input: unknown, ctx: RedactContext = {}): string {
  let s = typeof input === 'string' ? input : String(input);
  // one line: no line breaks, no control characters (a forged second log line is impossible)
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  // a very long input is cut before the work below (the result is clipped again at the end)
  if (s.length > MAX_TEXT * 8) s = s.slice(0, MAX_TEXT * 8);
  s = redactSecrets(s);
  // the home directory, also written with the other separator, before paths are recognised
  if (ctx.home && ctx.home.length >= MIN_NAME) {
    const home = ctx.home.replace(/[\\/]+$/, '');
    const variants = [...new Set([home, slashes(home), home.replace(/\//g, '\\')])];
    for (const v of variants) s = s.replace(new RegExp(`${escapeRe(v)}(?=$|[\\\\/\\s'"<>|,;:()\\[\\]{}])`, 'gi'), '~');
  }
  s = s.replace(PATHS, (whole, url: string | undefined) => (url ? shortenUrl(url, ctx) : shortenPath(whole, ctx)));
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
  // session ids and other UUIDs: the first 8 characters say which one, not more
  s = s.replace(/\b([0-9a-fA-F]{8})-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, '$1…');
  s = s.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***');
  // long random strings (tokens, keys, hashes): letters AND digits, 24 or more
  s = s.replace(/[A-Za-z0-9_+/=-]{24,}/g, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '***' : m));
  for (const [name, mark] of [
    [ctx.user, '<user>'],
    [ctx.host, '<host>'],
    [ctx.host?.split('.')[0], '<host>']
  ] as const) {
    if (name && name.length >= MIN_NAME) s = s.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRe(name)}(?![A-Za-z0-9])`, 'gi'), mark);
  }
  s = s.replace(/"([^"]*)"|'([^']*)'|`([^`]*)`/g, (whole, d: string | undefined, q: string | undefined, b: string | undefined) => {
    const inner = d ?? q ?? b ?? '';
    const mark = whole[0]!;
    return SAFE_QUOTED.test(inner) ? whole : `${mark}…${mark}`;
  });
  // an unpaired quote: what follows it is quoted text that was cut off (single quotes are also
  // apostrophes, so only " and ` count)
  for (const mark of ['"', '`']) {
    if ((s.split(mark).length - 1) % 2 === 0) continue;
    const at = s.lastIndexOf(mark);
    if (!SAFE_QUOTED.test(s.slice(at + 1))) s = `${s.slice(0, at + 1)}…`;
  }
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1) + '…' : s;
}

/** The short form of an error for the log: its name (and code), plus the redacted first line of its message. */
export function redactError(err: unknown, ctx: RedactContext = {}): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    const name = /^[A-Za-z][\w]{0,40}$/.test(err.name) ? err.name : 'Error';
    const head = typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? `${name} ${code}` : name;
    const first = (err.message ?? '').split('\n')[0] ?? '';
    return first ? `${head}: ${redactLogText(first, ctx)}` : head;
  }
  if (typeof err === 'string') return redactLogText(err.split('\n')[0] ?? '', ctx);
  if (err === null || err === undefined) return String(err);
  if (typeof err === 'number' || typeof err === 'boolean') return String(err);
  // a plain object can hold anything (an event, a parsed line): only its kind is logged
  return `[${typeof err}]`;
}
