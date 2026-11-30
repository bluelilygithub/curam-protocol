import React from 'react';
import { useIcon } from '../../providers/IconProvider';
import { resolveBinding } from './cardCatalog.mjs';

// The ticket card (docs/cards.md). Same look as the task card; every colour comes from the Vault theme vars.
const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting', done: 'Done' };
const TYPE_LABEL = { client: 'Client work', bug: 'Bug', admin: 'Admin', idea: 'Idea' };

export default function VaultTicketCard({ component, dataModel, children }) {
  const getIcon = useIcon();
  const v = (k) => resolveBinding(component.props?.[k], dataModel);
  const title = v('title');
  const status = v('status');
  const priority = v('priority');
  const dueDate = v('dueDate');
  const clientName = v('clientName');

  return (
    <section
      aria-label={component['@accessibility']?.label || 'Ticket'}
      className="mt-2 p-3 rounded-xl border max-w-lg"
      style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5" style={{ color: 'var(--color-primary)' }}>
          {getIcon(status === 'done' ? 'check-circle' : 'ticket', { size: 15 })}
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium leading-snug">
            {typeof title === 'string' ? title : ''}
            <span className="ml-1.5 text-xs font-normal" style={{ color: 'var(--color-muted)' }}>#{v('ticketId')}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--color-muted)' }}>
            <span className="inline-flex items-center gap-1">
              {getIcon(status === 'done' ? 'check-circle' : 'circle', { size: 11 })}
              {STATUS_LABEL[status] || ''}
            </span>
            <span>{TYPE_LABEL[v('type')] || ''}</span>
            {priority ? <span className="capitalize">{priority} priority</span> : null}
            {dueDate ? <span className="inline-flex items-center gap-1">{getIcon('calendar', { size: 11 })}{dueDate}</span> : null}
            {typeof clientName === 'string' && clientName ? <span>{clientName}</span> : null}
          </div>
        </div>
      </div>
      {children?.length ? <div className="mt-3 flex flex-wrap gap-2">{children}</div> : null}
    </section>
  );
}
