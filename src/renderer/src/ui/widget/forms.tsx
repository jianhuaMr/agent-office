/**
 * The roster ("team row") and pill ("status pill") widget forms — DOM + small figure canvases
 * (docs/WIDGET.md §2.2, §2.3). Pointer handling (hover / click / drag / menu) is delegated to
 * WidgetApp through `data-agent-id` / `data-blank` attributes.
 */
import type { AttentionCounts, RosterEntry } from '@shared/attention';
import type { Locale } from '@shared/types';
import type { TFunction } from '../../i18n';
import { Figure } from './Figure';
import { animatesInFocus, CARD, cardLine, pillHeads, pillText, poseFor, rosterLayout, statusLine, timeLabel, type MoreCard } from './model';

interface FormProps {
  entries: RosterEntry[];
  counts: AttentionCounts;
  t: TFunction;
  locale: Locale;
  now: number;
  /** focus mode or reduced motion: only "needs me" figures move */
  calm: boolean;
  /** focus mode is on (shown as a quiet tag on the pill) */
  focus: boolean;
  zoom: number;
}

function RosterCard({ entry, t, locale, now, calm, zoom }: Omit<FormProps, 'entries' | 'counts' | 'focus'> & { entry: RosterEntry }): React.JSX.Element {
  const a = entry.agent;
  const pose = poseFor(entry);
  const time = timeLabel(entry, now, locale);
  return (
    <div className={`ao-wrc lv-${entry.level}`} data-agent-id={a.id} data-testid="widget-card" data-level={entry.level}>
      <div className="ao-wrc-fig">
        <Figure
          seed={a.avatarSeed}
          kind={a.kind}
          pose={pose.pose}
          uncertain={pose.uncertain}
          still={calm && !animatesInFocus(entry.level)}
          height={44}
          zoom={zoom}
        />
        {entry.children.length > 0 ? <span className="ao-wrc-kids">+{entry.children.length}</span> : null}
      </div>
      <b className="ao-wrc-name">{a.displayName}</b>
      <span className="ao-wrc-line">{cardLine(entry, now, locale)}</span>
      <span className="ao-wrc-time">{time || t(`wdg.level.${entry.level}`)}</span>
    </div>
  );
}

function MoreTile({ more, t }: { more: MoreCard; t: TFunction }): React.JSX.Element {
  const hot = more.needsMe > 0;
  // (WP9) certain and guessed waits are worded apart: "含 1 人等你 · 1 人可能在等你"
  const sure = more.needsMe - more.maybe;
  const sub = hot
    ? [
        sure > 0 ? (more.needsMe === more.count && more.maybe === 0 ? t('wdg.more.allNeed', { n: sure }) : t('wdg.more.needs', { n: sure })) : '',
        more.maybe > 0 ? t('wdg.more.maybe', { n: more.maybe }) : ''
      ]
        .filter(Boolean)
        .join(' · ')
    : more.counts.working === more.count
      ? t('wdg.more.working', { n: more.count })
      : more.counts.calm === more.count
        ? t('wdg.more.calm', { n: more.count })
        : more.counts.working > 0
          ? t('wdg.more.working', { n: more.counts.working })
          : t('wdg.more.mixed', { n: more.count });
  return (
    <div className={`ao-wrc ao-wmore${hot ? ' is-hot' : ''}`} data-blank="" data-testid="widget-more" data-hot={hot || undefined}>
      <b className="ao-wmore-n">+{more.count}</b>
      <span className="ao-wmore-sub">{sub}</span>
    </div>
  );
}

export function RosterBody(p: FormProps & { max: number }): React.JSX.Element {
  const { t } = p;
  if (p.entries.length === 0) {
    return (
      <div className="ao-wroster is-empty" data-blank="" data-hit="">
        <span>{t('widget.empty')}</span>
      </div>
    );
  }
  const layout = rosterLayout(p.entries, p.max);
  const single = p.entries.length === 1 ? p.entries[0] : undefined;
  return (
    <div className="ao-wroster" data-blank="" data-hit="" data-testid="widget-roster" style={{ gap: CARD.gap }}>
      {layout.shown.map((e) => (
        <RosterCard key={e.agent.id} entry={e} t={t} locale={p.locale} now={p.now} calm={p.calm} zoom={p.zoom} />
      ))}
      {layout.more ? <MoreTile more={layout.more} t={t} /> : null}
      {single ? (
        <div className={`ao-wsolo lv-${single.level}`} data-blank="">
          <b>{single.agent.displayName}</b>
          <span>{statusLine(single, p.now, p.locale)}</span>
        </div>
      ) : null}
    </div>
  );
}

export function PillBody(p: FormProps & { open: boolean }): React.JSX.Element {
  const { t } = p;
  const text = pillText(p.counts, p.locale);
  const heads = pillHeads(p.entries);
  return (
    <div
      className={`ao-wpill${text.hot ? ' is-hot' : ''}${p.open ? ' is-open' : ''}`}
      data-blank=""
      data-hit=""
      data-testid="widget-pill"
      data-hot={text.hot || undefined}
    >
      {text.hot ? (
        <span className="ao-wpill-heads">
          {heads.map((e) => {
            const pose = poseFor(e);
            return (
              <span key={e.agent.id} className="ao-wpill-head" data-agent-id={e.agent.id}>
                <Figure seed={e.agent.avatarSeed} kind={e.agent.kind} pose={pose.pose} uncertain={pose.uncertain} still={false} marker={false} height={28} zoom={p.zoom} />
              </span>
            );
          })}
        </span>
      ) : (
        <i className={`ao-wpill-dot${p.counts.working > 0 ? ' is-busy' : ''}${p.counts.delivered > 0 ? ' has-delivery' : ''}`} />
      )}
      <span className="ao-wpill-text">{text.text}</span>
      {p.focus && !text.hot ? <span className="ao-wpill-focus">{t('wdg.focus')}</span> : null}
    </div>
  );
}
