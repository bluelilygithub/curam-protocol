'use strict';

// The ticket card (docs/cards.md). Tickets are shared: everyone who can use Tickets sees and changes every ticket (services/tickets.js), so
// the check is "this person can use Tickets" (admins always), not ownership. Status buttons change the ticket through Tickets' own update,
// which writes the change to the ticket's history.

const ticketCard = require('../ticketCard');

/** Whether this person can use Tickets: an admin, or the tickets feature is on for them (the same rule as requireFeature('tickets')). */
async function canUseTickets(db, userId) {
  const { rows } = await db.query('SELECT "isAdmin" FROM users WHERE id = $1', [userId]);
  if (!rows[0]) return false;
  if (rows[0].isAdmin) return true;
  const access = await require('../../../middleware/auth').loadFeatureAccess(userId);
  return access && access.tickets === true;
}

module.exports = {
  name: 'ticket',
  componentType: ticketCard.CARD_TYPE,
  actions: [...ticketCard.ACTIONS],
  canUseTickets,
  validate: (envelope) => ticketCard.validateTicketEnvelope(envelope),
  contextOk: (envelope, context) => !!context && Number.isSafeInteger(context.ticketId) && envelope.dataModel['/ticketId'] === context.ticketId,
  async run(db, userId, actionName, context) {
    if (!(await canUseTickets(db, userId))) return { notFound: true };
    const tickets = require('../../tickets');
    let t;
    try { t = await tickets.get(db, context.ticketId); } catch (_) { return { notFound: true }; }
    const target = ticketCard.ACTION_STATUS[actionName];
    if (target && target !== t.status) {
      // Tickets' update locks the row, so it runs in a transaction on one connection
      const c = typeof db.connect === 'function' ? await db.connect() : db;
      try {
        await c.query('BEGIN');
        t = await tickets.update(c, userId, context.ticketId, { status: target });
        await c.query('COMMIT');
      } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { if (c !== db) c.release(); }
    }
    return { ticketId: t.id, status: t.status, title: t.title, priority: t.priority, type: t.type, dueDate: t.dueDate || null };
  },
  applyState: (envelope, state) => ticketCard.applyTicketState(envelope, state),
};
