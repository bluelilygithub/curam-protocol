import React from 'react';
import { useIcon } from '../../../providers/IconProvider';
import { resolveBinding } from './chatUiCatalog.mjs';

// The pilot card. Layout comes from Tailwind; every colour comes from the six Vault theme vars.
export default function VaultTaskCard({ component, dataModel, children }) {
  const getIcon = useIcon();
  const title = resolveBinding(component.props?.title, dataModel);
  const completed = resolveBinding(component.props?.completed, dataModel) === true;
  const priority = resolveBinding(component.props?.priority, dataModel);
  const dueDate = resolveBinding(component.props?.dueDate, dataModel);
  const notes = resolveBinding(component.props?.notes, dataModel);

  return (
    <section
      aria-label={component['@accessibility']?.label || 'Suggested task'}
      className="mt-2 p-3 rounded-xl border max-w-lg"
      style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5" style={{ color: 'var(--color-primary)' }}>
          {getIcon(completed ? 'check-circle' : 'list-checks', { size: 15 })}
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium leading-snug">{typeof title === 'string' ? title : ''}</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--color-muted)' }}>
            <span className="inline-flex items-center gap-1">
              {getIcon(completed ? 'check-circle' : 'circle', { size: 11 })}
              {completed ? 'Done' : 'To do'}
            </span>
            {priority ? <span className="capitalize">{priority} priority</span> : null}
            {dueDate ? (
              <span className="inline-flex items-center gap-1">
                {getIcon('calendar', { size: 11 })}
                {dueDate}
              </span>
            ) : null}
          </div>
          {typeof notes === 'string' && notes ? (
            <p className="mt-2 text-xs leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--color-muted)' }}>{notes}</p>
          ) : null}
        </div>
      </div>
      {children?.length ? (
        <div className="mt-3 flex flex-wrap gap-2">{children}</div>
      ) : null}
    </section>
  );
}
