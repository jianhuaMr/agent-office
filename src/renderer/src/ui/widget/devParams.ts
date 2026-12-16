/**
 * Widget UI states for screenshots in the browser mock (`widget.html?mock=w5&form=roster&hover=0`).
 * Only read when `window.office` is the browser mock — never inside Electron.
 *   hover=<i>     hover card on the i-th employee (attention order)
 *   quick=<i>     quick card on the i-th employee
 *   pillOpen=1    pill: the "needs me" list expanded
 *   wall=light|dark|photo   paint a wallpaper behind the widget (legibility checks)
 */
export interface WidgetDevParams {
  hover?: number;
  quick?: number;
  pillOpen: boolean;
  wall?: 'light' | 'dark' | 'photo';
}

function isMock(): boolean {
  const o = (typeof window !== 'undefined' ? (window as unknown as { office?: object }).office : undefined) ?? {};
  return 'simulation' in o;
}

export function readWidgetDevParams(): WidgetDevParams {
  if (typeof location === 'undefined' || !isMock()) return { pillOpen: false };
  const p = new URLSearchParams(location.search);
  const idx = (k: string): number | undefined => {
    const v = p.get(k);
    return v !== null && /^\d+$/.test(v) ? Number(v) : undefined;
  };
  const wall = p.get('wall');
  return {
    hover: idx('hover'),
    quick: idx('quick'),
    pillOpen: p.get('pillOpen') === '1',
    wall: wall === 'light' || wall === 'dark' || wall === 'photo' ? wall : undefined
  };
}
