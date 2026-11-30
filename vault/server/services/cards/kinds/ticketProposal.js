'use strict';

// The ticket proposal card (docs/cards.md). Confirm creates the ticket through Tickets' own create, from the draft stored in vault_cards
// when the card was issued (the browser only names the card), once: the card row is locked and remembers the new ticket, so a second press
// or a second tab gets the same ticket, not another. Edit in form never reaches the server (the page handles it).

const card = require('../ticketProposalCard');
const { canUseTickets } = require('./ticket');

const keysAre = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => k in o);

/**
 * Issue a proposal card for a draft from Fill in with AI and record it (host 'tickets'). Unconfirmed proposals older than 30 days are
 * cleared at the same time, so drafts that were never used do not pile up. Returns the envelope.
 */
async function issue(db, userId, draft) {
  const envelope = card.buildProposalEnvelope({ surface: `tdraft${userId}`, number: Date.now(), draft: { ...draft, ticketId: null } });
  await db.query(`DELETE FROM vault_cards WHERE "userId" = $1 AND host = 'tickets' AND kind = 'ticketProposal'
    AND envelope->'dataModel'->>'/ticketId' IS NULL AND "createdAt" < NOW() - INTERVAL '30 days'`, [userId]);
  await require('../index').recordCard(db, { userId, host: 'tickets', hostRef: null, envelope });
  return envelope;
}

module.exports = {
  name: 'ticketProposal',
  issue,
  componentType: card.CARD_TYPE,
  actions: card.ACTIONS.filter((a) => !card.LOCAL_ACTIONS.includes(a)),
  validate: (envelope) => card.validateProposalEnvelope(envelope),
  // Confirm names nothing (the card is the draft); Open ticket names the ticket this card created
  contextOk: (envelope, context, actionName) => (actionName === 'openTicket'
    ? keysAre(context, ['ticketId']) && envelope.dataModel['/ticketId'] !== null && context.ticketId === envelope.dataModel['/ticketId']
    : keysAre(context, [])),
  async run(db, userId, actionName, context, row) {
    if (!(await canUseTickets(db, userId))) return { notFound: true };
    if (actionName === 'openTicket') return { ticketId: context.ticketId };
    const tickets = require('../../tickets');
    const c = typeof db.connect === 'function' ? await db.connect() : db;
    try {
      await c.query('BEGIN');
      const { rows } = await c.query('SELECT envelope FROM vault_cards WHERE id = $1 AND "userId" = $2 FOR UPDATE', [row.id, userId]);
      if (!rows[0]) { await c.query('ROLLBACK'); return { notFound: true }; }
      const stored = card.validateProposalEnvelope(typeof rows[0].envelope === 'string' ? JSON.parse(rows[0].envelope) : rows[0].envelope);
      if (!stored.ok) { await c.query('ROLLBACK'); return { notFound: true }; }
      const draft = card.draftOf(stored.value.dataModel);
      if (draft.ticketId) { await c.query('COMMIT'); return { ticketId: draft.ticketId, already: true }; }
      const t = await tickets.create(c, userId, { title: draft.title, description: draft.description, type: draft.type, priority: draft.priority,
        dueDate: draft.dueDate, clientId: draft.clientId });
      await c.query('UPDATE vault_cards SET envelope = $2, "updatedAt" = NOW() WHERE id = $1',
        [row.id, JSON.stringify(card.applyProposalState(stored.value, { ticketId: t.id }))]);
      await c.query('COMMIT');
      return { ticketId: t.id };
    } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { if (c !== db) c.release(); }
  },
  applyState: (envelope, state) => card.applyProposalState(envelope, state),
};
