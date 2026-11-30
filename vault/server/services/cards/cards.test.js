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
  console.log('cards: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
