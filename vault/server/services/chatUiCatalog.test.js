#!/usr/bin/env node
'use strict';

// node server/services/chatUiCatalog.test.js — no DB, no network.

const assert = require('assert');
const catalog = require('./chatUiCatalog');

const envelopeFor = (overrides = {}) => {
  const extracted = catalog.extractTaskCard('Here is the task.\n```vault-task-card\n{"taskId":42,"title":"Chase invoice","priority":"high","dueDate":"2026-12-01"}\n```\nDone.');
  assert.ok(extracted, 'valid card block is extracted');
  const envelope = catalog.buildTaskCardEnvelope({ sessionId: 'session-123', messageId: 7, card: extracted.card });
  return { ...envelope, ...overrides };
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('a valid envelope round-trips and the fenced card block is stripped from reply text', () => {
  const extracted = catalog.extractTaskCard('Before.\n```vault-task-card\n{"taskId":9,"title":"Call plumber"}\n```\nAfter.');
  assert.ok(extracted);
  assert.strictEqual(extracted.card.taskId, 9);
  assert.strictEqual(extracted.card.priority, 'medium');
  assert.strictEqual(extracted.card.completed, false);
  assert.strictEqual(extracted.text, 'Before.\n\nAfter.');
  assert.strictEqual(extracted.text.includes('vault-task-card'), false);
  const built = catalog.buildTaskCardEnvelope({ sessionId: 'session-1', messageId: 3, card: extracted.card });
  const checked = catalog.validateEnvelope(built);
  assert.strictEqual(checked.ok, true, checked.error);
  assert.strictEqual(checked.value.surfaceId, 'vault-session-1-3');
  assert.deepStrictEqual(Object.keys(checked.value).sort(), ['catalogId', 'components', 'dataModel', 'surfaceId', 'version']);
});

test('plain replies without a card produce nothing', () => {
  assert.strictEqual(catalog.extractTaskCard('Just a normal answer.'), null);
  assert.strictEqual(catalog.extractTaskCard('```vault-task-card\nnot json\n```'), null);
  assert.strictEqual(catalog.extractTaskCard('```vault-task-card\n{"taskId":1,"title":"ok","onClick":"alert(1)"}\n```'), null);
});

test('unknown components, extra props and unknown actions are rejected', () => {
  assert.strictEqual(catalog.validateEnvelope(envelopeFor()).ok, true);
  const unknownType = envelopeFor();
  unknownType.components[1].type = 'DangerousHtml';
  assert.strictEqual(catalog.validateEnvelope(unknownType).ok, false);

  const extraProp = envelopeFor();
  extraProp.components[0].props.innerHTML = '<img src=x onerror=alert(1)>';
  assert.strictEqual(catalog.validateEnvelope(extraProp).ok, false);

  const extraTop = envelopeFor();
  extraTop.inlineCatalog = { DangerousHtml: {} };
  assert.strictEqual(catalog.validateEnvelope(extraTop).ok, false);

  const badAction = envelopeFor();
  badAction.components[1].props.call = { '@call': 'deleteEverything' };
  assert.strictEqual(catalog.validateEnvelope(badAction).ok, false);

  const badIcon = envelopeFor();
  badIcon.components[1].props.icon = '<script>';
  assert.strictEqual(catalog.validateEnvelope(badIcon).ok, false);

  const badChild = envelopeFor();
  badChild.components[0].children = ['not-a-button'];
  assert.strictEqual(catalog.validateEnvelope(badChild).ok, false);
});

test('invalid surfaceIds and mismatched message ids are rejected', () => {
  for (const surfaceId of ['session-123-7', 'vault-session', 'vault-session-abc', 'vault-../../-7', 'vault-session-7-extra']) {
    assert.strictEqual(catalog.validateEnvelope(envelopeFor({ surfaceId })).ok, false, surfaceId);
  }
  const mismatch = envelopeFor();
  mismatch.dataModel['/messageId'] = 99;
  assert.strictEqual(catalog.validateEnvelope(mismatch).ok, false);
  assert.deepStrictEqual(catalog.parseSurfaceId('vault-session-123-7'), { sessionId: 'session-123', messageId: 7 });
});

test('action requests are validated against the same allowlist', () => {
  const good = { surfaceId: 'vault-session-123-7', messageId: 7, actionName: 'toggleTaskComplete', context: { taskId: 42 } };
  assert.strictEqual(catalog.validateActionRequest(good).ok, true);
  assert.strictEqual(catalog.validateActionRequest({ ...good, actionName: 'dropTable' }).ok, false);
  assert.strictEqual(catalog.validateActionRequest({ ...good, messageId: 8 }).ok, false);
  assert.strictEqual(catalog.validateActionRequest({ ...good, context: { taskId: 42, ownerId: 2 } }).ok, false);
  assert.strictEqual(catalog.validateActionRequest({ ...good, context: { taskId: '42' } }).ok, false);
});

test('applying an action only changes the completed state and the toggle button', () => {
  const envelope = envelopeFor();
  const next = catalog.applyActionState(envelope, { completed: true });
  assert.strictEqual(next.dataModel['/completed'], true);
  assert.strictEqual(envelope.dataModel['/completed'], false, 'the original is not mutated');
  assert.strictEqual(next.components[1].props.label, 'Reopen task');
  assert.strictEqual(next.components[1].props.icon, 'rotate-ccw');
  assert.strictEqual(next.components[2].props.label, 'Open task');
  assert.strictEqual(catalog.validateEnvelope(next).ok, true, 'the stored update is still valid');
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try { await fn(); console.log(`  ok   ${name}`); }
    catch (err) { failed += 1; console.log(`  FAIL ${name}: ${err.message}`); }
  }
  console.log(failed ? `chatUiCatalog: ${failed} failed` : 'chatUiCatalog tests passed');
  process.exit(failed ? 1 : 0);
})();
