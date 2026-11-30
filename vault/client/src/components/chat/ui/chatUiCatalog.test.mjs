#!/usr/bin/env node
// node client/src/components/chat/ui/chatUiCatalog.test.mjs — SSE/catalog parsing, no DOM.

import assert from 'node:assert/strict';
import { applyActionState, parseA2uiEvent, resolveBinding, validateEnvelope } from './chatUiCatalog.mjs';

const envelope = () => ({
  version: 'v1.0',
  surfaceId: 'vault-session-9-12',
  catalogId: 'vault-chat-cards',
  components: [
    {
      id: 'task-card',
      type: 'VaultTaskCard',
      props: {
        title: { '@path': '/title' },
        taskId: { '@path': '/taskId' },
        completed: { '@path': '/completed' },
        priority: { '@path': '/priority' },
        dueDate: { '@path': '/dueDate' },
        notes: { '@path': '/notes' },
      },
      children: ['toggle-complete', 'open-task'],
      '@accessibility': { label: 'Suggested task' },
    },
    {
      id: 'toggle-complete',
      type: 'VaultButton',
      props: { label: 'Mark complete', icon: 'check', call: { '@call': 'toggleTaskComplete' } },
      '@accessibility': { label: 'Mark complete' },
    },
    {
      id: 'open-task',
      type: 'VaultButton',
      props: { label: 'Open task', icon: 'external-link', call: { '@call': 'openTask' } },
    },
  ],
  dataModel: {
    '/title': 'Send the quote',
    '/taskId': 31,
    '/messageId': 12,
    '/completed': false,
    '/priority': 'medium',
    '/dueDate': null,
    '/notes': null,
  },
});

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('an SSE a2ui event is parsed into a validated envelope', () => {
  const value = parseA2uiEvent({ a2ui: envelope(), sessionId: 'session-9' });
  assert.ok(value);
  assert.strictEqual(value.surfaceId, 'vault-session-9-12');
  assert.strictEqual(value.dataModel['/taskId'], 31);
});

test('ordinary SSE events and malformed a2ui never produce a card', () => {
  assert.strictEqual(parseA2uiEvent({ delta: 'hello' }), null);
  assert.strictEqual(parseA2uiEvent({ usage: { inputTokens: 1 } }), null);
  assert.strictEqual(parseA2uiEvent({ a2ui: { ...envelope(), version: 'v0.8' } }), null);
  const unknown = envelope();
  unknown.components.push({ id: 'raw', type: 'RawHtml', props: {}, children: [] });
  assert.strictEqual(parseA2uiEvent({ a2ui: unknown }), null);
  const extra = envelope();
  extra.components[0].props.dangerouslySetInnerHTML = { __html: '<script>alert(1)</script>' };
  assert.strictEqual(validateEnvelope(extra).ok, false);
  const badSurface = envelope();
  badSurface.surfaceId = 'session-9-12';
  assert.strictEqual(parseA2uiEvent({ a2ui: badSurface }), null);
});

test('bindings resolve only from the allowlisted data model', () => {
  const value = envelope();
  assert.strictEqual(resolveBinding({ '@path': '/title' }, value.dataModel), 'Send the quote');
  assert.strictEqual(resolveBinding('literal', value.dataModel), 'literal');
  assert.strictEqual(resolveBinding({ '@path': '/../password' }, value.dataModel), undefined);
});

test('the renderer state update stays valid and does not mutate the original', () => {
  const value = envelope();
  const next = applyActionState(value, { completed: true, taskId: 31 });
  assert.strictEqual(next.dataModel['/completed'], true);
  assert.strictEqual(value.dataModel['/completed'], false);
  assert.strictEqual(next.components[1].props.label, 'Reopen task');
  assert.strictEqual(validateEnvelope(next).ok, true);
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try { await fn(); console.log(`  ok   ${name}`); }
    catch (err) { failed += 1; console.log(`  FAIL ${name}: ${err.message}`); }
  }
  console.log(failed ? `chatUiCatalog.mjs: ${failed} failed` : 'chatUiCatalog.mjs tests passed');
  process.exit(failed ? 1 : 0);
})();
