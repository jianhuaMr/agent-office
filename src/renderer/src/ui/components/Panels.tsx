/**
 * (WP10/WP12) The stack of panels over the office (store `ui.panels`): the team view, profiles,
 * the wardrobe, department settings and delivery cards. The top two are drawn (the lower one at
 * level 1, the top one at level 2); Esc and the close button pop the top one.
 */
import { useOffice, type Panel } from '../../store/store';
import { DeliveryCard } from './DeliveryCard';
import { DepartmentPanel } from './DepartmentPanel';
import { ProfilePanel } from './ProfilePanel';
import { TeamPanel } from './TeamPanel';
import { WardrobePanel } from './WardrobePanel';
import './staff.css';

function panelKey(p: Panel): string {
  switch (p.kind) {
    case 'team':
      return 'team';
    case 'profile':
      return `profile:${p.staffId}`;
    case 'wardrobe':
      return `wardrobe:${p.staffId}`;
    case 'department':
      return `department:${p.departmentId}`;
    case 'delivery':
      return `delivery:${p.view.agentId ?? p.view.staffId ?? ''}@${p.view.at}`;
  }
}

function PanelView({ panel: p, level }: { panel: Panel; level: 1 | 2 }): React.JSX.Element {
  switch (p.kind) {
    case 'team':
      return <TeamPanel level={level} />;
    case 'profile':
      return <ProfilePanel staffId={p.staffId} level={level} />;
    case 'wardrobe':
      return <WardrobePanel staffId={p.staffId} level={level} />;
    case 'department':
      return <DepartmentPanel departmentId={p.departmentId} level={level} />;
    case 'delivery':
      return <DeliveryCard view={p.view} level={level} />;
  }
}

export function Panels(): React.JSX.Element | null {
  const panels = useOffice((s) => s.ui.panels);
  if (panels.length === 0) return null;
  const shown = panels.slice(-2);
  return (
    <>
      {shown.map((p, i) => (
        <PanelView key={panelKey(p)} panel={p} level={shown.length === 2 && i === 1 ? 2 : 1} />
      ))}
    </>
  );
}
