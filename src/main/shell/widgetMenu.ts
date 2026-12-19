/**
 * Pure model of the widget's native context menu (docs/WIDGET.md §5): optional agent items
 * (the agent under the cursor), then the general menu — Form ▸, Mark all seen, Open office,
 * Focus ▸, Size ▸, Always on top, Click-through, Hide widget, Quit. Electron-free (unit-tested);
 * windows.ts / index.ts turn it into a `Menu`.
 */
import { sourceOf } from '@shared/sources';
import type { AgentSnapshot, Locale, WidgetForm } from '@shared/types';
import { t } from './i18n';

export const WIDGET_FORMS: readonly WidgetForm[] = ['office', 'roster', 'pill'];

export type WidgetMenuAction =
  | { type: 'agentDetail'; agentId: string }
  /** `at`: the Delivery.at the menu was built for (only that one, or older, is cleared) */
  | { type: 'agentAck'; agentId: string; at?: number }
  | { type: 'agentCopyResume'; agentId: string }
  | { type: 'agentResume'; agentId: string }
  | { type: 'form'; form: WidgetForm }
  /**
   * `seen`: the deliveries on display when the menu was built (agentId -> Delivery.at). Only these
   * are marked seen; one that appears while the menu is open stays unseen, whatever its turn time.
   */
  | { type: 'ackAll'; seen: Readonly<Record<string, number>> }
  | { type: 'openOffice' }
  | { type: 'focus'; until: number | null }
  | { type: 'scale'; scale: number }
  | { type: 'toggleAlwaysOnTop' }
  | { type: 'toggleClickThrough' }
  | { type: 'hide' }
  | { type: 'quit' };

export type WidgetMenuItem =
  | { kind: 'header'; label: string }
  | { kind: 'item'; label: string; action: WidgetMenuAction; enabled?: boolean }
  | { kind: 'radio'; label: string; action: WidgetMenuAction; checked: boolean }
  | { kind: 'check'; label: string; action: WidgetMenuAction; checked: boolean }
  | { kind: 'submenu'; label: string; items: WidgetMenuItem[] }
  | { kind: 'separator' };

export interface WidgetMenuInput {
  locale: Locale;
  now: number;
  /** agent under the cursor (right click on an employee) */
  agent?: AgentSnapshot;
  form: WidgetForm;
  scale: number;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  focusUntil?: number;
  /** unseen deliveries on display (agentId -> Delivery.at): "Mark all seen" marks exactly these */
  deliveries: Readonly<Record<string, number>>;
}

/** End of the local day containing `now` (next local midnight). */
export function endOfLocalDay(now: number): number {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

/** Focus mode is on while `focusUntil` lies in the future. */
export function isFocusActive(focusUntil: number | undefined, now: number): boolean {
  return typeof focusUntil === 'number' && focusUntil > now;
}

function clockLabel(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** '&' starts a mnemonic in Windows/Linux menus. */
function esc(s: string): string {
  return s.replace(/&/g, '&&');
}

export function buildWidgetMenuModel(input: WidgetMenuInput): WidgetMenuItem[] {
  const { locale, now } = input;
  const items: WidgetMenuItem[] = [];
  const a = input.agent;
  if (a) {
    const resumable = a.origin !== 'demo';
    const name = a.displayName.length > 40 ? `${a.displayName.slice(0, 39)}…` : a.displayName;
    items.push(
      { kind: 'header', label: esc(resumable ? name : t(locale, 'tray.demoName', { name })) },
      { kind: 'item', label: t(locale, 'wmenu.agentDetail'), action: { type: 'agentDetail', agentId: a.id } },
      { kind: 'item', label: t(locale, 'wmenu.agentAck'), action: { type: 'agentAck', agentId: a.id, ...(a.delivery ? { at: a.delivery.at } : {}) }, enabled: !!a.delivery },
      { kind: 'item', label: t(locale, 'wmenu.agentCopyResume'), action: { type: 'agentCopyResume', agentId: a.id }, enabled: resumable },
      // (v0.3.0) only a session that runs in a terminal is continued in one
      ...(resumable && sourceOf(a) === 'terminal'
        ? [{ kind: 'item' as const, label: t(locale, 'wmenu.agentResume'), action: { type: 'agentResume' as const, agentId: a.id } }]
        : []),
      { kind: 'separator' }
    );
  }

  const focusOn = isFocusActive(input.focusUntil, now);
  const focusItems: WidgetMenuItem[] = [];
  if (focusOn && input.focusUntil !== undefined) {
    focusItems.push({ kind: 'header', label: t(locale, 'wmenu.focusUntil', { time: clockLabel(input.focusUntil) }) });
  }
  focusItems.push(
    { kind: 'item', label: t(locale, 'wmenu.focus30'), action: { type: 'focus', until: now + 30 * 60_000 } },
    { kind: 'item', label: t(locale, 'wmenu.focus60'), action: { type: 'focus', until: now + 60 * 60_000 } },
    { kind: 'item', label: t(locale, 'wmenu.focusToday'), action: { type: 'focus', until: endOfLocalDay(now) } },
    { kind: 'radio', label: t(locale, 'wmenu.focusOff'), action: { type: 'focus', until: null }, checked: !focusOn }
  );

  items.push(
    {
      kind: 'submenu',
      label: t(locale, 'wmenu.form'),
      items: WIDGET_FORMS.map((form) => ({
        kind: 'radio' as const,
        label: t(locale, `wmenu.form.${form}`),
        action: { type: 'form' as const, form },
        checked: input.form === form
      }))
    },
    { kind: 'item', label: t(locale, 'wmenu.ackAll'), action: { type: 'ackAll', seen: { ...input.deliveries } }, enabled: Object.keys(input.deliveries).length > 0 },
    { kind: 'item', label: t(locale, 'wmenu.openOffice'), action: { type: 'openOffice' } },
    { kind: 'separator' },
    { kind: 'submenu', label: focusOn ? t(locale, 'wmenu.focusOn') : t(locale, 'wmenu.focus'), items: focusItems },
    {
      kind: 'submenu',
      label: t(locale, 'wmenu.size'),
      items: [1, 2, 3].map((scale) => ({
        kind: 'radio' as const,
        label: t(locale, `wmenu.size.${scale}` as 'wmenu.size.1'),
        action: { type: 'scale' as const, scale },
        checked: input.scale === scale
      }))
    },
    { kind: 'check', label: t(locale, 'wmenu.alwaysOnTop'), action: { type: 'toggleAlwaysOnTop' }, checked: input.alwaysOnTop },
    { kind: 'check', label: t(locale, 'wmenu.clickThrough'), action: { type: 'toggleClickThrough' }, checked: input.clickThrough },
    { kind: 'separator' },
    { kind: 'item', label: t(locale, 'wmenu.hide'), action: { type: 'hide' } },
    { kind: 'item', label: t(locale, 'wmenu.quit'), action: { type: 'quit' } }
  );
  return items;
}

/** Labels of the model as an indented outline (E2E log / tests). */
export function outlineWidgetMenu(items: readonly WidgetMenuItem[], depth = 0): string[] {
  const out: string[] = [];
  const pad = '  '.repeat(depth);
  for (const it of items) {
    if (it.kind === 'separator') out.push(`${pad}---`);
    else if (it.kind === 'submenu') {
      out.push(`${pad}${it.label} >`);
      out.push(...outlineWidgetMenu(it.items, depth + 1));
    } else if (it.kind === 'radio' || it.kind === 'check') out.push(`${pad}${it.checked ? '[x]' : '[ ]'} ${it.label}`);
    else if (it.kind === 'item' && it.enabled === false) out.push(`${pad}(${it.label})`);
    else out.push(`${pad}${it.label}`);
  }
  return out;
}
