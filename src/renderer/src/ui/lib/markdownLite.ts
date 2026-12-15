/**
 * Markdown-lite parser for agent-provided text: paragraphs, headings (rendered as strong
 * lines), ``` fenced blocks ```, `inline code`, **bold**, *italic*, bullet / numbered lists
 * and > quotes. Produces a tiny AST that the React renderer turns into elements — text is
 * never interpreted as HTML (React escapes every string).
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: Inline[] }
  | { type: 'italic'; children: Inline[] };

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: Inline[][] }
  | { type: 'quote'; children: Inline[] };

function pushText(out: Inline[], text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') last.text += text;
  else out.push({ type: 'text', text });
}

/** Parse inline markup. Unclosed markers are kept as literal text. */
export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        out.push({ type: 'code', text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    } else if (ch === '*' && src[i + 1] === '*' && depth < 3) {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        out.push({ type: 'bold', children: parseInline(src.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    } else if ((ch === '*' || ch === '_') && depth < 3) {
      // *italic* / _italic_: opener followed by non-space, closer preceded by non-space;
      // `_` only at word boundaries so snake_case identifiers stay intact
      const next = src[i + 1];
      const prev = i > 0 ? src[i - 1] : ' ';
      const wordBoundary = ch === '*' || !/[A-Za-z0-9]/.test(prev ?? ' ');
      if (next && next !== ' ' && next !== ch && wordBoundary) {
        let end = src.indexOf(ch, i + 1);
        while (end > 0 && (src[end - 1] === ' ' || (ch === '_' && /[A-Za-z0-9]/.test(src[end + 1] ?? '')))) {
          end = src.indexOf(ch, end + 1);
        }
        if (end > i + 1) {
          out.push({ type: 'italic', children: parseInline(src.slice(i + 1, end), depth + 1) });
          i = end + 1;
          continue;
        }
      }
    }
    // plain run up to the next potential marker
    let j = i + 1;
    while (j < src.length && src[j] !== '`' && src[j] !== '*' && src[j] !== '_') j++;
    pushText(out, src.slice(i, j));
    i = j;
  }
  return out;
}

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s{0,3}[-*+•]\s+(.*)$/;
const ORDERED = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; start: number; items: string[] } | null = null;
  let quote: string[] = [];

  const flushPara = (): void => {
    if (para.length) blocks.push({ type: 'paragraph', children: parseInline(para.join('\n')) });
    para = [];
  };
  const flushList = (): void => {
    if (list) blocks.push({ type: 'list', ordered: list.ordered, start: list.start, items: list.items.map((s) => parseInline(s)) });
    list = null;
  };
  const flushQuote = (): void => {
    if (quote.length) blocks.push({ type: 'quote', children: parseInline(quote.join('\n')) });
    quote = [];
  };
  const flushAll = (): void => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const fence = FENCE.exec(line);
    if (fence) {
      flushAll();
      const marker = fence[1] ?? '```';
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith(marker)) {
        body.push(lines[i] ?? '');
        i++;
      }
      blocks.push({ type: 'code', lang: fence[2] ?? '', text: body.join('\n') });
      continue;
    }
    if (line.trim() === '') {
      flushAll();
      continue;
    }
    if (HR.test(line)) {
      flushAll();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushAll();
      blocks.push({ type: 'heading', level: heading[1]?.length ?? 1, children: parseInline(heading[2] ?? '') });
      continue;
    }
    const bullet = BULLET.exec(line);
    const ordered = bullet ? null : ORDERED.exec(line);
    if (bullet || ordered) {
      flushPara();
      flushQuote();
      const isOrdered = !!ordered;
      const text = (bullet ? bullet[1] : ordered?.[2]) ?? '';
      if (!list || list.ordered !== isOrdered) {
        flushList();
        list = { ordered: isOrdered, start: ordered ? Number(ordered[1]) || 1 : 1, items: [] };
      }
      list.items.push(text);
      continue;
    }
    const q = QUOTE.exec(line);
    if (q) {
      flushPara();
      flushList();
      quote.push(q[1] ?? '');
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      // continuation of the last list item
      const items: string[] = list.items;
      items[items.length - 1] = `${items[items.length - 1] ?? ''} ${line.trim()}`;
      continue;
    }
    flushList();
    flushQuote();
    para.push(line);
  }
  flushAll();
  return blocks;
}

/** Plain text of inline nodes (for previews / tests). */
export function inlineText(nodes: Inline[]): string {
  return nodes.map((n) => (n.type === 'text' || n.type === 'code' ? n.text : inlineText(n.children))).join('');
}
