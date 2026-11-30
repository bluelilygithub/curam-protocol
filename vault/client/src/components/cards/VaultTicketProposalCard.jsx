import React from 'react';
import { useIcon } from '../../providers/IconProvider';
import { resolveBinding } from './cardCatalog.mjs';

// The ticket the AI drafted in New ticket, shown as a card above the form (docs/cards.md). Nothing is saved until Confirm.
const TYPE_LABEL = { client: 'Client work', bug: 'Bug', admin: 'Admin', idea: 'Idea' };

export default function VaultTicketProposalCard({ component, dataModel, children }) {
  const getIcon = useIcon();
  const v = (k) => resolveBinding(component.props?.[k], dataModel);
  const ticketId = v('ticketId');
  const description = v('description');
  const dueDate = v('dueDate');
  const clientName = v('clientName');

  return (
    <section
      aria-label={component['@accessibility']?.label || 'Proposed ticket'}
      className="p-3 rounded-xl border"
      style={{ background: 'var(--color-surface)', borderColor: 'var(--color-primary)', color: 'var(--color-text)' }}
    >
      <div className="text-xs font-medium mb-1.5" style={{ color: 'var(--color-muted)' }}>
        {ticketId ? `Created as ticket #${ticketId}` : 'Proposed ticket: nothing is saved until you press Confirm'}
      </div>
      <div className="flex items-start gap-2">
        <span className="mt-0.5" style={{ color: 'var(--color-primary)' }}>{getIcon(ticketId ? 'check-circle' : 'ticket', { size: 15 })}</span>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium leading-snug">{typeof v('title') === 'string' ? v('title') : ''}</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--color-muted)' }}>
            <span>{TYPE_LABEL[v('type')] || ''}</span>
            <span className="capitalize">{v('priority')} priority</span>
            {dueDate ? <span className="inline-flex items-center gap-1">{getIcon('calendar', { size: 11 })}due {dueDate}</span> : null}
            {typeof clientName === 'string' && clientName ? <span>{clientName}</span> : null}
          </div>
          {typeof description === 'string' && description ? (
            <p className="mt-2 text-xs leading-relaxed whitespace-pre-wrap line-clamp-6" style={{ color: 'var(--color-muted)' }}>{description}</p>
          ) : null}
        </div>
      </div>
      {children?.length ? <div className="mt-3 flex flex-wrap gap-2">{children}</div> : null}
    </section>
  );
}
