import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../../utils/apiClient';
import useToastStore from '../../../store/toastStore';
import { applyActionState, validateEnvelope } from './chatUiCatalog.mjs';
import VaultTaskCard from './VaultTaskCard';
import VaultButton from './VaultButton';

// The registry is the whole client catalog. If a type is not here (or the envelope fails the
// same strict validator the server uses), nothing renders — unknown components fail closed.
const REGISTRY = {
  VaultTaskCard,
  VaultButton,
};

export default function ChatUiSurface({ uiData, messageId, enabled = false }) {
  const [envelope, setEnvelope] = useState(() => (enabled ? validateEnvelope(uiData).value : null));
  const [pending, setPending] = useState(false);
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);

  useEffect(() => {
    setEnvelope(enabled ? validateEnvelope(uiData).value : null);
  }, [enabled, uiData]);

  if (!enabled || !envelope) return null;

  const onAction = async (actionName, context) => {
    if (pending || !actionName) return;
    setPending(true);
    try {
      const res = await api.post('/api/chat/a2ui/action', {
        surfaceId: envelope.surfaceId,
        messageId: messageId || envelope.dataModel['/messageId'],
        actionName,
        context,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        addToast(body.error || 'Could not complete that action.', 'error');
        return;
      }
      if (body.uiData) setEnvelope(applyActionState(body.uiData, body.state));
      if (actionName === 'openTask') navigate('/tasks');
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
