import React from 'react';
import Tooltip from '../../Tooltip';
import { useIcon } from '../../../providers/IconProvider';
import { resolveBinding } from './chatUiCatalog.mjs';

// Trusted Vault button rendered from a catalog-validated envelope. It never receives markup or
// arbitrary props from the model: only a label, an allowlisted icon and an allowlisted call.
export default function VaultButton({ component, dataModel, onAction, pending }) {
  const getIcon = useIcon();
  const label = resolveBinding(component.props?.label, dataModel);
  const icon = resolveBinding(component.props?.icon, dataModel);
  const actionName = component.props?.call?.['@call'];
  const tip = component['@accessibility']?.description || component['@accessibility']?.label || (typeof label === 'string' ? label : 'Run action');

  return (
    <Tooltip text={tip}>
      <button
        type="button"
        disabled={pending}
        onClick={() => onAction(actionName, { taskId: dataModel['/taskId'] })}
        aria-label={component['@accessibility']?.label || (typeof label === 'string' ? label : undefined)}
        className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium transition-opacity duration-200 hover:opacity-70 disabled:opacity-50"
        style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}
      >
        {icon ? getIcon(icon, { size: 12 }) : null}
        <span>{typeof label === 'string' ? label : ''}</span>
      </button>
    </Tooltip>
  );
}
