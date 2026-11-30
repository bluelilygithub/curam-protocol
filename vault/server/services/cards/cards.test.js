'use strict';
// node server/services/cards/cards.test.js   (no database): the kit's registry, and the browser's card checks match the server's.
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const serverCatalog = require('../chatUiCatalog');
const kinds = require('./kinds/task');

(async () => {
  const client = await import(pathToFileURL(path.join(__dirname, '../../../client/src/components/cards/cardCatalog.mjs')).href);
  // the same allowlists on both sides, or a card the server makes could be refused (or a forged one drawn) in the browser
  for (const key of ['PROTOCOL_VERSION', 'CATALOG_ID']) assert.equal(client[key], serverCatalog[key], `${key} matches`);
  assert.deepEqual({ ...client.COMPONENT_TYPES }, { ...serverCatalog.COMPONENT_TYPES }, 'component types match');
  assert.deepEqual([...client.ALLOWED_ACTIONS].sort(), [...serverCatalog.ALLOWED_ACTIONS].sort(), 'actions match');
  assert.deepEqual([...client.ALLOWED_ICONS].sort(), [...serverCatalog.ALLOWED_ICONS].sort(), 'icons match');
  // a card built on the server passes the browser's check, and a changed one fails it
  const env = serverCatalog.buildTaskCardEnvelope({ sessionId: 's1', messageId: 7, card: { taskId: 3, title: 'Renew rego', completed: false, priority: 'high', dueDate: '2026-12-15', notes: null } });
  assert.equal(client.validateEnvelope(env).ok, true);
  assert.equal(client.validateEnvelope({ ...env, catalogId: 'other' }).ok, false);
  // the task kind: every button it runs is one the catalog allows, and a button must name the card's own task
  assert.ok(kinds.actions.every((a) => serverCatalog.ALLOWED_ACTIONS.includes(a)));
  assert.equal(kinds.contextOk(env, { taskId: 3 }), true);
  assert.equal(kinds.contextOk(env, { taskId: 4 }), false);
  assert.equal(kinds.contextOk(env, { taskId: '3' }), false);
  const cards = require('./index');
  assert.equal(cards.kindOf(env).name, 'task');
  assert.equal(cards.kindOf({ components: [{ type: 'Unknown' }] }), null);
  assert.equal(cards.validate({ components: [{ type: 'Unknown' }] }).ok, false);
  // the ticket card: the browser copy (ticketCard.mjs) has the same rules as the server's
  const serverTicket = require('./ticketCard');
  const clientTicket = await import(pathToFileURL(path.join(__dirname, '../../../client/src/components/cards/ticketCard.mjs')).href);
  for (const key of ['PROTOCOL_VERSION', 'CATALOG_ID']) assert.equal(clientTicket[key], serverCatalog[key], `ticket ${key} matches`);
  assert.equal(clientTicket.COMPONENT_TYPES.BUTTON, serverCatalog.COMPONENT_TYPES.BUTTON);
  for (const key of ['CARD_TYPE', 'STATUSES', 'PRIORITIES', 'TYPES', 'ACTIONS', 'ICONS', 'ACTION_STATUS']) assert.deepEqual(clientTicket[key], serverTicket[key], `ticket ${key} matches`);
  const ticket = (status) => ({ ticketId: 5, title: 'Form broken', status, priority: 'high', type: 'bug', dueDate: null, clientName: null });
  for (const status of serverTicket.STATUSES) {
    const t = serverTicket.buildTicketCardEnvelope({ sessionId: 's1', messageId: 9, ticket: ticket(status) });
    assert.deepEqual(clientTicket.buildTicketCardEnvelope({ sessionId: 's1', messageId: 9, ticket: ticket(status) }), t, `same card for ${status}`);
    assert.equal(client.validateCard(t).ok, true, `browser accepts a ${status} ticket card`);
    assert.equal(cards.kindOf(t).name, 'ticket');
    assert.equal(cards.validate(t).ok, true);
  }
  // a done ticket whose status is edited to open (so its buttons no longer match) fails both checks
  const t1 = serverTicket.buildTicketCardEnvelope({ sessionId: 's1', messageId: 9, ticket: ticket('done') });
  const forged = JSON.parse(JSON.stringify(t1)); forged.dataModel['/status'] = 'open';
  assert.equal(cards.validate(forged).ok, false); assert.equal(client.validateCard(forged).ok, false);
  const ticketKind = require('./kinds/ticket');
  assert.equal(ticketKind.contextOk(t1, { ticketId: 5 }), true);
  assert.equal(ticketKind.contextOk(t1, { ticketId: 6 }), false);
  assert.equal(ticketKind.contextOk(t1, { taskId: 5 }), false);
  // chat tools: tickets only for people who can use Tickets
  const chatTools = require('./chatTools');
  assert.deepEqual(chatTools.enabledKinds({ visualCards: true, tickets: false }), ['task']);
  assert.deepEqual(chatTools.enabledKinds({ visualCards: true, tickets: true }), ['task', 'ticket']);
  assert.deepEqual(chatTools.enabledKinds({ visualCards: false, tickets: true }), []);
  assert.deepEqual(chatTools.names(['task', 'ticket']), ['vault_task', 'vault_ticket']);
  const tool = require('./ticketTool');
  assert.equal(tool.normalizeToolInput({ action: 'create', title: 'x', status: 'done' }), null, 'create cannot set status');
  assert.equal(tool.normalizeToolInput({ action: 'update', ticketId: 3 }), null, 'update needs a field');
  assert.equal(tool.normalizeToolInput({ action: 'lookup', ticketId: 3, title: 'x' }), null);
  assert.deepEqual(tool.normalizeToolInput({ action: 'update', ticketId: 3, status: 'waiting' }), { action: 'update', ticketId: 3, fields: { status: 'waiting' } });
  console.log('cards: all passed');
  process.exit(0); // chatTools loads the task tool, which opens the database pool
})().catch((e) => { console.error(e); process.exit(1); });
