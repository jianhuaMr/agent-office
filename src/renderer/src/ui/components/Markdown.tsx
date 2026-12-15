/**
 * Safe renderer for markdown-lite ASTs: every string becomes a React text node (escaped);
 * no `dangerouslySetInnerHTML`, no links, no images.
 */
import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { parseMarkdown, type Block, type Inline } from '../lib/markdownLite';

function renderText(text: string, key: string): ReactNode {
  if (!text.includes('\n')) return text;
  const parts = text.split('\n');
  return (
    <Fragment key={key}>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 ? <br /> : null}
          {p}
        </Fragment>
      ))}
    </Fragment>
  );
}

function renderInline(nodes: Inline[], prefix = 'i'): ReactNode[] {
  return nodes.map((n, i) => {
    const key = `${prefix}${i}`;
    switch (n.type) {
      case 'text':
        return <Fragment key={key}>{renderText(n.text, key)}</Fragment>;
      case 'code':
        return <code key={key}>{n.text}</code>;
      case 'bold':
        return <strong key={key}>{renderInline(n.children, `${key}-`)}</strong>;
      case 'italic':
        return <em key={key}>{renderInline(n.children, `${key}-`)}</em>;
    }
  });
}

function renderBlock(b: Block, i: number): ReactNode {
  switch (b.type) {
    case 'paragraph':
      return <p key={i}>{renderInline(b.children)}</p>;
    case 'heading':
      return (
        <p key={i} className={`md-h md-h${Math.min(3, b.level)}`}>
          {renderInline(b.children)}
        </p>
      );
    case 'code':
      return (
        <pre key={i} data-lang={b.lang || undefined}>
          <code>{b.text}</code>
        </pre>
      );
    case 'list': {
      const items = b.items.map((it, j) => <li key={j}>{renderInline(it)}</li>);
      return b.ordered ? (
        <ol key={i} start={b.start !== 1 ? b.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={i}>{items}</ul>
      );
    }
    case 'quote':
      return <blockquote key={i}>{renderInline(b.children)}</blockquote>;
  }
}

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }): React.JSX.Element {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <div className={`ao-md${className ? ` ${className}` : ''}`}>{blocks.map(renderBlock)}</div>;
});
