import React from 'react';
import Tooltip from '../Tooltip';
import { useIcon } from '../../providers/IconProvider';
import { resolveBinding } from './cardCatalog.mjs';

// Trusted Vault button rendered from a catalog-validated envelope. It never receives markup or
// arbitrary props from the model: only a label, an allowlisted icon and an allowlisted call.
// the item a button acts on, by card kind: a ticket, a ticket proposal, a plan step (with its plan), or a task
const contextOf = (d) => (d['/ticketId'] ? { ticketId: d['/ticketId'] }
  : '/description' in d ? {} // a ticket proposal not yet confirmed: the card itself is the draft
  : d['/stepId'] ? { stepId: d['/stepId'], planId: d['/planId'] } : { taskId: d['/taskId'] });

export default function VaultButton({ component, dataModel, onAction, pending }) {
  const getIcon = useIcon();
  const label = resolveBinding(component.props?.label, dataModel);
  const icon = resolveBinding(component.props?.icon, dataModel);
  const actionName = component.props?.call?.['@call'];
  const completed = dataModel?.['/completed'] === true;
  // Older stored envelopes may only have the short button label. Keep an action-aware fallback
  // so the tooltip and accessible name still say what the button actually does.
  const actionTip =
    actionName === 'toggleTaskComplete'
      ? (completed ? 'Reopen this task' : 'Mark this task complete')
      : actionName === 'openTask'
        ? 'Open this task in Tasks'
        : null;
  const tip = component['@accessibility']?.description
    || actionTip
    || component['@accessibility']?.label
    || (typeof label === 'string' ? label : 'Run action');

  return (
    <Tooltip text={tip}>
      <button
        type="button"
        disabled={pending}
        onClick={() => onAction(actionName, contextOf(dataModel))}
        aria-label={tip}
        className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium transition-opacity duration-200 hover:opacity-70 disabled:opacity-50"
        style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}
      >
        {icon ? getIcon(icon, { size: 12 }) : null}
        <span>{typeof label === 'string' ? label : ''}</span>
      </button>
    </Tooltip>
  );
}
