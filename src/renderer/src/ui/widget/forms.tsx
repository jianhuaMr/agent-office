/**
 * The roster ("team row") and pill ("status pill") widget forms — DOM + small figure canvases
 * (docs/WIDGET.md §2.2, §2.3). Pointer handling (hover / click / drag / menu) is delegated to
 * WidgetApp through `data-agent-id` / `data-blank` attributes.
 */
import type { AttentionCounts, RosterEntry } from '@shared/attention';
import type { DeliveryKind } from '@shared/delivery';
import type { Locale } from '@shared/types';
import type { TFunction } from '../../i18n';
import { KindIcon } from '../components/KindIcon';
import { useStaffOf } from '../hooks';
import { Figure } from './Figure';
import { animatesInFocus, CARD, cardLine, deliveredKindOf, hotLevel, levelWord, moreLine, pillHeads, pillText, poseFor, rosterLayout, statusLine, timeLabel, type MoreCard } from './model';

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
  const staff = useStaffOf(a);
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
          appearance={staff?.appearance}
          deskItem={pose.deskItem}
        />
        {entry.children.length > 0 ? <span className="ao-wrc-kids">+{entry.children.length}</span> : null}
      </div>
      <b className="ao-wrc-name">{staff?.name ?? a.displayName}</b>
      <span className="ao-wrc-line">{cardLine(entry, now, locale)}</span>
      <span className="ao-wrc-time">{time || levelWord(entry, locale)}</span>
    </div>
  );
}

function MoreTile({ more, locale }: { more: MoreCard; locale: Locale }): React.JSX.Element {
  const hot = more.needsMe > 0 ? hotLevel(more.counts) : null;
  // (WP9) certain waits, errors and guessed waits are worded apart; coloured by the most urgent
  const sub = moreLine(more, locale);
  return (
    <div className={`ao-wrc ao-wmore${hot ? ` is-hot hot-${hot}` : ''}`} data-blank="" data-testid="widget-more" data-hot={hot ?? undefined}>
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
      {layout.more ? <MoreTile more={layout.more} locale={p.locale} /> : null}
      {single ? (
        <div className={`ao-wsolo lv-${single.level}`} data-blank="">
          <b>{single.agent.displayName}</b>
          <span>{statusLine(single, p.now, p.locale)}</span>
        </div>
      ) : null}
    </div>
  );
}

/** (WP10) "3 人工作中 · [icon] 3 份交付": the deliveries' count carries the main kind's icon */
function PillTextWithKind({ text, phrase, kind }: { text: string; phrase: string; kind: DeliveryKind }): React.JSX.Element {
  const i = text.indexOf(phrase);
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <span className="ao-wpill-kind" data-testid="widget-pill-kind">
        <KindIcon kind={kind} size={14} />
      </span>
      {phrase}
      {text.slice(i + phrase.length)}
    </>
  );
}

export function PillBody(p: FormProps & { open: boolean }): React.JSX.Element {
  const { t } = p;
  const text = pillText(p.counts, p.locale);
  // the capsule takes the colour of the most urgent level (WIDGET.md §2.3)
  const hot = text.hot ? hotLevel(p.counts) : null;
  const heads = pillHeads(p.entries);
  const deliveredKind = p.counts.delivered > 0 ? deliveredKindOf(p.entries) : undefined;
  return (
    <div
      className={`ao-wpill${hot ? ` is-hot hot-${hot}` : ''}${p.open ? ' is-open' : ''}`}
      data-blank=""
      data-hit=""
      data-testid="widget-pill"
      data-hot={hot ?? undefined}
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
      <span className="ao-wpill-text">{deliveredKind && !text.hot ? <PillTextWithKind text={text.text} phrase={t('wdg.pill.delivered', { n: p.counts.delivered })} kind={deliveredKind} /> : text.text}</span>
      {p.focus && !text.hot ? <span className="ao-wpill-focus">{t('wdg.focus')}</span> : null}
    </div>
  );
}
