/**
 * (v0.3.0) The words for the signal level (src/shared/signal.ts): a short label and one plain
 * line. The top-bar light and the self-check card both use this, so they say the same thing.
 */
import type { SignalLevel } from '@shared/signal';
import type { TFunction } from '../../i18n';

export function signalText(level: SignalLevel, t: TFunction): { label: string; line: string } {
  return { label: t(`signal.${level}`), line: t(`signal.${level}.line`) };
}
