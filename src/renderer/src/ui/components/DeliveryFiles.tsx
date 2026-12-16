/**
 * (WP10) The file list of a delivery (docs/OFFICE.md §2.5 / §2.6), shared by the delivery card
 * and the widget's hover / quick / away cards: type icon, file name, folder (middle-truncated)
 * and [Open] [Show in folder]. Code and scripts are only revealed (with the reason said once);
 * demo files cannot be opened at all. A failure is said on its row ("文件已不在原处").
 * Styles: `.ao-dfiles` in staff.css (main window) and widget.css (widget).
 */
import { useState } from 'react';
import type { DeliveryItem } from '@shared/delivery';
import type { DeliveryRef } from '@shared/ipc';
import { fileActions, folderOf, isDemoPath, middleTruncate } from '../../store/delivery';
import { useT } from '../hooks';
import { failureKey, openDeliveryFile, type OpenProblem } from '../lib/deliveries';
import { KindIcon } from './KindIcon';

export interface DeliveryFilesProps {
  deliveryRef: DeliveryRef;
  items: readonly DeliveryItem[];
  /** demo data: buttons disabled ("演示数据") */
  demo: boolean;
  /** widget: icon 16 px, folder hidden, at most `max` rows */
  compact?: boolean;
  max?: number;
  /** stop clicks from reaching the widget's card handlers */
  stopPropagation?: boolean;
  /** say why buttons are off (demo / reveal only) under the list; default true */
  hint?: boolean;
}

export function DeliveryFiles({ deliveryRef, items, demo, compact, max, stopPropagation, hint = true }: DeliveryFilesProps): React.JSX.Element | null {
  const t = useT();
  const [problems, setProblems] = useState<Record<string, OpenProblem | null>>({});
  const [busy, setBusy] = useState<string | null>(null);
  if (items.length === 0) return null;
  const shown = max !== undefined ? items.slice(0, max) : items;
  const hidden = items.length - shown.length;
  const revealOnly = items.some((i) => !fileActions(i).open);

  const run = async (item: DeliveryItem, action: 'open' | 'reveal'): Promise<void> => {
    setBusy(`${item.path}|${action}`);
    const p = await openDeliveryFile(deliveryRef, item, action);
    setProblems((cur) => ({ ...cur, [item.path]: p }));
    setBusy(null);
  };
  const stop = (e: React.SyntheticEvent): void => {
    if (stopPropagation) e.stopPropagation();
  };

  return (
    <div className={`ao-dfiles${compact ? ' is-compact' : ''}`} data-testid="delivery-files">
      <ul>
        {shown.map((item) => {
          const can = fileActions(item);
          const isDemo = demo || isDemoPath(item.path);
          const folder = folderOf(item.path);
          const problem = problems[item.path];
          return (
            <li key={item.path} className="ao-dfile" data-kind={item.kind} data-testid="delivery-file">
              <KindIcon kind={item.kind} size={compact ? 16 : 24} />
              <span className="ao-dfile-text">
                <b className="ao-dfile-name" title={item.name}>
                  {item.name}
                </b>
                {!compact && folder ? (
                  <span className="ao-dfile-folder" title={folder}>
                    {middleTruncate(folder, 44)}
                  </span>
                ) : null}
                {problem ? (
                  <span className="ao-dfile-problem" role="alert">
                    {t(failureKey(problem.kind), { message: problem.message })}
                  </span>
                ) : null}
              </span>
              <span className="ao-dfile-btns" onClick={stop} onDoubleClick={stop}>
                {can.open ? (
                  <button
                    type="button"
                    className="ao-dbtn is-primary"
                    disabled={isDemo || busy !== null}
                    title={isDemo ? t('dlv.demo') : item.path}
                    data-testid="delivery-open"
                    onClick={(e) => {
                      stop(e);
                      void run(item, 'open');
                    }}
                  >
                    {t('dlv.open')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ao-dbtn"
                  disabled={isDemo || busy !== null}
                  title={isDemo ? t('dlv.demo') : folder || item.path}
                  data-testid="delivery-reveal"
                  onClick={(e) => {
                    stop(e);
                    void run(item, 'reveal');
                  }}
                >
                  {t('dlv.reveal')}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? <p className="ao-dfiles-more">+{hidden}</p> : null}
      {!hint ? null : demo || items.every((i) => isDemoPath(i.path)) ? (
        <p className="ao-dfiles-hint" data-testid="delivery-demo-hint">
          {t('dlv.demoHint')}
        </p>
      ) : revealOnly ? (
        <p className="ao-dfiles-hint">{t('dlv.revealOnly')}</p>
      ) : null}
    </div>
  );
}
