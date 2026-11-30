import React from 'react';
import { useIcon } from '../../providers/IconProvider';
import { resolveBinding } from './cardCatalog.mjs';

// The plan-step card (docs/cards.md): the step, its plan, its length and where the schedule puts it. Colours come from the theme vars.
const STATUS_LABEL = { todo: 'To do', 'in-progress': 'In progress', done: 'Done' };

export default function VaultPlanStepCard({ component, dataModel, children }) {
  const getIcon = useIcon();
  const v = (k) => resolveBinding(component.props?.[k], dataModel);
  const status = v('status');
  const days = v('durationDays');
  const start = v('start');
  const end = v('end');
  const length = v('isMilestone') === true ? 'Milestone' : `${days} working day${days === 1 ? '' : 's'}`;
  const when = start && end && start !== end ? `${start} to ${end}` : (start || end || null);

  return (
    <section
      aria-label={component['@accessibility']?.label || 'Plan step'}
      className="mt-2 p-3 rounded-xl border max-w-lg"
      style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5" style={{ color: 'var(--color-primary)' }}>
          {getIcon(status === 'done' ? 'check-circle' : 'calendar', { size: 15 })}
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium leading-snug">{typeof v('title') === 'string' ? v('title') : ''}</div>
          <div className="text-xs mt-0.5" style={{ color: 'var(--color-muted)' }}>{typeof v('planTitle') === 'string' ? v('planTitle') : ''}</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--color-muted)' }}>
            <span className="inline-flex items-center gap-1">
              {getIcon(status === 'done' ? 'check-circle' : 'circle', { size: 11 })}
              {STATUS_LABEL[status] || ''}
            </span>
            <span>{length}</span>
            {when ? <span className="inline-flex items-center gap-1">{getIcon('calendar', { size: 11 })}{when}</span> : null}
          </div>
        </div>
      </div>
      {children?.length ? <div className="mt-3 flex flex-wrap gap-2">{children}</div> : null}
    </section>
  );
}
