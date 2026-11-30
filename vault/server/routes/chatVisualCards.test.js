#!/usr/bin/env node
/**
 * SSE side of visual chat cards, through the real /api/chat route with a stand-in Anthropic SDK.
 * Checks that a card is only emitted when the flag is on, that it arrives as `data: {"a2ui": …}`
 * alongside the text deltas, and that the validated envelope is persisted to messages."uiData".
 *
 * Run: DATABASE_URL=postgresql://vault@127.0.0.1:15433/vault_local node server/routes/chatVisualCards.test.js
 */
'use strict';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
if (!process.env.DATABASE_URL) {
  console.log('SKIP chatVisualCards.test.js: set DATABASE_URL to a local Postgres');
  process.exit(0);
}
process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.GEMINI_API_KEY = '';
process.env.DISABLE_EXTERNAL_CRON = 'true';

let replyText = '';
class FakeAnthropic {
  constructor() {
    this.messages = {
      stream: () => (async function* () {
        yield { type: 'message_start', message: { usage: { input_tokens: 5 } } };
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: replyText } };
        yield { type: 'message_delta', usage: { output_tokens: 2 } };
      }()),
      create: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }),
    };
  }
}
const sdkPath = require.resolve('@anthropic-ai/sdk');
require.cache[sdkPath] = { id: sdkPath, filename: sdkPath, loaded: true, exports: FakeAnthropic };

const assert = require('assert');
const http = require('http');
const express = require('express');
const { pool } = require('../db');
const catalog = require('../services/chatUiCatalog');

const run = Date.now();
const ids = { users: [], messages: [], sessions: [], tokens: [] };
let base;
let A;
let B;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const header = req.headers['x-user'];
  req.user = { id: header === 'B' ? B : A, isAdmin: header !== 'B' };
  next();
});
app.use('/api/chat', require('./chat'));

const withCard = 'Here is your task.\n```vault-task-card\n{"taskId":101,"title":"Send the quote","priority":"high"}\n```\nLet me know.';
async function chat(as = 'A') {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user': as },
    body: JSON.stringify({ model: 'claude-sonnet-5-5', sessionId: `session-visual-${as}-${run}`, messages: [{ role: 'user', content: 'Make me a card' }] }),
  });
  const text = await res.text();
  const events = text.split('\n').filter((l) => l.startsWith('data: ') && !l.includes('[DONE]')).map((l) => { try { return JSON.parse(l.slice(6)); } catch { return null; } }).filter(Boolean);
  const sid = `session-visual-${as}-${run}`;
  ids.sessions.push(sid);
  const { rows } = await pool.query('SELECT content, "uiData" FROM messages WHERE "sessionId"=$1 AND role=\'assistant\' ORDER BY id DESC LIMIT 1', [sid]);
  return { status: res.status, events, row: rows[0] };
}

(async () => {
  await new Promise((r) => setTimeout(r, 4000));
  let failed = 0;
  let priorFlag = null;
  const check = (name, fn) => {
    try { fn(); console.log(`  ok   ${name}`); }
    catch (err) { failed += 1; console.log(`  FAIL ${name}: ${err.message}`); }
  };
  try {
    const mk = async (tag, isAdmin) => {
      const { rows } = await pool.query('INSERT INTO users (email,"passwordHash","isAdmin") VALUES ($1,$2,$3) RETURNING id', [`visual-${tag}-${run}@example.test`, 'x', isAdmin]);
      ids.users.push(rows[0].id);
      return rows[0].id;
    };
    A = await mk('a', true);
    B = await mk('b', false);
    for (const u of [A, B]) {
      await pool.query('INSERT INTO settings ("userId", key, value) VALUES ($1,\'vault_models\',$2)', [u, JSON.stringify([{ id: 'claude-sonnet-5-5', name: 'Sonnet', emoji: '', provider: 'anthropic' }])]);
    }
    const server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;

    replyText = withCard;
    const adminRun = await chat('A');
    check('with the flag available, the SSE stream carries one validated a2ui envelope', () => {
      assert.strictEqual(adminRun.status, 200);
      const cards = adminRun.events.filter((e) => e.a2ui);
      assert.strictEqual(cards.length, 1);
      assert.strictEqual(cards[0].a2ui.version, 'v1.0');
      assert.strictEqual(cards[0].a2ui.components[0].type, 'VaultTaskCard');
      assert.strictEqual(catalog.validateEnvelope(cards[0].a2ui).ok, true);
      assert.ok(adminRun.events.some((e) => e.delta), 'text deltas are still streamed');
    });
    check('the raw card block is stripped from the saved Markdown and the envelope is stored', () => {
      assert.ok(!adminRun.row.content.includes('vault-task-card'), adminRun.row.content);
      assert.deepStrictEqual(adminRun.row.uiData, adminRun.events.find((e) => e.a2ui).a2ui);
      assert.match(adminRun.row.content, /Here is your task/);
    });

    const offRun = await chat('B');
    check('with the flag off, no a2ui event is emitted and no uiData is stored', () => {
      assert.strictEqual(offRun.status, 200);
      assert.strictEqual(offRun.events.some((e) => e.a2ui), false);
      assert.strictEqual(offRun.row.uiData, null);
      assert.ok(offRun.row.content.includes('vault-task-card'), 'the text is left alone');
    });

    priorFlag = await pool.query('SELECT value FROM workspace_settings WHERE key=\'feature_chatVisualCards\'');
    await pool.query('INSERT INTO workspace_settings (key,value) VALUES (\'feature_chatVisualCards\',\'true\') ON CONFLICT (key) DO UPDATE SET value=\'true\'');
    const onRun = await chat('B');
    check('switching the workspace flag on enables the card for a member', () => {
      assert.strictEqual(onRun.events.filter((e) => e.a2ui).length, 1);
      assert.deepStrictEqual(onRun.row.uiData, onRun.events.find((e) => e.a2ui).a2ui);
    });
    server.close();
  } finally {
    if (priorFlag?.rows?.length) await pool.query('UPDATE workspace_settings SET value=$1 WHERE key=\'feature_chatVisualCards\'', [priorFlag.rows[0].value]).catch(() => {});
    else await pool.query('DELETE FROM workspace_settings WHERE key=\'feature_chatVisualCards\'').catch(() => {});
    for (const sid of ids.sessions) {
      await pool.query('DELETE FROM messages WHERE "sessionId"=$1', [sid]).catch(() => {});
      await pool.query('DELETE FROM sessions WHERE "sessionId"=$1', [sid]).catch(() => {});
    }
    for (const id of ids.users) await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => {});
    await pool.end();
  }
  console.log(failed ? `chatVisualCards: ${failed} failed` : 'chatVisualCards tests passed');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
