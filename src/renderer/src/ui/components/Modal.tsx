/** Modal dialog shell: backdrop, header, scrollable body, footer; focus in/out handling. */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useT } from '../hooks';
import { Icon, type IconName } from './Icon';

export interface ModalProps {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: IconName;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  className?: string;
  /** stacked above another modal */
  level?: 1 | 2;
  testId?: string;
  /** what gets focus on open: `[data-autofocus]`/first field (default) or the dialog itself */
  initialFocus?: 'auto' | 'dialog';
}

const FOCUSABLE = 'textarea, input:not([type=hidden]), select, button:not([data-modal-close]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  title,
  subtitle,
  icon,
  onClose,
  children,
  footer,
  width = 640,
  className,
  level = 1,
  testId,
  initialFocus = 'auto'
}: ModalProps): React.JSX.Element {
  const t = useT();
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = ref.current;
    const target =
      initialFocus === 'dialog'
        ? el
        : (el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>(FOCUSABLE) ?? el);
    target?.focus({ preventScroll: true });
    return () => prev?.focus({ preventScroll: true });
  }, []);

  // keep Tab inside the dialog
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Tab' || !ref.current) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>(`${FOCUSABLE}, [data-modal-close]`)].filter(
      (n) => !n.hasAttribute('disabled') && n.offsetParent !== null
    );
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className={`ao-modal-backdrop level-${level}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ao-modal-shadow">
      <div
        ref={ref}
        className={`ao-modal${className ? ` ${className}` : ''}`}
        style={{ width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-testid={testId}
      >
        <header className="ao-modal-head">
          {icon ? (
            <span className="ao-modal-icon">
              <Icon name={icon} size={14} />
            </span>
          ) : null}
          <div className="ao-modal-titles">
            <h2 id={titleId}>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="ao-icon-btn" data-modal-close onClick={onClose} aria-label={t('common.close')} title={t('common.close')}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <div className="ao-modal-body">{children}</div>
        {footer ? <footer className="ao-modal-foot">{footer}</footer> : null}
      </div>
      </div>
    </div>
  );
}
