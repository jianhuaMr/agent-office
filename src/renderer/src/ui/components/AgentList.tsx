/** Agent list: search, department groups (collapsible, counts), subagents nested, offline group. */
import { memo, useEffect, useMemo, useRef } from 'react';
import type { AgentSnapshot, Locale } from '@shared/types';
import { agentPhrase } from '../../i18n/agentText';
import { formatRelativeTime } from '../../i18n/format';
import { buildGroups, toneLabel, toneOf, type ListGroup } from '../../store/selectors';
import { officeActions, officeStore, useOffice } from '../../store/store';
import { useNow, useT } from '../hooks';
import { AgentAvatar, OriginBadge, StatusDot } from './common';
import { Icon } from './Icon';
import { THEME_COLOR, THEME_ICON } from '../lib/themes';

export function AgentList({ compact }: { compact: boolean }): React.JSX.Element {
  const t = useT();
  const agents = useOffice((s) => s.agents);
  const order = useOffice((s) => s.order);
  const locale = useOffice((s) => s.locale);
  const search = useOffice((s) => s.ui.search);
  const collapsed = useOffice((s) => s.ui.collapsedGroups);
  const selectedId = useOffice((s) => s.selectedId);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const staff = useOffice((s) => s.staff);
  const groups = useMemo(() => buildGroups(agents, order, search, locale, staff), [agents, order, search, locale, staff]);
  const total = order.length;
  // (v0.2.1) a search never leaves the person receiving instructions in doubt: a single match is
  // selected, and a selection the search hides is named above the results
  const shownIds = useMemo(() => groups.flatMap((g) => g.rows.map((r) => r.agent.id)), [groups]);
  const onlyMatch = search.trim() && shownIds.length === 1 ? shownIds[0] : undefined;
  useEffect(() => {
    if (onlyMatch && onlyMatch !== officeStore.getState().selectedId) officeActions().select(onlyMatch);
  }, [onlyMatch]);
  const hiddenSelected = search.trim() && selectedId && !shownIds.includes(selectedId) ? agents[selectedId] : undefined;

  // keep the selected row visible (selection may come from the office, a toast or the tray)
  useEffect(() => {
    if (!selectedId) return;
    const raf = requestAnimationFrame(() => {
      const box = scrollRef.current;
      const row = box?.querySelector<HTMLElement>(`[data-agent-id="${CSS.escape(selectedId)}"]`);
      if (!box || !row) return;
      const b = box.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      const stickyHead = 32; // group headers stick to the top
      if (r.top < b.top + stickyHead) box.scrollTop += r.top - b.top - stickyHead;
      else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 4;
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedId, compact]);

  return (
    <div className={`ao-list${compact ? ' is-compact' : ''}`} data-testid="agent-list">
      <div className="ao-list-head">
        <div className="ao-search">
          <Icon name="search" size={14} />
          <input
            ref={inputRef}
            id="ao-agent-search"
            type="search"
            value={search}
            placeholder={t('list.search')}
            aria-label={t('list.search')}
            onChange={(e) => officeActions().setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                if (search) officeActions().setSearch('');
                else inputRef.current?.blur();
              }
            }}
          />
          {search ? (
            <button type="button" className="ao-search-clear" onClick={() => officeActions().setSearch('')} aria-label={t('list.clearSearch')}>
              <Icon name="close" size={7} />
            </button>
          ) : (
            <kbd>/</kbd>
          )}
        </div>
      </div>

      {hiddenSelected ? (
        <div className="ao-list-hidden-sel" data-testid="list-hidden-selection" role="status">
          <Icon name="info" size={14} />
          <span>{t('list.hiddenSelection', { name: hiddenSelected.displayName })}</span>
          <button type="button" className="ao-link-btn" onClick={() => officeActions().setSearch('')}>
            {t('list.clearSearch')}
          </button>
        </div>
      ) : null}
      <div className="ao-list-scroll" ref={scrollRef}>
        {groups.length === 0 ? (
          <div className="ao-list-empty">{search ? t('list.noMatch', { query: search }) : t('list.empty')}</div>
        ) : (
          groups.map((g) => (
            <Group
              key={g.key}
              group={g}
              collapsed={!!collapsed[g.key]}
              selectedId={selectedId}
              locale={locale}
              compact={compact}
              title={g.offline ? t('list.offline') : g.name}
            />
          ))
        )}
      </div>
      {total > 0 ? <div className="ao-list-foot" aria-hidden="true" /> : null}
    </div>
  );
}

function Group({
  group,
  collapsed,
  selectedId,
  locale,
  compact,
  title
}: {
  group: ListGroup;
  collapsed: boolean;
  selectedId: string | null;
  locale: Locale;
  compact: boolean;
  title: string;
}): React.JSX.Element {
  const t = useT();
  return (
    <section className={`ao-group${group.offline ? ' is-offline' : ''}`}>
      <button
        type="button"
        className="ao-group-head"
        aria-expanded={!collapsed}
        onClick={() => officeActions().toggleGroup(group.key)}
        title={group.cwd || title}
        aria-label={t('list.toggleGroup', { name: title })}
      >
        <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={14} className="ao-group-chevron" />
        {group.theme ? (
          // the department's theme icon (OFFICE.md §1.7); its folders are in the tooltip
          <span className="ao-group-icon" style={{ color: THEME_COLOR[group.theme] }}>
            <Icon name={THEME_ICON[group.theme]} size={14} />
          </span>
        ) : (
          <Icon name={group.offline ? 'door' : 'folder'} size={14} className="ao-group-icon" />
        )}
        <span className="ao-group-name">{title}</span>
        {/* counted like the top bar (TRUST.md §2.6): certain waits, errors, guessed waits, working; never "unconfirmed" as working */}
        {group.waiting > 0 ? (
          <span className="ao-group-badge st-waiting" title={t('wdg.level.waiting')} data-testid="group-badge-waiting">
            {group.waiting}
          </span>
        ) : null}
        {group.error > 0 ? (
          <span className="ao-group-badge st-error" title={t('wdg.level.error')} data-testid="group-badge-error">
            {group.error}
          </span>
        ) : null}
        {group.maybe > 0 ? (
          <span className="ao-group-badge st-maybeWaiting" title={t('wdg.level.maybeWaiting')} data-testid="group-badge-maybe">
            {group.maybe}
          </span>
        ) : null}
        {group.working > 0 ? (
          <span className="ao-group-badge st-working" title={t('wdg.level.working')} data-testid="group-badge-working">
            {group.working}
          </span>
        ) : null}
        {group.unconfirmed > 0 ? (
          <span className="ao-group-badge st-unconfirmed" title={t('wdg.level.unconfirmed')} data-testid="group-badge-unconfirmed">
            {group.unconfirmed}
          </span>
        ) : null}
        <span className="ao-group-count">{group.rows.length}</span>
      </button>
      {collapsed ? null : (
        <ul className="ao-rows" role="listbox" aria-label={title}>
          {group.rows.map((r) => (
            <AgentRow
              key={r.agent.id}
              agent={r.agent}
              depth={r.depth}
              selected={r.agent.id === selectedId}
              locale={locale}
              compact={compact}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

const AgentRow = memo(function AgentRow({
  agent: a,
  depth,
  selected,
  locale,
  compact
}: {
  agent: AgentSnapshot;
  depth: 0 | 1;
  selected: boolean;
  locale: Locale;
  compact: boolean;
}): React.JSX.Element {
  const t = useT();
  const now = useNow(15_000);
  const phrase = agentPhrase(a, locale);
  const when = formatRelativeTime(a.lastActivityAt, now, locale);
  // (WP9) the legend look: a guessed wait is pale amber, "unconfirmed" grey (TRUST.md §2.6)
  const tone = toneOf(a);
  return (
    <li
      role="option"
      aria-selected={selected}
      className={`ao-row st-${tone}${selected ? ' is-selected' : ''}${depth ? ' is-child' : ''}`}
      data-agent-id={a.id}
      tabIndex={0}
      onClick={() => officeActions().select(a.id, { focus: true })}
      onDoubleClick={() => officeActions().setFollow(a.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          officeActions().select(a.id, { focus: true });
        }
      }}
    >
      {depth ? <span className="ao-row-branch" aria-hidden="true" /> : null}
      <AgentAvatar agent={a} size={compact ? 24 : 32} status={tone} />
      <div className="ao-row-main">
        <div className="ao-row-top">
          <span className="ao-row-name">{a.displayName}</span>
          {a.kind === 'subagent' ? <span className="ao-badge origin-intern">{t('kind.subagent')}</span> : <OriginBadge origin={a.origin} />}
          {compact ? <span className="ao-row-phrase-inline">{phrase}</span> : null}
          <span className="ao-row-time" title={new Date(a.lastActivityAt).toLocaleString()}>
            {when}
          </span>
        </div>
        {compact ? null : (
          <div className="ao-row-bottom">
            <span className={`ao-pill sm st-${tone}`}>
              <StatusDot status={tone} pulse={tone === 'waiting'} />
              {toneLabel(a, locale)}
              {tone === 'waiting' ? '!' : tone === 'maybeWaiting' || tone === 'unconfirmed' ? '?' : ''}
            </span>
            <span className="ao-row-phrase">{phrase}</span>
          </div>
        )}
      </div>
    </li>
  );
});
