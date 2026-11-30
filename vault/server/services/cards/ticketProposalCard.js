'use strict';

// The ticket proposal card (docs/cards.md): Tickets' Fill in with AI shows the AI's draft as a card above the New ticket form. Nothing is
// saved until the person presses Confirm, which creates the ticket from the draft the SERVER stored in vault_cards (never from what the
// browser sends). Edit in form is handled in the page (it fills the form as before). Once created, the card shows only Open ticket.
// Same envelope and rule as the other cards; browser copy client/src/components/cards/ticketProposalCard.mjs (cards.test.js checks drift).

const { PROTOCOL_VERSION, CATALOG_ID, COMPONENT_TYPES } = require('../chatUiCatalog');
const { isPlainObject, exactKeys, positiveId, shortText, sameShape, SURFACE_ID_RE, DATE_RE, PRIORITIES, TYPES } = require('./ticketCard');

const CARD_TYPE = 'VaultTicketProposalCard';
const BUTTON_TYPE = COMPONENT_TYPES.BUTTON;
const ACTIONS = Object.freeze(['confirmProposal', 'editProposal', 'openTicket']);
// handled in the page, never sent to the server
const LOCAL_ACTIONS = Object.freeze(['editProposal']);
const ICONS = Object.freeze(['check', 'edit', 'external-link']);
const PROPS = Object.freeze(['title', 'type', 'priority', 'dueDate', 'clientName', 'description', 'ticketId']);
const DATA_KEYS = Object.freeze(['/title', '/type', '/priority', '/dueDate', '/clientId', '/clientName', '/description', '/ticketId', '/messageId']);
const MAX_DESCRIPTION = 8000;
const fail = (error) => ({ ok: false, value: null, error });

/** Not yet created: Confirm and Edit in form. Created: Open ticket. */
function buttonsFor(created) {
  const b = (id, label, icon, call, description) => ({ id, type: BUTTON_TYPE, props: { label, icon, call: { '@call': call } }, '@accessibility': { label, description } });
  return created
    ? [b('open-ticket', 'Open ticket', 'external-link', 'openTicket', 'Open the new ticket')]
    : [b('confirm', 'Confirm', 'check', 'confirmProposal', 'Create this ticket now, as shown'),
      b('edit', 'Edit in form', 'edit', 'editProposal', 'Put this into the form below to change it before you create it')];
}

/** draft: { title, type, priority, dueDate, clientId, clientName, description }, plus ticketId once created. `surface` names it. */
function buildProposalEnvelope({ surface, number, draft }) {
  const buttons = buttonsFor(!!draft.ticketId);
  return {
    version: PROTOCOL_VERSION,
    surfaceId: `vault-${surface}-${number}`,
    catalogId: CATALOG_ID,
    components: [
      {
        id: 'ticket-proposal', type: CARD_TYPE,
        props: Object.fromEntries(PROPS.map((p) => [p, { '@path': `/${p}` }])),
        children: buttons.map((x) => x.id),
        '@accessibility': { label: 'Proposed ticket', description: 'The ticket the AI drafted. Nothing is saved until you press Confirm.' },
      },
      ...buttons,
    ],
    dataModel: {
      '/title': draft.title, '/type': draft.type, '/priority': draft.priority, '/dueDate': draft.dueDate || null, '/clientId': draft.clientId || null,
      '/clientName': draft.clientName || null, '/description': draft.description || '', '/ticketId': draft.ticketId || null, '/messageId': number,
    },
  };
}

function validDataModel(d) {
  if (!isPlainObject(d) || !exactKeys(d, DATA_KEYS)) return false;
  return shortText(d['/title'], 200) && TYPES.includes(d['/type']) && PRIORITIES.includes(d['/priority'])
    && (d['/dueDate'] === null || (typeof d['/dueDate'] === 'string' && DATE_RE.test(d['/dueDate'])))
    && (d['/clientId'] === null || positiveId(d['/clientId'])) && (d['/clientName'] === null || shortText(d['/clientName'], 200))
    && typeof d['/description'] === 'string' && d['/description'].length <= MAX_DESCRIPTION
    && (d['/ticketId'] === null || positiveId(d['/ticketId'])) && positiveId(d['/messageId']);
}

const draftOf = (d) => ({ title: d['/title'], type: d['/type'], priority: d['/priority'], dueDate: d['/dueDate'], clientId: d['/clientId'],
  clientName: d['/clientName'], description: d['/description'], ticketId: d['/ticketId'] });

function validateProposalEnvelope(value) {
  if (!isPlainObject(value) || !exactKeys(value, ['version', 'surfaceId', 'catalogId', 'components', 'dataModel'])) return fail('Invalid proposal card');
  if (value.version !== PROTOCOL_VERSION || value.catalogId !== CATALOG_ID) return fail('Unknown UI catalog');
  const m = typeof value.surfaceId === 'string' && value.surfaceId.length <= 200 ? SURFACE_ID_RE.exec(value.surfaceId) : null;
  if (!m) return fail('Invalid surfaceId');
  if (!validDataModel(value.dataModel)) return fail('Invalid UI dataModel');
  if (Number(m[2]) !== value.dataModel['/messageId']) return fail('surfaceId and number disagree');
  const expected = buildProposalEnvelope({ surface: m[1], number: value.dataModel['/messageId'], draft: draftOf(value.dataModel) });
  if (!sameShape(value.components, expected.components)) return fail('Invalid UI components');
  return { ok: true, value, error: null };
}

/** The card once the ticket exists: the same draft with its ticket number, showing only Open ticket. */
function applyProposalState(envelope, state) {
  const m = SURFACE_ID_RE.exec(envelope.surfaceId);
  return buildProposalEnvelope({ surface: m[1], number: envelope.dataModel['/messageId'], draft: { ...draftOf(envelope.dataModel), ticketId: state.ticketId } });
}

module.exports = { CARD_TYPE, ACTIONS, LOCAL_ACTIONS, ICONS, buttonsFor, draftOf, buildProposalEnvelope, validateProposalEnvelope, applyProposalState };
