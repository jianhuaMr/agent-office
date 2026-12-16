/**
 * (WP10) The delivery card (docs/OFFICE.md §2.5): opening finished work.
 *
 *   [icon]  花花 完成了一份文档
 *           14:02 · 用时 4 分 12 秒
 *   the reply: first 6 lines, "show all" for the rest (markdown-lite)
 *   files: icon · name · folder · [Open] [Show in folder]
 *   改了 3 个文件 · 跑了 5 次命令 · [已阅]
 *
 * A text-only answer is the sticky note itself: off-white paper, blue pin, the whole text.
 * Opened from an agent's desk, the card has already acknowledged the delivery (lib/deliveries);
 * from the profile it is a record ("从档案打开 · 12/15"); an already seen one opened elsewhere
 * says "已阅 · 12/15 14:02".
 */
import { useState } from 'react';
import type { DeliveryKind } from '@shared/delivery';
import { formatClock, formatDateTime, formatDuration } from '../../i18n/format';
import type { MessageKey } from '../../i18n';
import { previewLines, type DeliveryView } from '../../store/delivery';
import { staffById } from '../../store/staff';
import { officeActions, useOffice } from '../../store/store';
import { useT } from '../hooks';
import { DeliveryFiles } from './DeliveryFiles';
import { KindIcon } from './KindIcon';
import { Markdown } from './Markdown';
import { Modal } from './Modal';
import { localDate } from '../../store/staff';

const PREVIEW_LINES = 6;

function titleKey(kind: DeliveryKind, files: number): MessageKey {
  if (files > 1) return 'dlv.title.many';
  return `dlv.title.${kind}` as MessageKey;
}

export function DeliveryCard({ view, level }: { view: DeliveryView; level: 1 | 2 }): React.JSX.Element {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const staff = useOffice((s) => staffById(s.staff, view.staffId));
  const [all, setAll] = useState(false);
  const note = view.kind === 'note';
  const name = staff?.name ?? view.name;
  const title = t(titleKey(view.kind, view.items.length), { name, n: view.items.length });
  // where it comes from (§2.5): the desk = just now; the profile = "从档案打开"; elsewhere = "已阅"
  const date = `${localDate(view.at).slice(5).replace('-', '/')} ${formatClock(view.at)}`;
  const when = view.source === 'profile' ? t('dlv.fromHistory', { date }) : view.source === 'seen' ? t('dlv.seenOn', { date }) : formatClock(view.at);
  const sub = [when, view.durationSec !== undefined ? t('dlv.took', { duration: formatDuration(view.durationSec * 1000, locale) }) : null].filter(Boolean).join(' · ');

  const text = view.text?.trim() ?? '';
  const preview = previewLines(text, PREVIEW_LINES);
  const shown = note || all || !preview.more ? text : preview.lines;

  const facts: string[] = [];
  const files = view.items.length;
  if (files > 0) facts.push(files === 1 ? t('dlv.file1') : t('dlv.filesN', { n: files }));
  else if (view.edits) facts.push(t('dlv.edits', { n: view.edits }));
  if (view.commands) facts.push(t('dlv.commands', { n: view.commands }));

  const close = (): void => officeActions().closePanel();
  const footer = (
    <>
      <span className="ao-dlv-facts">{facts.join(' · ')}</span>
      <span className="ao-spacer" />
      {staff ? (
        <button type="button" className="ao-btn ghost sm" onClick={() => officeActions().openPanel({ kind: 'profile', staffId: staff.id })}>
          {t('dlv.profile', { name })}
        </button>
      ) : null}
      {view.source !== 'desk' ? null : (
        // opening the card already marked it as seen (the desk object is archived)
        <button type="button" className="ao-btn sm is-done" disabled data-testid="delivery-seen">
          ✓ {t('dlv.seen')}
        </button>
      )}
    </>
  );

  return (
    <Modal
      title={
        <span className="ao-dlv-title">
          <span className="ao-dlv-icon">
            <KindIcon kind={view.kind} size={36} label={t(`dk.${view.kind}` as MessageKey)} />
          </span>
          <span className="ao-dlv-titles">
            <span className="ao-dlv-headline" data-testid="delivery-title">
              {title}
            </span>
            <span className="ao-dlv-sub" title={formatDateTime(view.at, locale)}>
              {sub}
            </span>
          </span>
        </span>
      }
      onClose={close}
      width={note ? 520 : 600}
      level={level}
      footer={footer}
      className={`ao-dlv kind-${view.kind}${note ? ' is-note' : ''}`}
      testId="delivery-card"
      initialFocus="dialog"
    >
      {note ? <span className="ao-dlv-pin" aria-hidden="true" /> : null}
      {text ? (
        <div className="ao-dlv-text" data-testid="delivery-text">
          <Markdown text={shown} />
          {!note && preview.more ? (
            <button type="button" className="ao-more" onClick={() => setAll((v) => !v)} data-testid="delivery-more">
              {all ? t('dlv.less') : t('dlv.more')}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="ao-dlv-empty">{t('dlv.noText')}</p>
      )}
      {files > 0 ? (
        <section className="ao-dlv-files">
          <h3 className="ao-dlv-h">{t('dlv.files')}</h3>
          <DeliveryFiles deliveryRef={view.ref} items={view.items} demo={view.demo} />
        </section>
      ) : null}
    </Modal>
  );
}
