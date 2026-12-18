/**
 * The board's read-only strip (docs/BOARD.md §5): three groups — needs you, working, just finished.
 * No buttons, links or focusable elements; never animated; the clock ticks once a minute.
 */
import { useMemo } from 'react';
import type { StaffDirectory } from '@shared/staff';
import type { AgentId, AgentSnapshot, FeedItem, Locale } from '@shared/types';
import { makeT, type MessageKey } from '../../i18n';
import { useNow } from '../hooks';
import type { LayoutRect, StripMode } from './layout';
import { buildStrip, rowsThatFit, type StripGroup, type StripGroupKey } from './strip';

/**
 * CSS px; must match board.css. `chrome`: a group's borders and bottom padding. The overlay strip
 * (16:9 displays, over the office's bottom edge) has one-line rows: tag, name, project, time.
 */
export const STRIP_METRICS: Record<StripMode, { pad: number; header: number; row: number; chrome: number }> = {
  bottom: { pad: 14, header: 30, row: 52, chrome: 8 },
  right: { pad: 14, header: 30, row: 52, chrome: 8 },
  overlay: { pad: 6, header: 26, row: 25, chrome: 8 }
};

const TITLE: Record<StripGroupKey, MessageKey> = { needs: 'board.needs', busy: 'board.busy', done: 'board.done' };

export interface BoardStripProps {
  rect: LayoutRect & { mode: StripMode };
  agents: Record<AgentId, AgentSnapshot>;
  feed: readonly FeedItem[];
  staff: StaffDirectory | null;
  locale: Locale;
}

function Group({ g, locale }: { g: StripGroup; locale: Locale }): React.JSX.Element {
  const t = makeT(locale);
  return (
    <section className={`ao-board-group g-${g.key}`} data-group={g.key}>
      <h2 className="ao-board-group-title">
        <span>{t(TITLE[g.key])}</span>
        {g.more > 0 ? <span className="ao-board-more">{t('board.more', { n: g.more })}</span> : null}
      </h2>
      {g.rows.length === 0 ? <div className="ao-board-none">{t('board.none')}</div> : null}
      {g.rows.map((r) => (
        <div key={r.id} className={`ao-board-row tone-${r.tone}`} data-tone={r.tone} data-demo={r.demo ? 'true' : undefined}>
          <div className="ao-board-row-head">
            <span className="ao-board-dot" aria-hidden="true" />
            {r.tag ? <span className="ao-board-tag">{r.tag}</span> : null}
            {r.demo ? (
              <span className="ao-board-demo" data-testid="board-row-demo">
                {t('wdg.demo')}
              </span>
            ) : null}
            <span className="ao-board-name">{r.name}</span>
            {r.dept ? <span className="ao-board-dept">{r.dept}</span> : null}
            <span className="ao-board-time">{r.time}</span>
          </div>
          <div className="ao-board-line">{r.line}</div>
        </div>
      ))}
    </section>
  );
}

export function BoardStrip({ rect, agents, feed, staff, locale }: BoardStripProps): React.JSX.Element {
  const now = useNow(60_000);
  // bottom / overlay: the groups side by side; right: stacked, sharing the height
  const m = STRIP_METRICS[rect.mode];
  const inner = rect.h - m.pad * 2;
  const perGroup = rect.mode === 'right' ? (inner - m.pad * 2) / 3 : inner;
  const maxRows = rowsThatFit(perGroup - m.chrome, m.header, m.row);
  const model = useMemo(() => buildStrip({ agents, feed, staff, now, locale, maxRows }), [agents, feed, staff, now, locale, maxRows]);
  const style = { left: rect.x, top: rect.y, width: rect.w, height: rect.h };
  return (
    <div className={`ao-board-strip mode-${rect.mode}`} style={style} data-testid="board-strip" data-mode={rect.mode}>
      {model.empty ? (
        <div className="ao-board-empty">{makeT(locale)('board.empty')}</div>
      ) : (
        model.groups.map((g) => <Group key={g.key} g={g} locale={locale} />)
      )}
    </div>
  );
}
