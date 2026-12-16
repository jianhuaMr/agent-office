/**
 * (WP12) A person's profile (docs/OFFICE.md §1.3) — a colleague you know, not a data sheet:
 *
 *   [avatar]  花花 · 文档助理                    [改名] [换装]
 *             文档部（handbook）· 2 号工位
 *   已陪你工作 36 天 · 完成 128 项任务
 *   最近 7 天：3 份文档 · 2 张表格
 *   最近完成  icon 12月对账表.xlsx   今天 14:02   [打开]
 *   习惯：喜欢站在窗边 · 走路轻快 · 休息时爱看书
 *   记录始于 2026-12-17
 *
 * Every number is the directory's (`StaffInfo`): days with activity, turns that ended normally,
 * the last deliveries. Nothing is back-filled; "记录始于" says where the record starts.
 * No levels, coins or streaks.
 */
import { useEffect, useRef, useState } from 'react';
import type { DeliveryKind } from '@shared/delivery';
import { deskIndexOf, PERMANENT_AREAS, type DeliveryRecord, type StaffInfo } from '@shared/staff';
import type { Locale } from '@shared/types';
import { formatClock, formatDateTime } from '../../i18n/format';
import type { MessageKey, TFunction } from '../../i18n';
import { agentOfStaff, departmentById, KIND_ORDER, localDate, presenceOf, recordStart, staffById, weekCounts, weekCutShort } from '../../store/staff';
import { officeActions, officeStore, useOffice } from '../../store/store';
import { localizeStaffError } from '../lib/errors';
import { useNow, useT } from '../hooks';
import { openRecordDelivery } from '../lib/deliveries';
import { THEME_COLOR, THEME_ICON } from '../lib/themes';
import { Avatar } from './common';
import { Icon } from './Icon';
import { StaffReadOnlyNote, useStaffReadOnly } from './TeamPanel';
import { KindIcon } from './KindIcon';
import { Modal } from './Modal';

/** "3 份文档" / "1 document" / "3 documents" */
export function countPhrase(t: TFunction, locale: Locale, kind: DeliveryKind, n: number): string {
  return t((locale === 'en' && n !== 1 ? `pf.counts.${kind}` : `pf.count.${kind}`) as MessageKey, { n });
}

export function countsLine(t: TFunction, locale: Locale, counts: Partial<Record<DeliveryKind, number>>): string {
  return KIND_ORDER.filter((k) => (counts[k] ?? 0) > 0)
    .map((k) => countPhrase(t, locale, k, counts[k] ?? 0))
    .join(' · ');
}

/** "喜欢站在窗边 · 走路轻快 · 休息时爱看书" */
export function habitsLine(t: TFunction, s: Pick<StaffInfo, 'traits'>): string {
  const tr = s.traits;
  // OFFICE.md §1.4: the habits line includes the signature desk item
  return [
    t(`trait.break.${tr.breakSpot}` as MessageKey),
    t(`trait.walk.${tr.walk}` as MessageKey),
    t(`trait.rest.${tr.restHabit}` as MessageKey),
    t(`trait.sig.${tr.signature}` as MessageKey)
  ].join(' · ');
}

function whenLabel(at: number, now: number, t: TFunction): string {
  const day = localDate(at);
  if (day === localDate(now)) return `${t('time.today')} ${formatClock(at)}`;
  if (day === localDate(now - 86_400_000)) {
    const y = t('time.yesterday');
    return `${y.charAt(0).toUpperCase()}${y.slice(1)} ${formatClock(at)}`;
  }
  return day.slice(5).replace('-', '/');
}

export function ProfilePanel({ staffId, level }: { staffId: string; level: 1 | 2 }): React.JSX.Element {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const staff = useOffice((s) => staffById(s.staff, staffId));
  const dir = useOffice((s) => s.staff);
  const readOnly = useStaffReadOnly();
  const agents = useOffice((s) => s.agents);
  const now = useNow(30_000);
  const close = (): void => officeActions().closePanel();

  if (!staff) {
    return (
      <Modal title={t('pf.label')} onClose={close} width={420} level={level} testId="profile">
        <p className="ao-hint">{t('pf.unknown')}</p>
      </Modal>
    );
  }

  const dept = departmentById(dir, staff.departmentId);
  const agent = agentOfStaff(agents, staff);
  const presence = presenceOf(staff, agent, now);
  const intern = staff.kind === 'intern';
  const desk = intern
    ? t('pf.noDesk')
    : dept && dept.area !== undefined && dept.area < PERMANENT_AREAS && deskIndexOf(staff.slot) !== undefined
      ? t('pf.desk', { n: staff.slot + 1 })
      : t('pf.sharedDesk');
  const deptLabel = dept ? (dept.name !== dept.folderName ? (locale === 'en' ? `${dept.name} (${dept.folderName})` : `${dept.name}（${dept.folderName}）`) : dept.name) : '';
  const week = weekCounts(staff, now);
  const weekText = countsLine(t, locale, week.counts);
  const allTime = countsLine(t, locale, staff.kindCounts);
  const start = recordStart(staff, dir);
  const since = localDate(start);

  return (
    <Modal
      title={t('pf.label')}
      onClose={close}
      width={600}
      level={level}
      className="ao-profile"
      testId="profile"
      initialFocus="dialog"
    >
      <StaffReadOnlyNote />
      <div className="ao-pf-head">
        <div className="ao-pf-avatar">
          <Avatar seed={staff.seed} kind={intern ? 'subagent' : 'main'} size={96} appearance={staff.appearance} />
        </div>
        <div className="ao-pf-id">
          <NameLine staff={staff} readOnly={readOnly} />
          <div className="ao-pf-dept">
            {dept ? (
              <button type="button" className="ao-link-chip" onClick={() => officeActions().openPanel({ kind: 'department', departmentId: dept.id })} title={dept.cwd}>
                <span style={{ color: THEME_COLOR[dept.theme] }}>
                  <Icon name={THEME_ICON[dept.theme]} size={14} />
                </span>
                {deptLabel}
              </button>
            ) : null}
            <span className="ao-pf-desk">{desk}</span>
          </div>
          <div className="ao-pf-presence">
            <span className={`ao-presence is-${presence.presence}${presence.level ? ` lv-${presence.level}` : ''}`} data-testid="profile-presence">
              <i />
              {presence.presence === 'onDuty' && presence.level
                ? `${t('team.onDuty')} · ${t(`wdg.level.${presence.level}` as MessageKey)}`
                : t(`team.${presence.presence}` as MessageKey)}
            </span>
            {agent && agent.status !== 'offline' ? (
              <button
                type="button"
                className="ao-link-btn"
                onClick={() => {
                  const s = officeActions();
                  s.closePanels();
                  s.select(agent.id, { focus: true });
                  if (s.ui.panelCollapsed) s.setPanelCollapsed(false);
                }}
              >
                {t('pf.openWork')}
              </button>
            ) : null}
          </div>
        </div>
        {intern ? null : (
          <button
            type="button"
            className="ao-btn sm"
            disabled={readOnly}
            onClick={() => officeActions().openPanel({ kind: 'wardrobe', staffId: staff.id })}
            data-testid="open-wardrobe"
          >
            <Icon name="shirt" size={14} />
            {t('pf.wardrobe')}
          </button>
        )}
      </div>

      <p className="ao-pf-tenure" data-testid="profile-tenure">
        <span>{staff.workDays === 1 ? t('pf.days1') : t('pf.days', { n: staff.workDays })}</span>
        <span className="ao-pf-dot">·</span>
        <span>{intern ? t('pf.reports', { n: staff.tasksDone }) : staff.tasksDone === 1 ? t('pf.tasks1') : t('pf.tasks', { n: staff.tasksDone })}</span>
      </p>

      {intern ? null : (
        <dl className="ao-pf-stats">
          <dt>{t('pf.week')}</dt>
          <dd data-testid="profile-week" title={week.atLeast ? t('pf.weekHint') : undefined}>
            {week.total === 0 ? <span className="ao-dim">{t('pf.weekNone')}</span> : week.atLeast ? t('pf.atLeast', { what: weekText }) : weekText}
            {/* the records start inside the week: say so, the numbers cover less than 7 days */}
            {weekCutShort(start, now) ? <span className="ao-dim"> · {t('pf.weekSince', { date: localDate(start).slice(5).replace('-', '/') })}</span> : null}
          </dd>
          {allTime ? (
            <>
              <dt>{t('pf.allTime')}</dt>
              <dd className="ao-dim">{allTime}</dd>
            </>
          ) : null}
        </dl>
      )}

      {intern ? null : (
        <section className="ao-pf-recent">
          <h3 className="ao-dlv-h">{t('pf.recent')}</h3>
          {staff.recent.length === 0 ? (
            <p className="ao-dim">{t('pf.recentNone')}</p>
          ) : (
            <ul>
              {staff.recent.map((r) => (
                <RecentRow key={r.at} staff={staff} record={r} now={now} locale={locale} t={t} />
              ))}
            </ul>
          )}
        </section>
      )}

      <p className="ao-pf-habits">
        <b>{t('pf.habits')}</b>
        {habitsLine(t, staff)}
      </p>
      <p className="ao-pf-since" title={t('pf.sinceHint')} data-testid="profile-since">
        {t('pf.since', { date: since })}
      </p>
    </Modal>
  );
}

function RecentRow({ staff, record: r, now, locale, t }: { staff: StaffInfo; record: DeliveryRecord; now: number; locale: Locale; t: TFunction }): React.JSX.Element {
  const items = r.items ?? [];
  const first = items[0];
  const label =
    r.kind === 'note' || !first ? t('pf.noteItem', { text: (r.summary ?? '').slice(0, 24) + ((r.summary ?? '').length > 24 ? '…' : '') }) : first.name;
  return (
    <li className="ao-pf-row" data-testid="profile-recent">
      <KindIcon kind={r.kind} size={20} count={items.length} />
      <span className="ao-pf-row-name" title={r.summary ?? label}>
        {label}
      </span>
      <span className="ao-pf-row-when" title={formatDateTime(r.at, locale)}>
        {whenLabel(r.at, now, t)}
      </span>
      <button type="button" className="ao-btn sm" onClick={() => openRecordDelivery(staff.id, r)}>
        {t('dlv.open')}
      </button>
    </li>
  );
}

/* ------------------------------------------------------------------ name + title */

function NameLine({ staff, readOnly }: { staff: StaffInfo; readOnly: boolean }): React.JSX.Element {
  const t = useT();
  const [editing, setEditing] = useState<'name' | 'title' | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const start = (what: 'name' | 'title'): void => {
    setError(null);
    setDraft(what === 'name' ? staff.name : staff.title);
    setEditing(what);
  };
  const commit = async (): Promise<void> => {
    const what = editing;
    if (!what) return;
    const v = draft.trim();
    const cur = what === 'name' ? staff.name : staff.title;
    if (v === cur) {
      setEditing(null);
      return;
    }
    try {
      officeActions().mergeStaffInfo(await window.office.editStaff(staff.id, { [what]: v ? v.slice(0, 24) : null }));
      setEditing(null);
      if (what === 'name' && v) officeActions().pushToast({ level: 'success', text: t('pf.renamed', { name: v }) });
    } catch (err) {
      setError(localizeStaffError(err, officeStore.getState().locale));
    }
  };

  if (editing) {
    return (
      <div className="ao-pf-edit">
        <input
          ref={inputRef}
          className="ao-rename"
          value={draft}
          maxLength={24}
          placeholder={editing === 'name' ? t('pf.namePlaceholder') : t('pf.titlePlaceholder')}
          aria-label={editing === 'name' ? t('pf.rename') : t('pf.editTitle')}
          data-testid={editing === 'name' ? 'profile-name-input' : 'profile-title-input'}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setEditing(null);
            }
          }}
        />
        {error ? (
          <span className="ao-field-error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div className="ao-pf-nameline">
      <h2 className="ao-pf-name" data-testid="profile-name">
        {staff.name}
      </h2>
      {readOnly ? null : (
        <button type="button" className="ao-icon-btn sm" onClick={() => start('name')} title={t('pf.rename')} aria-label={t('pf.rename')} data-testid="profile-rename">
          <Icon name="pencil" size={14} />
        </button>
      )}
      <span className="ao-pf-sep">·</span>
      <button
        type="button"
        className="ao-pf-title"
        disabled={readOnly}
        onClick={() => start('title')}
        title={readOnly ? undefined : t('pf.editTitle')}
        data-testid="profile-title"
      >
        {staff.title}
      </button>
    </div>
  );
}
