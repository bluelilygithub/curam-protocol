'use strict';

// The shared visual card kit, server side (docs/cards.md). A card is a strictly checked envelope (services/chatUiCatalog.js shape) of
// one known kind. Every card issued is recorded in vault_cards with the tool that showed it (host), so one route can check and act on
// any card: POST /api/cards/action. Each kind (kinds/*.js) says what its buttons do, and does it through that tool's own service.

const kinds = { task: require('./kinds/task'), ticket: require('./kinds/ticket'), planStep: require('./kinds/planStep'), ticketProposal: require('./kinds/ticketProposal') };
const HOSTS = ['chat', 'tickets', 'notes', 'home', 'plans'];

class CardError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** The kind of an envelope (by its first component), or null. */
function kindOf(envelope) {
  const type = envelope && Array.isArray(envelope.components) && envelope.components[0] && envelope.components[0].type;
  return Object.values(kinds).find((k) => k.componentType === type) || null;
}

/** Check an envelope against its kind. { ok, value, error, kind } */
function validate(envelope) {
  const kind = kindOf(envelope);
  if (!kind) return { ok: false, value: null, error: 'Unknown card', kind: null };
  return { ...kind.validate(envelope), kind };
}

/** Record a card a tool has just shown (or update it when the surface is already recorded). Returns the row id. */
async function recordCard(db, { userId, host, hostRef = null, envelope }) {
  if (!HOSTS.includes(host)) throw new CardError('Unknown card host');
  const checked = validate(envelope);
  if (!checked.ok) throw new CardError(checked.error || 'Invalid card');
  const { rows } = await db.query(
    `INSERT INTO vault_cards ("userId", "surfaceId", host, "hostRef", kind, envelope) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT ("userId", "surfaceId") DO UPDATE SET envelope = EXCLUDED.envelope, "updatedAt" = NOW() RETURNING id`,
    [userId, checked.value.surfaceId, host, hostRef, checked.kind.name, JSON.stringify(checked.value)]);
  return rows[0].id;
}

// A chat surface is "vault-<sessionId>-<messageId>"; a chat card made before vault_cards existed is adopted from its message on first use.
async function adoptChatCard(db, userId, surfaceId) {
  const m = /^vault-([A-Za-z0-9_-]+)-([0-9]+)$/.exec(String(surfaceId || ''));
  // only chat messages are adopted; a number beyond a message id (e.g. a ticket proposal's timestamp) cannot be one
  if (!m || Number(m[2]) > 2147483647) return null;
  const { rows } = await db.query(
    `SELECT m.id, m."sessionId", m."uiData" FROM messages m
       LEFT JOIN sessions s ON s."sessionId" = m."sessionId"
       LEFT JOIN projects p ON p.id = m."projectId"
      WHERE m.id = $1 AND m."sessionId" = $2 AND (s."userId" = $3 OR (m."projectId" IS NOT NULL AND p."userId" = $3))`,
    [Number(m[2]), m[1], userId]);
  const row = rows[0];
  if (!row || !row.uiData) return null;
  const checked = validate(row.uiData);
  if (!checked.ok || checked.value.surfaceId !== surfaceId) return null;
  await recordCard(db, { userId, host: 'chat', hostRef: `${row.sessionId}:${row.id}`, envelope: checked.value });
  return loadCard(db, userId, surfaceId);
}

async function loadCard(db, userId, surfaceId) {
  const { rows } = await db.query('SELECT id, "surfaceId", host, "hostRef", kind, envelope FROM vault_cards WHERE "userId" = $1 AND "surfaceId" = $2', [userId, surfaceId]);
  return rows[0] || null;
}

/** The request a card's button sends: exactly { surfaceId, actionName, context } (and messageId from older chat cards). */
function checkActionRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CardError('Invalid action');
  const extra = Object.keys(body).filter((k) => !['surfaceId', 'actionName', 'context', 'messageId'].includes(k));
  if (extra.length) throw new CardError('Invalid action');
  if (typeof body.surfaceId !== 'string' || typeof body.actionName !== 'string' || !body.context || typeof body.context !== 'object') throw new CardError('Invalid action');
  return { surfaceId: body.surfaceId, actionName: body.actionName, context: body.context };
}

/**
 * Run a card's button for this person: the card must be theirs, still valid, the button allowed for its kind and its context must be
 * the card's own item. The kind acts through its tool's own service; the card's new state is saved (and, for a chat card, on its message).
 */
async function act(db, userId, body) {
  const { surfaceId, actionName, context } = checkActionRequest(body);
  const card = (await loadCard(db, userId, surfaceId)) || (await adoptChatCard(db, userId, surfaceId));
  if (!card) throw new CardError('Card not found', 404);
  const checked = validate(card.envelope);
  if (!checked.ok) throw new CardError('Card not found', 404);
  const { kind } = checked;
  if (!kind.actions.includes(actionName)) throw new CardError('That action is not allowed on this card');
  if (!kind.contextOk(checked.value, context, actionName)) throw new CardError('Action context does not match this card', 403);
  const state = await kind.run(db, userId, actionName, context, card);
  if (state && state.notFound) throw new CardError(`${({ task: 'Task', ticket: 'Ticket', planStep: 'Step', ticketProposal: 'Ticket' })[kind.name] || 'Item'} not found`, 404);
  const next = kind.applyState(checked.value, state);
  await db.query('UPDATE vault_cards SET envelope = $3, "updatedAt" = NOW() WHERE id = $1 AND "userId" = $2', [card.id, userId, JSON.stringify(next)]);
  if (card.host === 'chat' && card.hostRef) {
    const [sessionId, messageId] = card.hostRef.split(':');
    await db.query('UPDATE messages SET "uiData" = $1 WHERE id = $2 AND "sessionId" = $3', [JSON.stringify(next), Number(messageId), sessionId]);
  }
  return { ok: true, actionName, surfaceId, state, uiData: next };
}

module.exports = { HOSTS, kinds, kindOf, validate, recordCard, loadCard, act, CardError };
