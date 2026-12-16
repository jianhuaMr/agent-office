/**
 * In-app toasts (top-right of the office): max 3, auto-dismiss, click selects the agent.
 * `besideDrawer`: the narrow-layout drawer is open, so they sit left of it (above its scrim).
 */
import { useEffect, useRef, useState } from 'react';
import { localizeFeed } from '../../i18n/agentText';
import { officeActions, useOffice, type Toast } from '../../store/store';
import { useT } from '../hooks';
import { AgentAvatar } from './common';
import { Icon, type IconName } from './Icon';

const DISMISS_MS = 6000;

const ICON: Record<Toast['level'], IconName> = {
  info: 'info',
  success: 'check',
  warning: 'bell',
  maybe: 'bell',
  error: 'warning'
};

export function Toasts({ besideDrawer = false }: { besideDrawer?: boolean }): React.JSX.Element {
  const toasts = useOffice((s) => s.toasts);
  return (
    <div className={`ao-toasts${besideDrawer ? ' is-beside-drawer' : ''}`} aria-live="polite" data-testid="toasts">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

function ToastItem({ toast }: { toast: Toast }): React.JSX.Element {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const agent = useOffice((s) => (toast.agentId ? s.agents[toast.agentId] : undefined));
  const [hover, setHover] = useState(false);
  const remaining = useRef(DISMISS_MS);
  const startedAt = useRef(Date.now());

  useEffect(() => {
    if (hover) return;
    startedAt.current = Date.now();
    const timer = setTimeout(() => officeActions().dismissToast(toast.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(1200, remaining.current - (Date.now() - startedAt.current));
    };
  }, [hover, toast.id]);

  const title =
    toast.feed?.kind === 'waiting'
      ? // (WP9) a guessed wait is headed as a guess
        toast.level === 'maybe'
        ? t('toast.maybeWaiting')
        : t('toast.waiting')
      : toast.feed?.kind === 'error'
        ? t('toast.error')
        : toast.feed?.kind === 'finished'
          ? t('toast.finished')
          : null;
  const body = toast.feed ? localizeFeed(toast.feed, locale) : (toast.text ?? '');
  const clickable = !!agent;

  const onClick = (): void => {
    if (!agent) return;
    officeActions().select(agent.id, { focus: true });
    officeActions().dismissToast(toast.id);
  };

  return (
    <div
      className={`ao-toast lv-${toast.level}${clickable ? ' is-clickable' : ''}`}
      role="status"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button type="button" className="ao-toast-main" onClick={onClick} disabled={!clickable}>
        {agent ? (
          <AgentAvatar agent={agent} size={32} />
        ) : (
          <span className="ao-toast-icon">
            <Icon name={ICON[toast.level]} size={14} />
          </span>
        )}
        <span className="ao-toast-text">
          {title ? <b>{title}</b> : null}
          <span>{body}</span>
        </span>
      </button>
      <button
        type="button"
        className="ao-toast-close"
        onClick={() => officeActions().dismissToast(toast.id)}
        aria-label={t('toast.dismiss')}
        title={t('toast.dismiss')}
      >
        <Icon name="close" size={7} />
      </button>
    </div>
  );
}
