/**
 * (WP12) The team view (docs/OFFICE.md §1.7): everyone, grouped by department — also the people
 * who are not here today. A person opens their profile; a department its settings.
 *
 *   [coin] 财务部 · 左上                         [部门设置]
 *     (avatar) 小午  财务助理   ● 在岗 · 交付待看     12 项任务
 *     (avatar) 小周  财务助理   ○ 今天没来            3 项任务
 *     实习生 · 2  ▸
 */
import { useState } from 'react';
import { PERMANENT_AREAS } from '@shared/staff';
import type { MessageKey, TFunction } from '../../i18n';
import { teamGroups, type TeamGroup, type TeamMember } from '../../store/staff';
import { officeActions, useOffice } from '../../store/store';
import { useNow, useT } from '../hooks';
import { THEME_COLOR, THEME_ICON } from '../lib/themes';
import { Avatar } from './common';
import { Icon } from './Icon';
import { Modal } from './Modal';

export function presenceText(t: TFunction, m: Pick<TeamMember, 'presence' | 'level'>): string {
  if (m.presence === 'onDuty' && m.level) return `${t('team.onDuty')} · ${t(`wdg.level.${m.level}` as MessageKey)}`;
  return t(`team.${m.presence}` as MessageKey);
}

export function areaText(t: TFunction, area: number | undefined): string {
  if (area === undefined) return t('area.none');
  return t(`area.${Math.min(area, PERMANENT_AREAS)}` as MessageKey);
}

/** (WP12) the staff record cannot be read: nothing is saved (StaffDirectory.readOnly) */
export function useStaffReadOnly(): boolean {
  return useOffice((s) => s.staff?.readOnly === true);
}

/** The line at the top of the team, profile, wardrobe and department panels while read-only. */
export function StaffReadOnlyNote(): React.JSX.Element | null {
  const t = useT();
  const readOnly = useStaffReadOnly();
  if (!readOnly) return null;
  return (
    <div className="ao-callout tone-warning" role="status" data-testid="staff-readonly">
      <Icon name="warning" size={14} />
      <p>{t('staff.readOnly')}</p>
    </div>
  );
}

export function TeamPanel({ level }: { level: 1 | 2 }): React.JSX.Element {
  const t = useT();
  const dir = useOffice((s) => s.staff);
  const agents = useOffice((s) => s.agents);
  const now = useNow(30_000);
  const groups = teamGroups(dir, agents, now);
  const people = groups.reduce((n, g) => n + g.staff.length, 0);
  const present = groups.reduce((n, g) => n + g.present, 0);
  const interns = groups.reduce((n, g) => n + g.interns.length, 0);
  // both numbers count staff only; interns get their own count
  const subtitle = dir && groups.length ? [t('team.subtitle', { depts: groups.length, people, present }), interns > 0 ? t('team.subInterns', { n: interns }) : null].filter(Boolean).join(' · ') : undefined;

  return (
    <Modal
      title={t('team.title')}
      subtitle={subtitle}
      icon="team"
      onClose={() => officeActions().closePanel()}
      width={640}
      level={level}
      className="ao-team"
      testId="team"
      initialFocus="dialog"
    >
      <StaffReadOnlyNote />
      {!dir ? (
        <p className="ao-hint">{t('team.loading')}</p>
      ) : groups.length === 0 ? (
        <p className="ao-hint">{t('team.empty')}</p>
      ) : (
        <div className="ao-team-groups">
          {groups.map((g) => (
            <TeamDepartment key={g.department.id} group={g} />
          ))}
        </div>
      )}
    </Modal>
  );
}

function TeamDepartment({ group: g }: { group: TeamGroup }): React.JSX.Element {
  const t = useT();
  const [internsOpen, setInternsOpen] = useState(false);
  const readOnly = useStaffReadOnly();
  const d = g.department;
  return (
    <section className="ao-team-dept" data-testid="team-dept" data-department-id={d.id}>
      <header className="ao-team-dept-head">
        <button
          type="button"
          className="ao-team-dept-name"
          onClick={() => officeActions().openPanel({ kind: 'department', departmentId: d.id })}
          title={d.cwd}
          disabled={readOnly}
          data-testid="team-dept-open"
        >
          <span className="ao-team-theme" style={{ color: THEME_COLOR[d.theme] }}>
            <Icon name={THEME_ICON[d.theme]} size={16} />
          </span>
          <b>{d.name}</b>
          <span className="ao-team-area">{d.temporary ? t('area.4') : areaText(t, d.area)}</span>
        </button>
        <span className="ao-spacer" />
        <button type="button" className="ao-btn ghost sm" disabled={readOnly} onClick={() => officeActions().openPanel({ kind: 'department', departmentId: d.id })}>
          <Icon name="gear" size={14} />
          {t('team.settings')}
        </button>
      </header>
      <ul className="ao-team-people">
        {g.staff.map((m) => (
          <TeamRow key={m.staff.id} member={m} />
        ))}
      </ul>
      {g.interns.length > 0 ? (
        <div className="ao-team-interns">
          <button type="button" className="ao-team-interns-toggle" aria-expanded={internsOpen} onClick={() => setInternsOpen((v) => !v)}>
            <Icon name={internsOpen ? 'chevronDown' : 'chevronRight'} size={14} />
            {t('team.interns', { n: g.interns.length })}
          </button>
          {internsOpen ? (
            <ul className="ao-team-people is-interns">
              {g.interns.map((m) => (
                <TeamRow key={m.staff.id} member={m} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function TeamRow({ member: m }: { member: TeamMember }): React.JSX.Element {
  const t = useT();
  const s = m.staff;
  const here = m.presence === 'onDuty' || m.presence === 'resting';
  return (
    <li>
      <button
        type="button"
        className={`ao-team-row is-${m.presence}`}
        onClick={() => officeActions().openPanel({ kind: 'profile', staffId: s.id })}
        data-testid="team-person"
        data-staff-id={s.id}
      >
        <Avatar seed={s.seed} kind={s.kind === 'intern' ? 'subagent' : 'main'} size={32} appearance={s.appearance} status={m.level} />
        <span className="ao-team-who">
          <b>{s.name}</b>
          <span>{s.kind === 'intern' ? (s.internType ?? t('kind.subagent')) : s.title}</span>
        </span>
        <span className={`ao-presence is-${m.presence}${m.level ? ` lv-${m.level}` : ''}${here ? '' : ' is-away'}`}>
          <i />
          {presenceText(t, m)}
        </span>
        <span className="ao-team-tasks">{t('team.tasks', { n: s.tasksDone })}</span>
      </button>
    </li>
  );
}
