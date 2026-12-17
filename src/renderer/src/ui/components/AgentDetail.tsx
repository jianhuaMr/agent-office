/**
 * Agent detail panel: identity header (inline rename), actions, waiting/approval card,
 * current action, todos, task, last reply (markdown-lite), stats, interns, timeline and —
 * for office agents — a message composer.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { deliveryKind, type AgentSnapshot, type ApprovalRequest, type Locale, type TimelineEntry, type TodoItem } from '@shared/types';
import { activityLabel, statusLabel } from '@shared/tools';
import { agentPhrase, maybePhrase, waitingPhrase } from '../../i18n/agentText';
import { formatClock, formatCount, formatDateTime, formatDuration, formatTokens } from '../../i18n/format';
import type { MessageKey } from '../../i18n';
import { officeActions, useOffice } from '../../store/store';
import { toneOf } from '../../store/selectors';
import { departmentById } from '../../store/staff';
import { useNow, useStaffOf, useT } from '../hooks';
import { openAgentDelivery, openRecordDelivery } from '../lib/deliveries';
import { KindIcon } from './KindIcon';
import { localizeError } from '../lib/errors';
import { modEnter, resumeCommand } from '../lib/platform';
import { AgentAvatar, Avatar, Badge, OriginBadge, SectionTitle, StatusPill } from './common';
import { Icon, type IconName } from './Icon';
import { useStaffReadOnly } from './TeamPanel';
import { Markdown } from './Markdown';
import { sourceI18nKey, sourceOf } from '@shared/sources';
import { unconfirmedText } from '../widget/model';
import { awaitingToolEntry, latestError, statusLineKey, toolRowNote, toolRowState } from '../lib/timeline';

const ACTIVITY_ICON: Record<string, IconName> = {
  thinking: 'dots',
  writing: 'pencil',
  reading: 'book',
  searching: 'search',
  running: 'terminal',
  browsing: 'globe',
  delegating: 'phone',
  planning: 'list',
  asking: 'chat',
  tooling: 'gear',
  none: 'dot'
};

function toastError(err: unknown, locale: Locale): void {
  officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
}

export function AgentDetail({ agent }: { agent: AgentSnapshot }): React.JSX.Element {
  const locale = useOffice((s) => s.locale);
  const canMessage = agent.capabilities.canMessage && agent.status !== 'offline';
  const timeline = useTimeline(agent);
  // a pending in-app approval is pinned above the scrolling detail: its buttons stay visible
  const pinApproval = agent.status === 'waiting' && !!agent.waiting?.approval && agent.capabilities.canApprove;
  return (
    <div className="ao-detail" data-testid="agent-detail">
      {pinApproval ? (
        <div className="ao-detail-pinned" data-testid="approval-pinned">
          <WaitingCard agent={agent} locale={locale} />
        </div>
      ) : null}
      <div className="ao-detail-scroll">
        <DetailHeader agent={agent} locale={locale} />
        {/* (v0.2.1) the result comes before the actions: "查看成果" is what one comes for */}
        <LatestDeliveryCard agent={agent} />
        <ActionsBar agent={agent} locale={locale} />
        {agent.kind === 'subagent' ? <SubagentInfo agent={agent} /> : null}
        {agent.status === 'waiting' && !pinApproval ? <WaitingCard agent={agent} locale={locale} /> : null}
        {agent.status === 'working' && agent.unconfirmedSince !== undefined ? <UnconfirmedCard agent={agent} locale={locale} /> : null}
        {agent.status === 'working' && agent.unconfirmedSince === undefined ? <CurrentActionCard agent={agent} locale={locale} /> : null}
        {agent.status === 'error' ? <ErrorCard agent={agent} entries={timeline.entries} /> : null}
        {agent.todos && agent.todos.length > 0 ? <TodosCard todos={agent.todos} /> : null}
        {agent.lastPrompt || agent.firstPrompt ? <TaskCard text={agent.lastPrompt ?? agent.firstPrompt ?? ''} /> : null}
        {agent.lastText ? <LastTextCard text={agent.lastText} /> : null}
        <StatsCard agent={agent} />
        <InternsCard agent={agent} locale={locale} />
        <TimelineCard timeline={timeline} locale={locale} agent={agent} />
      </div>
      {canMessage ? <Composer agent={agent} locale={locale} /> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ latest delivery */

/**
 * (WP10) The person's latest deliverable: the unseen one on the desk, else the newest of today
 * from their history (opening a delivery acknowledges it, so it usually lives there).
 */
function LatestDeliveryCard({ agent: a }: { agent: AgentSnapshot }): React.JSX.Element | null {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const staff = useStaffOf(a);
  const now = useNow(60_000);
  const current = a.delivery;
  const record = staff?.recent[0];
  const fresh = record && now - record.at < 12 * 3_600_000 ? record : undefined;
  if (!current && !fresh) return null;
  const kind = current ? deliveryKind(current) : fresh!.kind;
  const items = current ? (current.items ?? []) : (fresh!.items ?? []);
  const at = current ? current.at : fresh!.at;
  const first = items[0];
  const name = first ? (items.length > 1 ? `${first.name} +${items.length - 1}` : first.name) : t(`dk.${kind}` as MessageKey);
  const open = (): void => {
    if (current) openAgentDelivery(a.id);
    else if (staff && fresh) openRecordDelivery(staff.id, fresh, 'seen');
  };
  return (
    <div className="ao-detail-dlv" data-testid="detail-delivery">
      <KindIcon kind={kind} size={28} count={items.length} />
      <span className="ao-detail-dlv-text">
        <b title={name}>{name}</b>
        <span>
          {current ? t('wdg.level.delivered') : t('dlv.latest')} · {formatClock(at)}
          {current?.durationSec ? ` · ${t('dlv.took', { duration: formatDuration(current.durationSec * 1000, locale) })}` : ''}
        </span>
      </span>
      <button type="button" className="ao-btn sm primary" onClick={open} data-testid="detail-delivery-open">
        {t('dlv.view')}
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ header */

function DetailHeader({ agent: a, locale }: { agent: AgentSnapshot; locale: Locale }): React.JSX.Element {
  const t = useT();
  const now = useNow(1000);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(a.displayName);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(a.displayName);
  }, [a.displayName, editing]);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const staff = useStaffOf(a);
  const roleName = useOffice((s) => (a.kind === 'main' && a.origin === 'office' && a.role ? s.roles.find((r) => r.id === a.role)?.name[s.locale] : undefined));
  // (WP12) the staff record cannot be read: nothing would be saved, so renaming is closed like
  // in the team, profile, wardrobe and department panels
  const readOnly = useStaffReadOnly();
  useEffect(() => {
    if (readOnly) setEditing(false);
  }, [readOnly]);
  const commit = async (): Promise<void> => {
    setEditing(false);
    const name = draft.trim();
    if (name === a.displayName) return;
    try {
      // (WP12) the name belongs to the person: rename them in the directory (office and list follow)
      if (staff) officeActions().mergeStaffInfo(await window.office.editStaff(staff.id, { name: name ? name.slice(0, 24) : null }));
      else await window.office.renameAgent(a.id, name ? name.slice(0, 24) : null);
      if (name) officeActions().pushToast({ level: 'success', text: t('detail.renamed', { name }) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (msg.includes('staff:name-taken')) officeActions().pushToast({ level: 'error', text: t('pf.nameTaken') });
      else if (/NOT_FOUND:/.test(msg)) officeActions().pushToast({ level: 'error', text: t('detail.renameNoStaff') });
      else toastError(err, locale);
    }
  };
  const openProfile = staff ? (): void => officeActions().openPanel({ kind: 'profile', staffId: staff.id }) : undefined;

  const permKey = a.permissionMode ? (`perm.${a.permissionMode}` as MessageKey) : null;
  const permLabel = permKey && ['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(a.permissionMode ?? '') ? t(permKey) : a.permissionMode;

  return (
    <div className="ao-detail-head">
      <div className="ao-detail-avatar">
        {openProfile ? (
          <button type="button" className="ao-detail-avatar-btn" onClick={openProfile} title={t('detail.openProfile')} aria-label={t('detail.openProfile')} data-testid="detail-open-profile">
            <Avatar seed={a.avatarSeed} kind={a.kind} size={64} appearance={staff?.appearance} />
          </button>
        ) : (
          <Avatar seed={a.avatarSeed} kind={a.kind} size={64} />
        )}
      </div>
      <div className="ao-detail-id">
        <div className="ao-detail-name-row">
          {editing ? (
            <input
              ref={inputRef}
              className="ao-rename"
              data-testid="detail-rename-input"
              value={draft}
              maxLength={24}
              placeholder={t('detail.renamePlaceholder')}
              aria-label={t('detail.rename')}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => void commit()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setDraft(a.displayName);
                  setEditing(false);
                }
              }}
            />
          ) : (
            <>
              <h2 className="ao-detail-name" title={a.displayName}>
                {a.displayName}
              </h2>
              <button
                type="button"
                className="ao-icon-btn sm"
                onClick={() => setEditing(true)}
                disabled={readOnly}
                title={readOnly ? t('staff.readOnly') : staff ? t('detail.renameStaff') : t('detail.rename')}
                aria-label={t('detail.rename')}
                data-testid="detail-rename"
              >
                <Icon name="pencil" size={14} />
              </button>
            </>
          )}
          <button
            type="button"
            className="ao-icon-btn sm ao-detail-close"
            onClick={() => officeActions().select(null)}
            title={`${t('detail.close')} (Esc)`}
            aria-label={t('detail.close')}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
        {a.title ? (
          <div className="ao-detail-title" title={a.title}>
            {a.title}
          </div>
        ) : null}
        {staff && openProfile ? (
          <div className="ao-detail-who">
            <span>{staff.title}</span>
            {/* (v0.2.1) the dispatch's way of working is this task's, the title stays the person's */}
            {roleName ? (
              <>
                <span className="ao-pf-sep">·</span>
                <span data-testid="detail-task-role">{t('detail.taskRole', { role: roleName })}</span>
              </>
            ) : null}
            <span className="ao-pf-sep">·</span>
            <button type="button" className="ao-link-btn" onClick={openProfile} data-testid="detail-profile-link">
              {t('detail.openProfile')}
            </button>
          </div>
        ) : null}
        <div className="ao-detail-meta">
          <span className="ao-meta-item" title={a.project.cwd}>
            <Icon name="folder" size={14} />
            {a.project.name}
          </span>
          {a.project.gitBranch ? (
            <span className="ao-meta-item" title={t('detail.branch', { branch: a.project.gitBranch })}>
              <Icon name="branch" size={14} />
              {a.project.gitBranch}
            </span>
          ) : null}
          <span className="ao-meta-item" title={t('detail.source')} data-testid="agent-source">
            <Icon name="widget" size={14} />
            {t(sourceI18nKey(sourceOf(a)) as MessageKey, { raw: a.entrypoint ?? '' })}
          </span>
          {a.model ? (
            <span className="ao-meta-item" title={t('detail.model')}>
              <Icon name="chip" size={14} />
              {a.model.replace(/^claude-/, '')}
            </span>
          ) : null}
        </div>
        <div className="ao-detail-badges">
          <StatusPill
            agent={a}
            locale={locale}
            suffix={
              a.status === 'working' && a.unconfirmedSince !== undefined
                ? // (WP9) the label already says we cannot confirm; the time is how long it has been silent
                  t('wdg.silent', { time: formatDuration(now - a.lastActivityAt, locale) })
                : a.status === 'offline'
                  ? undefined
                  : t('detail.statusFor', { duration: formatDuration(now - a.statusSince, locale) })
            }
          />
          {a.kind === 'subagent' ? <Badge tone="violet">{t('kind.subagent')}</Badge> : <OriginBadge origin={a.origin} />}
          {permLabel ? (
            <Badge tone={a.permissionMode === 'bypassPermissions' ? 'danger' : 'neutral'} icon="shield" title={t('detail.permission')}>
              {permLabel}
            </Badge>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ actions */

function ActionsBar({ agent: a, locale }: { agent: AgentSnapshot; locale: Locale }): React.JSX.Element | null {
  const t = useT();
  const [confirmStop, setConfirmStop] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!confirmStop) return;
    const timer = setTimeout(() => setConfirmStop(false), 3000);
    return () => clearTimeout(timer);
  }, [confirmStop]);

  const real = a.origin !== 'demo';
  const isMain = a.kind === 'main';
  const live = a.status !== 'offline';
  const platform = window.office.platform;

  const run = async (key: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toastError(err, locale);
    } finally {
      setBusy(null);
    }
  };

  const copyResume = (): Promise<void> =>
    run('copy', async () => {
      const cmd = resumeCommand(a, platform);
      await window.office.copyText(cmd);
      officeActions().pushToast({ level: 'success', text: t('detail.copied', { text: cmd }) });
    });

  const resumeTerminal = (): Promise<void> =>
    run('resume', async () => {
      const res = await window.office.resumeInTerminal(a.id);
      if (res.ok) {
        officeActions().pushToast({ level: 'success', text: t('detail.resumeOpened') });
      } else {
        // the renderer's copy (PowerShell on Windows), not the cmd line main tried to launch
        const command = resumeCommand(a, platform);
        await window.office.copyText(command).catch(() => undefined);
        officeActions().pushToast({ level: 'warning', text: t('detail.resumeFailed', { command }) });
      }
    });

  const buttons: ReactNode[] = [];
  if (real) {
    buttons.push(
      <button key="dir" type="button" className="ao-btn sm" onClick={() => void run('dir', () => window.office.openPath(a.project.cwd))} title={a.project.cwd}>
        <Icon name="folder" size={14} />
        {t('detail.openDir')}
      </button>
    );
  }
  if (real && isMain) {
    buttons.push(
      <button key="copy" type="button" className="ao-btn sm" onClick={() => void copyResume()} disabled={busy === 'copy'}>
        <Icon name="copy" size={14} />
        {t('detail.copyResume')}
      </button>
    );
  }
  if (real && isMain && a.origin === 'cli') {
    buttons.push(
      <button key="term" type="button" className="ao-btn sm" onClick={() => void resumeTerminal()} disabled={busy === 'resume'}>
        <Icon name="terminal" size={14} />
        {t('detail.resumeTerminal')}
      </button>
    );
  }
  if (a.capabilities.canInterrupt && live) {
    buttons.push(
      <button
        key="int"
        type="button"
        className="ao-btn sm"
        disabled={busy === 'int' || a.status !== 'working'}
        onClick={() =>
          void run('int', async () => {
            await window.office.interrupt(a.id);
            officeActions().pushToast({ level: 'info', text: t('detail.interrupted') });
          })
        }
      >
        <Icon name="pause" size={14} />
        {t('detail.interrupt')}
      </button>
    );
  }
  if (a.origin === 'office' && isMain && live) {
    buttons.push(
      <button
        key="stop"
        type="button"
        className={`ao-btn sm danger ao-stop-btn${confirmStop ? ' is-armed' : ''}`}
        data-testid="detail-stop"
        disabled={busy === 'stop'}
        onClick={() => {
          if (!confirmStop) {
            setConfirmStop(true);
            return;
          }
          setConfirmStop(false);
          void run('stop', async () => {
            await window.office.stopAgent(a.id);
            officeActions().pushToast({ level: 'info', text: t('detail.stopped') });
          });
        }}
      >
        <Icon name="stop" size={14} />
        {/* (v0.2.1) both labels share one cell, so arming the button never changes its width:
            the second click lands where the first one did */}
        <span className="ao-stop-label">
          <span aria-hidden={confirmStop}>{t('detail.stop')}</span>
          <span aria-hidden={!confirmStop}>{t('detail.stopConfirm')}</span>
        </span>
      </button>
    );
  }
  if (buttons.length === 0) return null;
  return <div className="ao-detail-actions">{buttons}</div>;
}

/* ------------------------------------------------------------------ cards */

function Card({ children, className, tone }: { children: ReactNode; className?: string; tone?: string }): React.JSX.Element {
  return <section className={`ao-card-sec${tone ? ` tone-${tone}` : ''}${className ? ` ${className}` : ''}`}>{children}</section>;
}

function SubagentInfo({ agent: a }: { agent: AgentSnapshot }): React.JSX.Element {
  const t = useT();
  const parent = useOffice((s) => (a.parentId ? s.agents[a.parentId] : undefined));
  return (
    <Card className="ao-sub-info">
      <dl className="ao-kv">
        {parent ? (
          <>
            <dt>{t('detail.parent')}</dt>
            <dd>
              <button type="button" className="ao-link-chip" onClick={() => officeActions().select(parent.id, { focus: true })}>
                <AgentAvatar agent={parent} size={16} />
                {parent.displayName}
              </button>
            </dd>
          </>
        ) : null}
        {a.title ? (
          <>
            <dt>{t('detail.description')}</dt>
            <dd>{a.title}</dd>
          </>
        ) : null}
        {a.role ? (
          <>
            <dt>{t('detail.subagentType')}</dt>
            <dd>
              <code>{a.role}</code>
            </dd>
          </>
        ) : null}
      </dl>
    </Card>
  );
}

function CurrentActionCard({ agent: a, locale }: { agent: AgentSnapshot; locale: Locale }): React.JSX.Element {
  const t = useT();
  const now = useNow(1000);
  const tool = a.currentTool && !a.currentTool.endedAt ? a.currentTool : undefined;
  const activity = tool?.activity ?? a.activity;
  return (
    <Card className="ao-current" tone="working">
      <SectionTitle icon="bolt">{t('detail.current')}</SectionTitle>
      <div className="ao-current-body">
        <span className="ao-current-icon">
          <Icon name={ACTIVITY_ICON[activity] ?? 'gear'} size={14} />
        </span>
        <div className="ao-current-text">
          {tool ? (
            <>
              <div className="ao-current-line">
                <b>{activityLabel(tool.activity, locale) || tool.name}</b>
                <code className="ao-tool-name">{tool.name}</code>
              </div>
              <div className="ao-current-summary" title={tool.summary}>
                {tool.summary}
              </div>
            </>
          ) : (
            <div className="ao-current-line">
              <b>{agentPhrase(a, locale)}</b>
            </div>
          )}
        </div>
        <span className="ao-current-elapsed">
          {t('detail.elapsed', { duration: formatDuration(now - (tool?.startedAt ?? a.statusSince), locale) })}
        </span>
      </div>
      <div className="ao-progress" aria-hidden="true">
        <span />
      </div>
    </Card>
  );
}

/** (WP9) working, but no evidence for minutes: say so, and what was last seen — no progress bar */
function UnconfirmedCard({ agent: a, locale }: { agent: AgentSnapshot; locale: Locale }): React.JSX.Element {
  const t = useT();
  const now = useNow(15_000);
  return (
    <Card className="ao-current is-unconfirmed" tone="unconfirmed">
      <SectionTitle icon="info">{t('wdg.level.unconfirmed')}</SectionTitle>
      <p className="ao-unconfirmed-line" data-testid="unconfirmed-line">
        {unconfirmedText(a, now, locale)}
      </p>
      <p className="ao-hint">
        <Icon name="info" size={14} />
        {t('detail.unconfirmedHint')}
      </p>
    </Card>
  );
}

/** (WP9) "开启精准模式后，这里会是确定的。" with a link to the hooks settings, when they are off */
function PreciseHint(): React.JSX.Element | null {
  const t = useT();
  const off = useOffice((s) => s.env?.hooks.installed === false);
  if (!off) return null;
  return (
    <p className="ao-hint" data-testid="precise-hint">
      <Icon name="info" size={14} />
      <span>
        {t('wdg.preciseHint')}{' '}
        <button type="button" className="ao-link-btn" onClick={() => officeActions().openDialog({ kind: 'settings', tab: 'hooks' })}>
          {t('wdg.preciseLink')}
        </button>
      </span>
    </p>
  );
}

function ErrorCard({ agent, entries }: { agent: AgentSnapshot; entries: TimelineEntry[] | null }): React.JSX.Element {
  const t = useT();
  // the registry keeps the message that ended the turn; the timeline is the fallback
  const message = agent.lastError ?? latestError(entries);
  return (
    <Card tone="error" className="ao-error-card">
      <SectionTitle icon="warning">{t('detail.errorTitle')}</SectionTitle>
      {message ? <ClippedText text={message} lines={4} className="ao-error-msg" /> : null}
    </Card>
  );
}

function WaitingCard({ agent: a, locale }: { agent: AgentSnapshot; locale: Locale }): React.JSX.Element {
  const t = useT();
  const w = a.waiting;
  const reason = w?.reason ?? 'unknown';
  const approval = w?.approval;
  const canApprove = !!approval && a.capabilities.canApprove;
  // a guessed wait is not dressed as a certain one (TRUST.md §2.4, §2.6): pale amber, "可能在等你",
  // and no reason tag (the reason itself is a guess)
  const guess = !!w && !w.certain;
  return (
    <Card tone={guess ? 'maybeWaiting' : 'waiting'} className="ao-waiting">
      <SectionTitle
        icon={reason === 'permission' ? 'lock' : reason === 'question' ? 'chat' : 'bell'}
        aside={guess ? null : <span className="ao-reason">{t(`reason.${reason}`)}</span>}
      >
        {guess ? t('wdg.level.maybeWaiting') : t('detail.waitingTitle')}
      </SectionTitle>
      <p className="ao-waiting-phrase">
        {w && !w.certain
          ? maybePhrase(waitingPhrase(reason, approval?.toolName ?? a.currentTool?.name, locale), locale)
          : waitingPhrase(reason, approval?.toolName ?? a.currentTool?.name, locale)}
      </p>
      {w?.message ? <ClippedText text={w.message} lines={4} className="ao-waiting-msg" /> : null}
      {canApprove && approval ? (
        <ApprovalBox agentId={a.id} approval={approval} locale={locale} />
      ) : (
        <p className="ao-hint">
          <Icon name="info" size={14} />
          {w && !w.certain ? t('detail.uncertain') : t('detail.waitingCli')}
        </p>
      )}
      {w && !w.certain ? <PreciseHint /> : null}
    </Card>
  );
}

function prettyJson(v: unknown): string {
  try {
    const s = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
    return s.length > 6000 ? `${s.slice(0, 6000)}\n…` : s;
  } catch {
    return String(v);
  }
}

function ApprovalBox({ agentId, approval, locale }: { agentId: string; approval: ApprovalRequest; locale: Locale }): React.JSX.Element {
  const t = useT();
  const [showInput, setShowInput] = useState(false);
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const json = useMemo(() => prettyJson(approval.input), [approval.input]);

  useEffect(() => {
    // a new request id resets the box
    setSent(null);
    setDenying(false);
    setReason('');
    setShowInput(false);
  }, [approval.requestId]);

  const respond = async (decision: Parameters<typeof window.office.respondApproval>[2], label: string): Promise<void> => {
    setBusy(true);
    try {
      await window.office.respondApproval(agentId, approval.requestId, decision);
      setSent(label);
    } catch (err) {
      toastError(err, locale);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ao-approval" data-testid="approval">
      <div className="ao-approval-head">
        <span className="ao-approval-tool">
          <Icon name="terminal" size={14} />
          {t('approval.title', { tool: approval.toolName })}
        </span>
      </div>
      <div className="ao-approval-summary" title={approval.summary}>
        <code>{approval.summary}</code>
      </div>
      <button type="button" className="ao-disclosure" aria-expanded={showInput} onClick={() => setShowInput((v) => !v)}>
        <Icon name={showInput ? 'chevronDown' : 'chevronRight'} size={14} />
        {showInput ? t('approval.hideInput') : t('approval.showInput')}
      </button>
      {showInput ? <pre className="ao-json">{json}</pre> : null}

      {sent ? (
        <div className="ao-approval-sent">
          <Icon name="check" size={14} />
          {t('approval.sent')} · {sent}
        </div>
      ) : denying ? (
        <div className="ao-deny-box">
          <input
            className="ao-input"
            value={reason}
            data-autofocus
            autoFocus
            maxLength={500}
            placeholder={t('approval.denyReason')}
            aria-label={t('approval.denyReason')}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void respond({ behavior: 'deny', message: reason.trim() || undefined }, t('approval.deny'));
              if (e.key === 'Escape') {
                e.stopPropagation();
                setDenying(false);
              }
            }}
          />
          <div className="ao-approval-buttons">
            <button type="button" className="ao-btn ghost sm" onClick={() => setDenying(false)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="ao-btn danger sm"
              disabled={busy}
              onClick={() => void respond({ behavior: 'deny', message: reason.trim() || undefined }, t('approval.deny'))}
            >
              {t('approval.confirmDeny')}
            </button>
          </div>
        </div>
      ) : (
        <div className="ao-approval-buttons">
          <button type="button" className="ao-btn approve" disabled={busy} onClick={() => void respond({ behavior: 'allow' }, t('approval.allow'))} data-testid="approve">
            <Icon name="check" size={14} />
            {t('approval.allow')}
          </button>
          <button type="button" className="ao-btn" disabled={busy} onClick={() => void respond({ behavior: 'allow', always: true }, t('approval.always'))}>
            {t('approval.always')}
          </button>
          <button type="button" className="ao-btn ghost danger-text" disabled={busy} onClick={() => setDenying(true)}>
            <Icon name="close" size={14} />
            {t('approval.deny')}
          </button>
        </div>
      )}
    </div>
  );
}

const TODO_ICON: Record<TodoItem['status'], IconName> = {
  pending: 'todo',
  in_progress: 'play',
  completed: 'todoDone'
};

function TodosCard({ todos }: { todos: TodoItem[] }): React.JSX.Element {
  const t = useT();
  const done = todos.filter((x) => x.status === 'completed').length;
  return (
    <Card className="ao-todos">
      <SectionTitle icon="list" aside={<span className="ao-count-chip">{t('detail.todosCount', { done, total: todos.length })}</span>}>
        {t('detail.todos')}
      </SectionTitle>
      <div className="ao-todo-progress" aria-hidden="true">
        <span style={{ width: `${(done / Math.max(1, todos.length)) * 100}%` }} />
      </div>
      <ul className="ao-todo-list">
        {todos.map((td, i) => (
          <li key={i} className={`todo-${td.status}`}>
            <Icon name={TODO_ICON[td.status]} size={14} />
            <span>{td.status === 'in_progress' && td.activeForm ? td.activeForm : td.content}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function TaskCard({ text }: { text: string }): React.JSX.Element {
  const t = useT();
  return (
    <Card className="ao-task">
      <SectionTitle icon="user">{t('detail.task')}</SectionTitle>
      <ClippedText text={text} lines={3} />
    </Card>
  );
}

function LastTextCard({ text }: { text: string }): React.JSX.Element {
  const t = useT();
  const [open, setOpen] = useState(false);
  const long = text.length > 280 || text.split('\n').length > 6;
  return (
    <Card className="ao-last-text">
      <SectionTitle icon="chat">{t('detail.lastText')}</SectionTitle>
      <div className={`ao-clip${long && !open ? ' is-clipped' : ''}`}>
        <Markdown text={text} />
      </div>
      {long ? (
        <button type="button" className="ao-more" onClick={() => setOpen((v) => !v)}>
          {open ? t('common.showLess') : t('common.showMore')}
        </button>
      ) : null}
    </Card>
  );
}

/** Plain text clipped to N lines with an expand toggle. */
export function ClippedText({ text, lines = 3, className }: { text: string; lines?: number; className?: string }): React.JSX.Element {
  const t = useT();
  const [open, setOpen] = useState(false);
  const long = text.length > lines * 60 || text.split('\n').length > lines;
  return (
    <div className={className}>
      <p className={`ao-clip-text${long && !open ? ' is-clipped' : ''}`} style={{ WebkitLineClamp: long && !open ? lines : undefined }}>
        {text}
      </p>
      {long ? (
        <button type="button" className="ao-more" onClick={() => setOpen((v) => !v)}>
          {open ? t('common.showLess') : t('common.showMore')}
        </button>
      ) : null}
    </div>
  );
}

function StatsCard({ agent: a }: { agent: AgentSnapshot }): React.JSX.Element {
  const t = useT();
  const u = a.usage;
  const c = a.counters;
  const tokens: [MessageKey, number][] = [
    ['stats.input', u.input],
    ['stats.output', u.output],
    ['stats.cacheRead', u.cacheRead],
    ['stats.cacheWrite', u.cacheWrite]
  ];
  const counters: [MessageKey, number, IconName][] = [
    ['stats.toolCalls', c.toolCalls, 'gear'],
    ['stats.edits', c.edits, 'pencil'],
    ['stats.commands', c.commands, 'terminal'],
    ['stats.errors', c.errors, 'warning'],
    ['stats.turns', c.turns, 'refresh']
  ];
  return (
    <Card className="ao-stats">
      <SectionTitle icon="coin">{t('detail.stats')}</SectionTitle>
      <div className="ao-token-grid">
        {tokens.map(([k, v]) => (
          <div key={k} className="ao-token-cell" title={formatCount(v)}>
            <span className="ao-stat-label">{t(k)}</span>
            <b>{formatTokens(v)}</b>
          </div>
        ))}
      </div>
      <div className="ao-counter-grid">
        {counters.map(([k, v, icon]) => (
          <div key={k} className={`ao-counter-cell${k === 'stats.errors' && v > 0 ? ' is-bad' : ''}`}>
            <Icon name={icon} size={7} />
            <span className="ao-stat-label">{t(k)}</span>
            <b>{formatCount(v)}</b>
          </div>
        ))}
      </div>
    </Card>
  );
}

function InternsCard({ agent, locale }: { agent: AgentSnapshot; locale: Locale }): React.JSX.Element | null {
  const t = useT();
  const agents = useOffice((s) => s.agents);
  const order = useOffice((s) => s.order);
  const kids = useMemo(
    () => order.map((id) => agents[id]).filter((x): x is AgentSnapshot => !!x && x.parentId === agent.id),
    [agents, order, agent.id]
  );
  if (kids.length === 0) return null;
  return (
    <Card className="ao-interns">
      <SectionTitle icon="user">{t('detail.interns')}</SectionTitle>
      <ul>
        {kids.map((k) => (
          <li key={k.id}>
            <button type="button" className="ao-intern" onClick={() => officeActions().select(k.id, { focus: true })}>
              <AgentAvatar agent={k} size={24} status={toneOf(k)} />
              <span className="ao-intern-name">{k.displayName}</span>
              <span className="ao-intern-phrase">{agentPhrase(k, locale)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/* ------------------------------------------------------------------ timeline */

const TL_ICON: Record<TimelineEntry['kind'], IconName> = {
  prompt: 'user',
  text: 'chat',
  tool: 'gear',
  status: 'dot',
  subagent: 'user',
  error: 'warning',
  approval: 'lock'
};

function useTimeline(agent: AgentSnapshot): { entries: TimelineEntry[] | null; failed: boolean } {
  const [entries, setEntries] = useState<TimelineEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const req = useRef(0);
  const lastFetch = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const id = agent.id;

  const fetchNow = (): void => {
    const n = ++req.current;
    lastFetch.current = Date.now();
    window.office.getTimeline(id).then(
      (list) => {
        if (n !== req.current) return;
        setEntries(list);
        setFailed(false);
      },
      () => {
        if (n === req.current) setFailed(true);
      }
    );
  };

  // reset + fetch on selection change
  useEffect(() => {
    setEntries(null);
    setFailed(false);
    fetchNow();
    return () => {
      req.current++;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [id]);

  // refresh (throttled to 1/s) whenever this agent updates
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const wait = 1000 - (Date.now() - lastFetch.current);
    if (wait <= 0) fetchNow();
    else if (!timer.current) {
      timer.current = setTimeout(() => {
        timer.current = null;
        fetchNow();
      }, wait);
    }
  }, [agent.lastActivityAt, agent.status, agent.statusSince, agent.currentTool?.id, agent.currentTool?.endedAt]);

  return { entries, failed };
}

function TimelineCard({
  timeline: { entries, failed },
  locale,
  agent
}: {
  timeline: { entries: TimelineEntry[] | null; failed: boolean };
  locale: Locale;
  agent: AgentSnapshot;
}): React.JSX.Element {
  // (WP9) tools without a result are "running" only within the agent's current, active turn
  const activeSince = agent.status === 'working' || agent.status === 'waiting' ? (agent.turnStartedAt ?? 0) : Number.POSITIVE_INFINITY;
  const t = useT();
  const [showAll, setShowAll] = useState(false);
  const now = useNow(1000);
  // newest first; entries recorded in the same millisecond keep their real order (the later one on top)
  const sorted = useMemo(
    () => (entries ? entries.map((e, i) => ({ e, i })).sort((a, b) => b.e.at - a.e.at || b.i - a.i).map(({ e }) => e) : []),
    [entries]
  );
  const visible = showAll ? sorted : sorted.slice(0, 40);
  // the tool the agent asks permission for has not started: not drawn as running (TRUST.md §2.5)
  const awaitingId = useMemo(() => awaitingToolEntry(sorted, agent), [sorted, agent]);

  return (
    <Card className="ao-timeline-card">
      <SectionTitle icon="clock" aside={entries ? <span className="ao-count-chip">{entries.length}</span> : null}>
        {t('detail.timeline')}
      </SectionTitle>
      {failed ? (
        <p className="ao-muted">{t('detail.timelineFailed')}</p>
      ) : entries === null ? (
        <p className="ao-muted">{t('common.loading')}</p>
      ) : sorted.length === 0 ? (
        <p className="ao-muted">{t('detail.timelineEmpty')}</p>
      ) : (
        <ol className="ao-timeline">
          {visible.map((e) => (
            <TimelineRow key={e.id} entry={e} locale={locale} now={now} active={e.at >= activeSince} agent={agent} awaiting={e.id === awaitingId} />
          ))}
        </ol>
      )}
      {sorted.length > 40 ? (
        <button type="button" className="ao-more" onClick={() => setShowAll((v) => !v)}>
          {showAll ? t('common.showLess') : t('common.showMore')}
        </button>
      ) : null}
    </Card>
  );
}

function TimelineRow({
  entry: e,
  locale,
  now,
  active,
  agent,
  awaiting
}: {
  entry: TimelineEntry;
  locale: Locale;
  now: number;
  active: boolean;
  agent: AgentSnapshot;
  /** this is the tool the agent is asking permission for */
  awaiting: boolean;
}): React.JSX.Element {
  const t = useT();
  const tool = e.tool;
  const icon = tool ? (ACTIVITY_ICON[tool.activity] ?? 'gear') : TL_ICON[e.kind];
  const denied = tool?.denied === true;
  const isError = e.kind === 'error' || (tool?.isError === true && !denied);
  // (WP9) a tool without a result is only "running" while its agent still works / waits and has
  // been heard from lately; a silent agent's open tool reads "no news since HH:MM" (the last
  // evidence), in grey; the tool waiting for approval reads 等你授权, with no ring and no timer
  const rowState = tool ? toolRowState(tool, { active, unconfirmedSince: agent.unconfirmedSince, awaitingApproval: awaiting }) : 'ended';
  const running = rowState === 'running';
  const silent = rowState === 'silent';
  const note = toolRowNote(rowState, agent);
  const outcome = denied
    ? t('tl.denied')
    : tool?.isError
      ? t('tl.failed')
      : note
        ? t(note.key, note.time !== undefined ? { time: formatClock(note.time) } : undefined)
        : null;
  let text: ReactNode = e.text;
  // (WP9) a guessed wait is worded as a guess (可能在等你), never as 等你处理
  // a turn that ended is logged as that, not "刚完成" (the list and the pill call it 空闲 / 交付待看)
  if (e.kind === 'status' && e.status) {
    const key = statusLineKey(e);
    text = key === 'tl.statusMaybe' ? t('tl.statusMaybe') : e.status === 'done' ? t('tl.turnEnded') : t('tl.status', { status: statusLabel(e.status, locale) });
  }
  const iconTone = e.status ? (e.uncertain && e.status === 'waiting' ? 'maybeWaiting' : e.status) : null;
  return (
    <li
      className={`tl-row kind-${e.kind}${isError ? ' is-error' : ''}${denied ? ' is-denied' : ''}${running ? ' is-running' : ''}${silent ? ' is-silent' : ''}${rowState === 'awaiting' ? ' is-awaiting' : ''}`}
    >
      <time className="tl-time" dateTime={new Date(e.at).toISOString()} title={formatDateTime(e.at, locale)}>
        {formatClock(e.at)}
      </time>
      <span className={`tl-icon${iconTone ? ` st-${iconTone}` : ''}`}>
        <Icon name={icon} size={14} />
      </span>
      <div className="tl-body">
        {tool ? (
          <>
            <div className="tl-tool">
              <code>{tool.name}</code>
              <span className="tl-dur">
                {running ? formatDuration(now - tool.startedAt, locale) : tool.endedAt && !denied ? formatDuration(tool.endedAt - tool.startedAt, locale) : ''}
              </span>
              {isError ? <Icon name="warning" size={7} className="tl-err" /> : null}
              {outcome ? (
                <span className={`tl-outcome${denied ? ' is-denied' : isError ? ' is-error' : ''}`} data-testid="tl-outcome">
                  {outcome}
                </span>
              ) : null}
            </div>
            <div className="tl-text" title={tool.summary}>
              {tool.summary || e.text}
            </div>
          </>
        ) : (
          <div className={`tl-text${e.kind === 'prompt' ? ' is-prompt' : ''}`} title={typeof text === 'string' ? text : undefined}>
            {e.kind === 'prompt' ? <b className="tl-you">{t('tl.you')}</b> : null}
            {text}
          </div>
        )}
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ composer */

function Composer({ agent, locale }: { agent: AgentSnapshot; locale: Locale }): React.JSX.Element {
  const t = useT();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const shortcut = modEnter(window.office.platform);
  // (v0.2.1) who receives the message is written out above the box, with the department
  const staff = useStaffOf(agent);
  const dept = useOffice((s) => departmentById(s.staff, agent.departmentId ?? staff?.departmentId));

  useEffect(() => setText(''), [agent.id]);

  const send = async (): Promise<void> => {
    const msg = text.trim();
    if (!msg || sending) return;
    setSending(true);
    try {
      await window.office.sendMessage(agent.id, msg);
      setText('');
    } catch (err) {
      toastError(err, locale);
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="ao-composer"
      data-testid="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="ao-composer-to" data-testid="composer-to">
        <AgentAvatar agent={agent} size={18} />
        <span>{dept ? t('composer.toDept', { name: agent.displayName, dept: dept.name }) : t('composer.to', { name: agent.displayName })}</span>
      </div>
      <textarea
        className="ao-input"
        rows={2}
        value={text}
        disabled={sending}
        maxLength={20000}
        placeholder={t('composer.placeholder', { name: agent.displayName })}
        aria-label={t('composer.placeholder', { name: agent.displayName })}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="ao-composer-bar">
        <span className="ao-kbd-hint">{t('composer.hint', { shortcut })}</span>
        <button
          type="submit"
          className="ao-btn primary sm"
          disabled={sending || !text.trim()}
          title={t('composer.hint', { shortcut })}
          data-testid="composer-send"
        >
          <Icon name="send" size={14} />
          {sending ? t('composer.sending') : t('composer.send')}
        </button>
      </div>
    </form>
  );
}
