/**
 * (WP10) Where a finished turn's deliverables may be (docs/OFFICE.md §2.4). Candidates are only
 * clues: a path becomes a delivery item only after `verifyCandidates` found it on disk, a regular
 * file modified during the turn. Three sources, nothing else:
 *
 *   1. the target of a write tool that ended successfully (Edit / Write / MultiEdit / NotebookEdit);
 *   2. document-like paths in a Bash command that ended successfully (`--out 报表.xlsx`, `> a.csv`,
 *      positional arguments, quoted literals of an inline script / heredoc);
 *   3. document-like paths in the final reply (`backticks`, [links](x.pdf), bare paths).
 *
 * Sources 2 and 3 only accept document kinds (sheet / doc / slides / image): a script mentioned in
 * a command is a tool, not a result. Nothing is expanded: no variables, no globs, no `cd`
 * tracking — a token that needs any of that is skipped rather than guessed.
 *
 * PURE TS (string work only): the registry uses it; I/O lives in ./verify.ts.
 */
import { KIND_PRIORITY, deliveryKindOf } from '@shared/delivery';

/** 1 write tool, 2 shell command, 3 final reply (lower = stronger evidence) */
export type CandidateSource = 1 | 2 | 3;

export interface DeliveryCandidate {
  /** the path as written (absolute, relative to the session cwd, or `~/…`) */
  path: string;
  source: CandidateSource;
  /** epoch ms of the evidence (tool end / turn end) */
  at: number;
}

/** at most this many candidates are verified per turn */
export const MAX_CANDIDATES = 50;
/** paths longer than this are not paths */
const MAX_PATH = 1024;

const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

/** Source 1: the file a write tool targets (whatever its type). */
export function writeToolPath(name: string, input: unknown): string | undefined {
  if (!WRITE_TOOLS.has(name) || !input || typeof input !== 'object') return undefined;
  const r = input as Record<string, unknown>;
  const p = str(r.file_path) ?? str(r.notebook_path) ?? str(r.path);
  return p && p.length <= MAX_PATH ? p : undefined;
}

/** a path whose extension names a document kind (not code / unknown) */
export function isDocumentPath(p: string): boolean {
  if (!p || p.length > MAX_PATH) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p) && !/^file:\/\//i.test(p)) return false; // URLs
  return deliveryKindOf(p) !== 'code';
}

/* ------------------------------------------------------------------ shell (source 2) */

interface ShellToken {
  /** word text with quotes removed */
  text: string;
  /** an operator (| ; & > >> < && || ( ) newline …), not a word */
  op?: boolean;
  /** the word needs expansion ($var, `cmd`, globs, braces): never a candidate */
  unsafe?: boolean;
  /** heredoc body attached to the preceding `<<` operator */
  heredoc?: string;
}

const GLOB = /[*?[\]{}]/;

/**
 * Small, conservative POSIX-ish tokenizer: quotes, backslash escapes, operators, heredocs. It
 * never expands anything; words that would need expansion are marked `unsafe`.
 */
export function tokenizeShell(cmd: string): ShellToken[] {
  const out: ShellToken[] = [];
  const pendingHeredocs: { delim: string; token: ShellToken }[] = [];
  let i = 0;
  const n = cmd.length;
  while (i < n) {
    const c = cmd[i]!;
    if (c === '\n') {
      out.push({ text: '\n', op: true });
      i++;
      // heredoc bodies start after the newline that ends their command line
      while (pendingHeredocs.length) {
        const h = pendingHeredocs.shift()!;
        const lines: string[] = [];
        while (i < n) {
          const end = cmd.indexOf('\n', i);
          const line = end < 0 ? cmd.slice(i) : cmd.slice(i, end);
          i = end < 0 ? n : end + 1;
          if (line.replace(/^\t+/, '') === h.delim) break;
          lines.push(line);
        }
        h.token.heredoc = lines.join('\n');
      }
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    if (c === '#' ) {
      // a comment runs to the end of the line
      while (i < n && cmd[i] !== '\n') i++;
      continue;
    }
    // operators
    const two = cmd.slice(i, i + 2);
    const three = cmd.slice(i, i + 3);
    if (three === '<<-' || two === '<<') {
      const opText = three === '<<-' ? '<<-' : '<<';
      i += opText.length;
      if (cmd[i] === '<') {
        // here-string <<<: the next word is a string, not a path
        i++;
        out.push({ text: '<<<', op: true });
        continue;
      }
      while (i < n && (cmd[i] === ' ' || cmd[i] === '\t')) i++;
      const word = readWord(cmd, i);
      i = word.next;
      const token: ShellToken = { text: opText, op: true };
      out.push(token);
      if (word.text) pendingHeredocs.push({ delim: word.text, token });
      continue;
    }
    if (['&&', '||', '>>', '&>', '2>', '1>', '>|'].includes(two)) {
      if ((two === '2>' || two === '1>') && cmd[i + 2] === '&') {
        // 2>&1: a redirection to a descriptor, not a file
        out.push({ text: '>&', op: true });
        i += 3;
        while (i < n && /\d|-/.test(cmd[i]!)) i++;
        continue;
      }
      out.push({ text: two === '2>' || two === '1>' || two === '&>' || two === '>|' ? '>' : two, op: true });
      i += two === '2>' || two === '1>' ? (cmd[i + 2] === '>' ? 3 : 2) : 2;
      continue;
    }
    if ('|;&<>()'.includes(c)) {
      out.push({ text: c, op: true });
      i++;
      continue;
    }
    const word = readWord(cmd, i);
    i = word.next;
    out.push({ text: word.text, ...(word.unsafe ? { unsafe: true } : {}) });
  }
  return out;
}

function readWord(cmd: string, start: number): { text: string; next: number; unsafe: boolean } {
  let i = start;
  let text = '';
  let unsafe = false;
  const n = cmd.length;
  while (i < n) {
    const c = cmd[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || '|;&<>()'.includes(c)) break;
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end < 0) {
        text += cmd.slice(i + 1);
        i = n;
        unsafe = true; // unbalanced
        break;
      }
      text += cmd.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n && cmd[j] !== '"') {
        if (cmd[j] === '\\' && j + 1 < n) {
          text += cmd[j + 1];
          j += 2;
          continue;
        }
        if (cmd[j] === '$' || cmd[j] === '`') unsafe = true;
        text += cmd[j];
        j++;
      }
      if (j >= n) unsafe = true;
      i = j + 1;
      continue;
    }
    if (c === '\\' && i + 1 < n) {
      text += cmd[i + 1];
      i += 2;
      continue;
    }
    if (c === '$' || c === '`' || GLOB.test(c)) unsafe = true;
    if (c === '~' && i === start && cmd[i + 1] !== '/' && i + 1 < n && cmd[i + 1] !== ' ') unsafe = true; // ~user
    text += c;
    i++;
  }
  return { text, next: i, unsafe };
}

/** quoted string literals in script text (`'out.xlsx'`, `"报表.csv"`) */
function quotedLiterals(code: string): string[] {
  const out: string[] = [];
  const re = /(['"])((?:(?!\1)[^\n\\]|\\.){1,512})\1/g;
  for (let m = re.exec(code); m; m = re.exec(code)) out.push(m[2]!);
  return out;
}

/** inline-script flags whose next argument is code, not a path */
const CODE_FLAGS = new Set(['-c', '-e', '--eval', '-p', '--print', '-command', '-Command']);

/**
 * Source 2: document-like paths in a shell command. Recognised: redirection targets (`> a.csv`,
 * `>> log.md`), option values (`--out x.xlsx`, `--out=x.xlsx`, `-o x.pdf`), positional
 * arguments, and string literals inside an inline script (`python -c "…"`) or a heredoc body.
 * Skipped: anything needing expansion ($VAR, globs, `~user`), URLs, code / unknown extensions.
 */
export function shellCommandPaths(command: string): string[] {
  if (typeof command !== 'string' || !command.trim()) return [];
  const cmd = command.length > 20_000 ? command.slice(0, 20_000) : command;
  const found: string[] = [];
  const add = (p: string): void => {
    const t = p.trim();
    if (t && !GLOB.test(t) && !t.includes('$') && isDocumentPath(t) && !found.includes(t)) found.push(t);
  };
  const tokens = tokenizeShell(cmd);
  for (let k = 0; k < tokens.length; k++) {
    const tk = tokens[k]!;
    if (tk.op) {
      if (tk.heredoc) for (const lit of quotedLiterals(tk.heredoc)) add(lit);
      continue;
    }
    const prev = tokens[k - 1];
    if (prev && !prev.op && CODE_FLAGS.has(prev.text)) {
      // `python -c "<code>"`: paths only as string literals inside the code
      for (const lit of quotedLiterals(tk.text)) add(lit);
      continue;
    }
    if (prev && prev.op && prev.text === '<<<') continue;
    if (tk.unsafe) continue;
    let word = tk.text;
    if (word.startsWith('-')) {
      const eq = word.indexOf('=');
      if (eq < 0) continue; // a flag; its value (if any) is the next word
      word = word.slice(eq + 1);
    } else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      word = word.slice(word.indexOf('=') + 1); // OUT=report.xlsx python gen.py
    }
    add(word);
  }
  return found;
}

/* ------------------------------------------------------------------ reply (source 3) */

/** separators that end a bare path in prose (ASCII + CJK punctuation) */
const BARE_STOP = '\\s`\'"<>()\\[\\]{}|*,;，。；：！？、“”‘’（）【】《》「」『』';
const BARE_RE = new RegExp(`[^${BARE_STOP}]+`, 'gu');
const CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/u;

/** `report.md:12` / `report.md:12:3` → `report.md`; trailing sentence punctuation dropped */
function cleanMention(s: string): string {
  let t = s.trim();
  t = t.replace(/^file:\/\//i, '');
  t = t.replace(/[.:!?]+$/u, '');
  t = t.replace(/:\d+(?::\d+)?$/u, '');
  try {
    if (/%[0-9a-f]{2}/i.test(t)) t = decodeURIComponent(t);
  } catch {
    /* keep as is */
  }
  return t;
}

/**
 * Bare file names glued to Chinese prose ("已生成报表.xlsx") have no separator before them: try
 * the suffixes that start after a CJK character as well (each is only a clue; verification
 * decides). Paths with a directory part start at their first path character instead.
 */
function bareVariants(run: string): string[] {
  const t = cleanMention(run);
  if (!t) return [];
  const out = [t];
  const slash = t.search(/(?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|[\\/])/u);
  if (slash > 0 && CJK.test(t.slice(0, slash))) {
    out.push(t.slice(slash));
    return out;
  }
  if (slash < 0) {
    let added = 0;
    for (let i = 1; i < t.length && added < 6; i++) {
      if (CJK.test(t[i - 1]!)) {
        out.push(t.slice(i));
        added++;
      }
    }
  }
  return out;
}

/**
 * Source 3: document-like paths mentioned in the final reply: inline code (`a/b.xlsx`), link
 * targets ([报表](out/报表.xlsx)) and bare paths. http(s) links are not files.
 */
export function replyPaths(text: string): string[] {
  if (typeof text !== 'string' || !text) return [];
  const t = text.length > 20_000 ? text.slice(0, 20_000) : text;
  const found: string[] = [];
  const add = (p: string): void => {
    const c = cleanMention(p);
    if (c && isDocumentPath(c) && !found.includes(c)) found.push(c);
  };
  // fenced code blocks are scripts / output, not mentions of results
  const prose = t.replace(/```[\s\S]*?```/g, ' ');
  for (const m of prose.matchAll(/\[[^\]\n]*\]\(\s*<?([^)\s>]+(?: [^)\s>]+)*)>?\s*\)/g)) add(m[1]!);
  for (const m of prose.matchAll(/`([^`\n]{1,1024})`/g)) add(m[1]!);
  const bare = prose.replace(/\[[^\]\n]*\]\([^)\n]*\)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  for (const m of bare.matchAll(BARE_RE)) {
    const run = m[0];
    if (!/\.[A-Za-z0-9]{1,8}[.:!?]*$/u.test(run) && !/\.[A-Za-z0-9]{1,8}:\d+/u.test(run)) continue;
    for (const v of bareVariants(run)) add(v);
  }
  return found;
}

/* ------------------------------------------------------------------ collection */

/**
 * Merge the three sources into at most `MAX_CANDIDATES` candidates; the same path (as written)
 * once, with its strongest source. Trimming keeps document kinds first (sheet > doc > slides >
 * image > code: only they can change what the delivery is), then the strongest source, then the
 * newest — 50 edited source files never crowd out the workbook a script generated.
 */
export function collectCandidates(lists: readonly DeliveryCandidate[][], max = MAX_CANDIDATES): DeliveryCandidate[] {
  const best = new Map<string, DeliveryCandidate>();
  for (const list of lists) {
    for (const c of list) {
      if (!c.path) continue;
      const prev = best.get(c.path);
      if (!prev || c.source < prev.source || (c.source === prev.source && c.at > prev.at)) best.set(c.path, c);
    }
  }
  const rank = (c: DeliveryCandidate): number => {
    const i = KIND_PRIORITY.indexOf(deliveryKindOf(c.path));
    return i < 0 ? KIND_PRIORITY.length : i;
  };
  return [...best.values()].sort((a, b) => rank(a) - rank(b) || a.source - b.source || b.at - a.at).slice(0, max);
}
