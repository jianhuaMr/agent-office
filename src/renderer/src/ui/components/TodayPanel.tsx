/**
 * (v0.3.0) 【今天】 in the side panel while nobody is selected: today's moments between the
 * person and the colleagues, newest first, and yesterday's folded away (ui/lib/today.ts). Only
 * to look at: a line names a colleague and selecting it shows them, but nothing needs a click.
 * The record is read through `collabView` (in buildToday), never interpreted here.
 */
import { useMemo } from 'react';
import { officeActions, useOffice } from '../../store/store';
import { useNow, useT } from '../hooks';
import { buildToday, type TodayRow } from '../lib/today';

export function TodayPanel(): React.JSX.Element {
  const t = useT();
  const collab = useOffice((s) => s.collab);
  const agents = useOffice((s) => s.agents);
  const locale = useOffice((s) => s.locale);
  const now = useNow(60_000); // the day turns over; times are minutes
  const list = useMemo(() => buildToday(collab ?? undefined, now, agents, locale), [collab, agents, locale, now]);

  return (
    <section className="ao-today" aria-label={t('today.title')} data-testid="today">
      <h3 className="ao-today-title">{t('today.title')}</h3>
      {list.today.length > 0 ? (
        <Rows rows={list.today} testId="today-rows" />
      ) : (
        <p className="ao-today-empty" data-testid="today-empty">
          {t('today.empty')}
        </p>
      )}
      {list.yesterday.length > 0 ? (
        <details className="ao-today-yesterday" data-testid="today-yesterday">
          <summary>{t('today.yesterday')}</summary>
          <Rows rows={list.yesterday} testId="today-yesterday-rows" />
        </details>
      ) : null}
    </section>
  );
}

function Rows({ rows, testId }: { rows: TodayRow[]; testId: string }): React.JSX.Element {
  const t = useT();
  const agents = useOffice((s) => s.agents);
  return (
    <ol className="ao-today-rows" data-testid={testId}>
      {rows.map((r) => {
        const agent = r.agentId ? agents[r.agentId] : undefined;
        const body = (
          <>
            <time className="ao-today-time" dateTime={new Date(r.at).toISOString()}>
              {r.time}
            </time>
            <span className="ao-today-text">{r.text}</span>
          </>
        );
        return (
          <li key={r.id} className={`ao-today-row${r.demo ? ' is-demo' : ''}`} data-moment={r.id}>
            {agent ? (
              <button type="button" className="ao-today-btn" title={t('today.select', { name: agent.displayName })} onClick={() => officeActions().select(agent.id)}>
                {body}
              </button>
            ) : (
              <div className="ao-today-btn is-static">{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
