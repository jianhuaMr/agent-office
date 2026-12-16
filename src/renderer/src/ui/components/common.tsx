/** Shared presentational components: avatar, status pill, badges, switch, segmented control. */
import { memo, useId, type ReactNode } from 'react';
import type { AppearanceOverride } from '@shared/staff';
import type { AttentionLevel } from '@shared/attention';
import type { AgentKind, AgentOrigin, AgentSnapshot, AgentStatus, Locale } from '@shared/types';
import { renderAvatarDataUrl } from '../../engine';
import { toneLabel, toneOf } from '../../store/selectors';
import { useStaffOf, useT } from '../hooks';
import { Icon, type IconName } from './Icon';

/* ------------------------------------------------------------------ avatar */

const avatarCache = new Map<string, string>();

/** Pixel avatar data URL, memoized per seed/kind/scale/colorHint/wardrobe (the engine draws on canvas). */
export function avatarUrl(seed: number, kind: AgentKind = 'main', scale = 3, colorHint?: number, appearance?: AppearanceOverride): string {
  const key = `${seed}|${kind}|${scale}|${colorHint ?? ''}|${appearance ? JSON.stringify(appearance) : ''}`;
  let url = avatarCache.get(key);
  if (url === undefined) {
    try {
      url = renderAvatarDataUrl(seed, { kind, scale, colorHint, appearance });
    } catch {
      url = '';
    }
    if (avatarCache.size > 400) avatarCache.clear();
    avatarCache.set(key, url);
  }
  return url;
}

export const Avatar = memo(function Avatar({
  seed,
  kind = 'main',
  size = 32,
  colorHint,
  status,
  className,
  appearance
}: {
  seed: number;
  kind?: AgentKind;
  size?: number;
  colorHint?: number;
  /** (WP12) the person's wardrobe override */
  appearance?: AppearanceOverride;
  /** draws a small dot at the bottom-right: (WP9) pass the attention level (toneOf), not the raw status */
  status?: DotTone;
  className?: string;
}): React.JSX.Element {
  const scale = Math.max(1, Math.round(size / 16));
  const src = avatarUrl(seed, kind, scale, colorHint, appearance);
  return (
    <span
      className={`ao-avatar${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size }}
      data-status={status}
    >
      {src ? <img src={src} alt="" width={size} height={size} draggable={false} /> : null}
      {status ? <span className={`ao-avatar-dot st-${status}`} /> : null}
    </span>
  );
});

/** (WP12) An agent's avatar in their own clothes (the person's wardrobe override, if any). */
export function AgentAvatar({
  agent,
  size,
  status,
  className
}: {
  agent: Pick<import('@shared/types').AgentSnapshot, 'id' | 'staffId' | 'avatarSeed' | 'kind'>;
  size?: number;
  status?: DotTone;
  className?: string;
}): React.JSX.Element {
  const staff = useStaffOf(agent);
  return <Avatar seed={agent.avatarSeed} kind={agent.kind} size={size} status={status} className={className} appearance={staff?.appearance} />;
}

/* ------------------------------------------------------------------ status */

/** (WP9) a status or, preferably, an attention level (toneOf): the legend colour of `legend.ts` */
export type DotTone = AgentStatus | AttentionLevel;

export function StatusDot({ status, pulse }: { status: DotTone; pulse?: boolean }): React.JSX.Element {
  return <span className={`ao-dot st-${status}${pulse ? ' is-pulsing' : ''}`} aria-hidden="true" />;
}

/**
 * (WP9) The status pill of an agent: colour, dot and word all follow its attention level (TRUST.md
 * §2.6) — an unseen delivery is blue 交付待看 (also when the agent is idle or resting), a finished turn
 * already seen is calm, a guessed wait pale amber with "?", silence grey 暂时无法确认.
 */
export function StatusPill({ agent, locale, suffix }: { agent: AgentSnapshot; locale: Locale; suffix?: string }): React.JSX.Element {
  const tone = toneOf(agent);
  const uncertain = tone === 'maybeWaiting' || tone === 'unconfirmed';
  return (
    <span className={`ao-pill st-${tone}`} data-level={tone}>
      <StatusDot status={tone} pulse={tone === 'waiting'} />
      <span>{toneLabel(agent, locale)}</span>
      {uncertain ? <span className="ao-pill-q">?</span> : null}
      {suffix ? <span className="ao-pill-suffix">{suffix}</span> : null}
    </span>
  );
}

export function OriginBadge({ origin }: { origin: AgentOrigin }): React.JSX.Element {
  const t = useT();
  return <span className={`ao-badge origin-${origin}`}>{t(`origin.${origin}`)}</span>;
}

export function Badge({
  children,
  tone = 'neutral',
  icon,
  title
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'teal' | 'warning' | 'danger' | 'violet';
  icon?: IconName;
  title?: string;
}): React.JSX.Element {
  return (
    <span className={`ao-badge tone-${tone}`} title={title}>
      {icon ? <Icon name={icon} size={7} /> : null}
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ inputs */

export function Switch({
  checked,
  onChange,
  label,
  disabled
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`ao-switch${checked ? ' is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="ao-switch-knob" />
    </button>
  );
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  size = 'md'
}: {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  label: string;
  size?: 'sm' | 'md';
}): React.JSX.Element {
  return (
    <div className={`ao-segmented size-${size}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          className={o.value === value ? 'is-active' : undefined}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Label + description on the left, control on the right. */
export function SettingRow({
  label,
  description,
  children,
  htmlFor
}: {
  label: string;
  description?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
}): React.JSX.Element {
  return (
    <div className="ao-setting-row">
      <div className="ao-setting-text">
        <label className="ao-setting-label" htmlFor={htmlFor}>
          {label}
        </label>
        {description ? <div className="ao-setting-desc">{description}</div> : null}
      </div>
      <div className="ao-setting-control">{children}</div>
    </div>
  );
}

export function SwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <SettingRow label={label} description={description}>
      <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} />
    </SettingRow>
  );
}

/** Small section title inside panels/cards. */
export function SectionTitle({
  icon,
  children,
  aside
}: {
  icon?: IconName;
  children: ReactNode;
  aside?: ReactNode;
}): React.JSX.Element {
  return (
    <div className="ao-section-title">
      {icon ? <Icon name={icon} size={14} /> : null}
      <span>{children}</span>
      {aside ? <span className="ao-section-aside">{aside}</span> : null}
    </div>
  );
}

/** Copyable one-line command. */
export function CommandLine({ command, onCopy }: { command: string; onCopy: () => void }): React.JSX.Element {
  const t = useT();
  const id = useId();
  return (
    <div className="ao-cmd">
      <code id={id}>{command}</code>
      <button type="button" className="ao-btn ghost sm" onClick={onCopy} aria-describedby={id}>
        <Icon name="copy" size={14} />
        {t('common.copy')}
      </button>
    </div>
  );
}
