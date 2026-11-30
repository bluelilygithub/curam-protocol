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
  // the plan-step card: the browser copy (planStepCard.mjs) has the same rules as the server's
  const serverStep = require('./planStepCard');
  const clientStep = await import(pathToFileURL(path.join(__dirname, '../../../client/src/components/cards/planStepCard.mjs')).href);
  for (const key of ['CARD_TYPE', 'STATUSES', 'ACTIONS', 'ICONS', 'ACTION_STATUS']) assert.deepEqual(clientStep[key], serverStep[key], `plan step ${key} matches`);
  const step = (status, more = {}) => ({ stepId: 4, planId: 2, planTitle: 'Smith extension', title: 'Lodge with certifier', status, durationDays: 2, isMilestone: false, start: '2026-12-01', end: '2026-12-02', ...more });
  for (const status of serverStep.STATUSES) {
    const e = serverStep.buildPlanStepCardEnvelope({ sessionId: 's1', messageId: 9, step: step(status) });
    assert.deepEqual(clientStep.buildPlanStepCardEnvelope({ sessionId: 's1', messageId: 9, step: step(status) }), e, `same card for ${status}`);
    assert.equal(client.validateCard(e).ok, true, `browser accepts a ${status} plan step card`);
    assert.equal(cards.kindOf(e).name, 'planStep');
    assert.equal(cards.validate(e).ok, true);
  }
  const milestone = serverStep.buildPlanStepCardEnvelope({ sessionId: 's1', messageId: 9, step: step('todo', { durationDays: 0, isMilestone: true, start: null, end: null }) });
  assert.equal(cards.validate(milestone).ok, true, 'an undated milestone is a valid card');
  const doneStep = serverStep.buildPlanStepCardEnvelope({ sessionId: 's1', messageId: 9, step: step('done') });
  const forgedStep = JSON.parse(JSON.stringify(doneStep)); forgedStep.dataModel['/status'] = 'todo';
  assert.equal(cards.validate(forgedStep).ok, false); assert.equal(client.validateCard(forgedStep).ok, false);
  const stepKind = require('./kinds/planStep');
  assert.equal(stepKind.contextOk(doneStep, { stepId: 4, planId: 2 }), true);
  assert.equal(stepKind.contextOk(doneStep, { stepId: 4, planId: 3 }), false, 'the plan must be the card\'s plan too');
  assert.equal(stepKind.contextOk(doneStep, { stepId: 5, planId: 2 }), false);
  assert.deepEqual(chatTools.enabledKinds({ visualCards: true, tickets: true, plans: true }), ['task', 'ticket', 'planStep']);
  assert.deepEqual(chatTools.enabledKinds({ visualCards: true, tickets: false, plans: true }), ['task', 'planStep']);
  const stepTool = require('./planStepTool');
  assert.equal(stepTool.normalizeToolInput({ action: 'create', title: 'x' }), null, 'a plan must be named');
  assert.equal(stepTool.normalizeToolInput({ action: 'update', planName: 'Smith', stepName: 'Survey' }), null, 'update needs a change');
  assert.equal(stepTool.normalizeToolInput({ action: 'lookup', planName: 'Smith' }), null, 'lookup needs a step');
  assert.equal(stepTool.normalizeToolInput({ action: 'create', planName: 'Smith', title: 'x', status: 'done' }), null, 'create cannot set status');
  assert.equal(stepTool.normalizeToolInput({ action: 'create', planName: 'Smith', title: 'x', waitsOn: ['a', 'b', 'c', 'd', 'e', 'f'] }), null, 'at most 5 waits-on');
  assert.ok(stepTool.normalizeToolInput({ action: 'update', planName: 'Smith', stepName: 'Survey', status: 'done' }));
  const plansList = [{ id: 1, title: 'Smith extension' }, { id: 2, title: 'Smith kitchen' }, { id: 3, title: 'Jones deck' }];
  assert.deepEqual(stepTool.matchByName(plansList, 'smith  EXTENSION').map((p) => p.id), [1], 'exact match ignores case and spaces');
  assert.deepEqual(stepTool.matchByName(plansList, 'Smith').map((p) => p.id), [1, 2], 'two plans match: the tool will ask');
  assert.deepEqual(stepTool.matchByName(plansList, 'deck jones').map((p) => p.id), [3], 'every word, any order');
  assert.deepEqual(stepTool.matchByName(plansList, 'Brown'), []);
  // the ticket proposal card (Tickets' Fill in with AI): browser and server copies agree
  const serverProp = require('./ticketProposalCard');
  const clientProp = await import(pathToFileURL(path.join(__dirname, '../../../client/src/components/cards/ticketProposalCard.mjs')).href);
  for (const key of ['CARD_TYPE', 'ACTIONS', 'LOCAL_ACTIONS', 'ICONS']) assert.deepEqual(clientProp[key], serverProp[key], `proposal ${key} matches`);
  const draft = { title: 'Fix invoice totals for Acme', type: 'bug', priority: 'high', dueDate: '2026-12-05', clientId: 3, clientName: 'Acme', description: 'Totals wrong.\n\nSteps:\n- [ ] Check' };
  for (const ticketId of [null, 41]) {
    const e = serverProp.buildProposalEnvelope({ surface: 'tdraft1', number: 1796000000000, draft: { ...draft, ticketId } });
    assert.deepEqual(clientProp.buildProposalEnvelope({ surface: 'tdraft1', number: 1796000000000, draft: { ...draft, ticketId } }), e);
    assert.equal(client.validateCard(e).ok, true, 'browser accepts the proposal card');
    assert.equal(cards.validate(e).ok, true);
    assert.equal(cards.kindOf(e).name, 'ticketProposal');
  }
  const open = serverProp.buildProposalEnvelope({ surface: 'tdraft1', number: 5, draft: { ...draft, ticketId: null } });
  assert.deepEqual(open.components.slice(1).map((c) => c.props.call['@call']), ['confirmProposal', 'editProposal']);
  const created = serverProp.applyProposalState(open, { ticketId: 41 });
  assert.deepEqual(created.components.slice(1).map((c) => c.props.call['@call']), ['openTicket'], 'once created, only Open ticket');
  const forgedProp = JSON.parse(JSON.stringify(created)); forgedProp.dataModel['/ticketId'] = null;
  assert.equal(cards.validate(forgedProp).ok, false, 'a created card edited back to unconfirmed fails the check');
  const propKind = require('./kinds/ticketProposal');
  assert.ok(!propKind.actions.includes('editProposal'), 'Edit in form is never accepted by the server');
  assert.equal(propKind.contextOk(open, {}, 'confirmProposal'), true);
  assert.equal(propKind.contextOk(open, { title: 'Something else' }, 'confirmProposal'), false, 'Confirm cannot carry changed fields');
  assert.equal(propKind.contextOk(open, { ticketId: 41 }, 'openTicket'), false, 'not created yet');
  assert.equal(propKind.contextOk(created, { ticketId: 41 }, 'openTicket'), true);
  assert.equal(propKind.contextOk(created, { ticketId: 42 }, 'openTicket'), false);
  console.log('cards: all passed');
  process.exit(0); // chatTools loads the task tool, which opens the database pool
})().catch((e) => { console.error(e); process.exit(1); });
