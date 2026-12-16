/** Bottom activity ticker (latest items, click → select agent), expandable to a list. */
import { memo, useEffect, useRef } from 'react';
import type { FeedItem, Locale } from '@shared/types';
import { localizeFeed } from '../../i18n/agentText';
import { formatClock, formatRelativeTime } from '../../i18n/format';
import { feedLook, officeActions, useOffice } from '../../store/store';
import { useNow, useT } from '../hooks';
import { Icon, type IconName } from './Icon';

const KIND_ICON: Record<FeedItem['kind'], IconName> = {
  arrived: 'door',
  left: 'door',
  finished: 'check',
  waiting: 'bell',
  error: 'warning',
  subagent: 'user',
  tool: 'pencil',
  prompt: 'chat'
};

const TICKER_ITEMS = 6;

function selectFeedAgent(item: FeedItem): void {
  const s = officeActions();
  if (!(item.agentId in s.agents)) return;
  s.select(item.agentId, { focus: true });
}

export function FeedTicker(): React.JSX.Element {
  const t = useT();
  const feed = useOffice((s) => s.feed);
  const locale = useOffice((s) => s.locale);
  const expanded = useOffice((s) => s.ui.feedExpanded);
  const latest = feed.slice(0, TICKER_ITEMS);

  return (
    <footer className={`ao-feed${expanded ? ' is-expanded' : ''}`} data-testid="feed">
      {expanded ? <FeedList feed={feed} locale={locale} /> : null}
      <div className="ao-feed-bar">
        <span className="ao-feed-label">
          <Icon name="bolt" size={14} />
          {t('feed.title')}
        </span>
        <div className="ao-feed-track">
          {latest.length === 0 ? (
            <span className="ao-feed-empty">{t('feed.empty')}</span>
          ) : (
            latest.map((item, i) => <TickerItem key={item.id} item={item} locale={locale} fresh={i === 0} />)
          )}
        </div>
        <button
          type="button"
          className="ao-icon-btn sm"
          aria-expanded={expanded}
          onClick={() => officeActions().setFeedExpanded(!expanded)}
          title={expanded ? t('feed.collapse') : t('feed.expand')}
          aria-label={expanded ? t('feed.collapse') : t('feed.expand')}
        >
          <Icon name={expanded ? 'chevronDown' : 'chevronUp'} size={14} />
        </button>
      </div>
    </footer>
  );
}

const TickerItem = memo(function TickerItem({ item, locale, fresh }: { item: FeedItem; locale: Locale; fresh: boolean }): React.JSX.Element {
  return (
    <button type="button" className={`ao-tick lv-${feedLook(item)}${fresh ? ' is-fresh' : ''}`} onClick={() => selectFeedAgent(item)}>
      <time>{formatClock(item.at)}</time>
      <Icon name={KIND_ICON[item.kind]} size={7} className="ao-tick-icon" />
      <span className="ao-tick-text">{localizeFeed(item, locale)}</span>
    </button>
  );
});

function FeedList({ feed, locale }: { feed: FeedItem[]; locale: Locale }): React.JSX.Element {
  const t = useT();
  const now = useNow(15_000);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node;
      if (ref.current && !ref.current.parentElement?.contains(target)) officeActions().setFeedExpanded(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);
  return (
    <div className="ao-feed-list" ref={ref} role="log" aria-label={t('feed.title')}>
      {feed.length === 0 ? (
        <p className="ao-muted">{t('feed.empty')}</p>
      ) : (
        <ul>
          {feed.map((item) => (
            <li key={item.id}>
              <button type="button" className={`ao-feed-row lv-${feedLook(item)}`} onClick={() => selectFeedAgent(item)}>
                <span className="ao-feed-icon">
                  <Icon name={KIND_ICON[item.kind]} size={14} />
                </span>
                <span className="ao-feed-text">{localizeFeed(item, locale)}</span>
                <time title={new Date(item.at).toLocaleString()}>
                  {formatClock(item.at)} · {formatRelativeTime(item.at, now, locale)}
                </time>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
