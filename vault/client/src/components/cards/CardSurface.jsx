import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../utils/apiClient';
import useToastStore from '../../store/toastStore';
import { applyActionState, validateCard } from './cardCatalog.mjs';
import VaultTaskCard from './VaultTaskCard';
import VaultTicketCard from './VaultTicketCard';
import VaultPlanStepCard from './VaultPlanStepCard';
import VaultButton from './VaultButton';

// The shared visual card (docs/cards.md): any page can show a card the server issued. The registry is the whole client catalog: if a
// type is not here (or the envelope fails the same strict check the server uses), nothing renders. A button posts to the one card
// route, POST /api/cards/action, which checks the card is the person's and acts through the tool's own service.
const REGISTRY = {
  VaultTaskCard,
  VaultTicketCard,
  VaultPlanStepCard,
  VaultButton,
};

const STATUS_TOAST = { startTicket: 'Ticket in progress.', closeTicket: 'Ticket marked done.', reopenTicket: 'Ticket reopened.',
  startStep: 'Step in progress.', finishStep: 'Step marked done.', reopenStep: 'Step reopened.' };

export default function CardSurface({ uiData, enabled = false, onChange }) {
  const [envelope, setEnvelope] = useState(() => (enabled ? validateCard(uiData).value : null));
  const [pending, setPending] = useState(false);
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);

  useEffect(() => {
    setEnvelope(enabled ? validateCard(uiData).value : null);
  }, [enabled, uiData]);

  if (!enabled || !envelope) return null;

  const onAction = async (actionName, context) => {
    if (pending || !actionName) return;
    setPending(true);
    try {
      const res = await api.post('/api/cards/action', { surfaceId: envelope.surfaceId, actionName, context });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        addToast(body.error || 'Could not complete that action.', 'error');
        return;
      }
      if (body.uiData) {
        // ticket and plan-step cards come back rebuilt by the server; a task card has its state applied here
        const rebuilt = body.uiData.dataModel?.['/ticketId'] || body.uiData.dataModel?.['/stepId'];
        const next = rebuilt ? (validateCard(body.uiData).value || envelope) : applyActionState(body.uiData, body.state);
        setEnvelope(next);
        onChange?.(next);
      }
      if (actionName === 'openTask') navigate('/tasks');
      else if (actionName === 'openTicket') navigate(`/tickets/${context.ticketId}`);
      else if (actionName === 'openPlan') navigate(`/plans/${context.planId}`);
      else if (STATUS_TOAST[actionName]) addToast(STATUS_TOAST[actionName], 'success');
      else addToast(body.state?.completed ? 'Task marked complete.' : 'Task reopened.', 'success');
    } catch {
      addToast('Could not reach the server. Try again.', 'error');
    } finally {
      setPending(false);
    }
  };

  const byId = new Map(envelope.components.map((component) => [component.id, component]));
  const card = envelope.components[0];
  const CardComponent = REGISTRY[card.type];
  if (!CardComponent) return null;
  const children = (card.children || []).map((id) => {
    const component = byId.get(id);
    const Component = component ? REGISTRY[component.type] : null;
    if (!Component) return null;
    return (
      <Component
        key={id}
        component={component}
        dataModel={envelope.dataModel}
        onAction={onAction}
        pending={pending}
      />
    );
  }).filter(Boolean);

  return <CardComponent component={card} dataModel={envelope.dataModel}>{children}</CardComponent>;
}
