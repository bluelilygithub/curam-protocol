#!/usr/bin/env node
/**
 * Live LLM tool calling for visual chat cards, through the real /api/chat route with stand-in
 * Anthropic and Gemini SDKs against local Postgres. Covers:
 *   1. flag on → a vault_task tool call creates/updates/looks up a task owned by the caller,
 *      emits one validated a2ui SSE event, stores uiData, and keeps text deltas;
 *   2. flag off → no tool is exposed to the model, no a2ui event and no uiData;
 *   3. a cross-user task id is refused with no card and no user content in the tool result.
 * The old fenced-JSON prose trigger is deliberately exercised too: it must NOT make a card.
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
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.DISABLE_EXTERNAL_CRON = 'true';

// Which tool call the stubbed model makes on its first turn.
let scenario = { provider: 'anthropic', mode: 'plain', taskId: null };
const captured = {
  anthropicParams: null,
  anthropicFollowup: null,
  geminiConfig: null,
  geminiFollowup: null,
};

const TOOL_TITLE = 'Send the quote';
const PROSE_CARD = `Here is your task.\n\`\`\`vault-task-card\n{"taskId":101,"title":"${TOOL_TITLE}"}\n\`\`\`\nLet me know.`;

function toolArgs() {
  if (scenario.mode === 'create') return { action: 'create', title: TOOL_TITLE, priority: 'high' };
  if (scenario.mode === 'update') return { action: 'update', taskId: scenario.taskId, completed: true };
  if (scenario.mode === 'lookup') return { action: 'lookup', taskId: scenario.taskId };
  if (scenario.mode === 'ticket') return { action: 'create', title: 'Contact form broken', type: 'bug', priority: 'high' };
  if (scenario.mode === 'planStep') return { action: 'create', planName: scenario.planName, title: 'Lodge with certifier', durationDays: 2 };
  return null;
}

function makeAnthropicStream({ content, texts, input = 5, output = 2 }) {
  const iterator = (async function* () {
    yield { type: 'message_start', message: { usage: { input_tokens: input, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } };
    for (const text of texts) yield { type: 'content_block_delta', delta: { type: 'text_delta', text } };
    yield { type: 'message_delta', usage: { output_tokens: output } };
  })();
  return {
    [Symbol.asyncIterator]: () => iterator,
    finalMessage: async () => ({
      id: 'msg_stub', role: 'assistant', model: 'stub', content,
      stop_reason: 'end_turn', usage: { input_tokens: input, output_tokens: output },
    }),
  };
}

class FakeAnthropic {
  constructor() {
    this.messages = {
      stream: (params) => {
        const isFollowup = Array.isArray(params?.messages)
          && params.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b?.type === 'tool_result'));
        if (isFollowup) {
          captured.anthropicFollowup = params;
          return makeAnthropicStream({
            content: [{ type: 'text', text: 'Done — task handled.' }],
            texts: ['Done — ', 'task handled.'], input: 7, output: 3,
          });
        }
        captured.anthropicParams = params;
        if (scenario.mode === 'plain') {
          return makeAnthropicStream({ content: [{ type: 'text', text: PROSE_CARD }], texts: [PROSE_CARD] });
        }
        return makeAnthropicStream({
          content: [
            { type: 'text', text: 'I will handle that. ' },
            { type: 'tool_use', id: 'toolu_test', name: ({ ticket: 'vault_ticket', planStep: 'vault_plan_step' })[scenario.mode] || 'vault_task', input: toolArgs() },
          ],
          texts: ['I will handle that. '],
        });
      },
      create: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }),
    };
  }
}

// Streams each part of the response as its own chunk, as the API does (a function call arrives with its thought signature).
function makeGeminiStream({ response }) {
  const parts = response.candidates[0].content.parts;
  return {
    stream: (async function* () {
      for (const part of parts) yield { text: () => part.text || '', candidates: [{ content: { parts: [part] } }] };
    }()),
    response: Promise.resolve(response),
  };
}

const geminiResponse = (parts) => ({
  candidates: [{ content: { parts } }],
  usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 },
});

const assert = require('assert');

class FakeGemini {
  constructor() {
    this.getGenerativeModel = (config) => {
      // Auto-title/summary background calls also use callModel → getGenerativeModel; keep the
      // first config of each request, which is the real chat stream's configuration.
      if (!captured.geminiConfig) captured.geminiConfig = config;
      return {
        generateContentStream: async ({ contents }) => {
          const last = contents[contents.length - 1];
          if (last.parts.some((part) => part?.functionResponse)) {
            // the follow-up replays the model's turn whole (thought signature included) and answers as the user
            assert.strictEqual(last.role, 'user');
            assert.strictEqual(contents[contents.length - 2].parts.find((p) => p.functionCall)?.thoughtSignature, 'sig');
            captured.geminiFollowup = last.parts;
            return makeGeminiStream({ response: geminiResponse([{ text: 'Done — task handled.' }]) });
          }
          if (scenario.mode === 'plain') {
            return makeGeminiStream({ response: geminiResponse([{ text: PROSE_CARD }]) });
          }
          return makeGeminiStream({
            response: geminiResponse([
              { text: 'I will handle that. ' },
              { functionCall: { name: 'vault_task', args: toolArgs() }, thoughtSignature: 'sig' },
            ]),
          });
        },
      };
    };
  }
}

// Both SDKs must be replaced before chat.js is required (it constructs the Anthropic client at load).
const anthropicPath = require.resolve('@anthropic-ai/sdk');
const geminiPath = require.resolve('@google/generative-ai');
require.cache[anthropicPath] = { id: anthropicPath, filename: anthropicPath, loaded: true, exports: FakeAnthropic };
require.cache[geminiPath] = { id: geminiPath, filename: geminiPath, loaded: true, exports: { GoogleGenerativeAI: FakeGemini } };

const http = require('http');
const express = require('express');
const { pool } = require('../db');
const catalog = require('../services/chatUiCatalog');
const chatUiTools = require('../services/chatUiTools');

const run = Date.now();
const ids = { users: [], sessions: [], tasks: [] };
let base;
let A;
let B;
let chatNo = 0;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const header = req.headers['x-user'];
  req.user = { id: header === 'B' ? B : A, isAdmin: header !== 'B' };
  next();
});
app.use('/api/chat', require('./chat'));

async function chat({ as = 'A', model = 'claude-sonnet-5-5', mode = 'plain', taskId = null, planName = null } = {}) {
  scenario = { provider: model.startsWith('gemini-') ? 'gemini' : 'anthropic', mode, taskId, planName };
  captured.anthropicParams = null;
  captured.anthropicFollowup = null;
  captured.geminiConfig = null;
  captured.geminiFollowup = null;
  const sid = `session-visual-${as}-${run}-${++chatNo}`;
  ids.sessions.push(sid);
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user': as },
    body: JSON.stringify({ model, sessionId: sid, messages: [{ role: 'user', content: 'Make me a card' }] }),
  });
  const text = await res.text();
  const events = text.split('\n')
    .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map((line) => { try { return JSON.parse(line.slice(6)); } catch { return null; } })
    .filter(Boolean);
  const { rows } = await pool.query(
    'SELECT content, "uiData" FROM messages WHERE "sessionId"=$1 AND role=\'assistant\' ORDER BY id DESC LIMIT 1',
    [sid]
  );
  return {
    status: res.status,
    events,
    row: rows[0],
    cards: events.filter((event) => event.a2ui),
    deltas: events.filter((event) => typeof event.delta === 'string'),
    captured: { ...captured },
  };
}

const deltasText = (result) => result.deltas.map((event) => event.delta).join('');
const anthropicToolDefinition = (params) => params?.tools?.find((tool) => tool.name === chatUiTools.TOOL_NAME);
const geminiToolDeclaration = (config) => config?.tools?.find((tool) => tool.functionDeclarations?.some((fn) => fn.name === chatUiTools.TOOL_NAME));

(async () => {
  await new Promise((r) => setTimeout(r, 4000)); // db.js builds the schema on load
  let failed = 0;
  let priorFlag = null;
  const check = (name, fn) => {
    try { fn(); console.log(`  ok   ${name}`); }
    catch (err) { failed += 1; console.log(`  FAIL ${name}: ${err.message}`); }
  };
  const makeUser = async (tag, isAdmin, models) => {
    const { rows } = await pool.query(
      'INSERT INTO users (email,"passwordHash","isAdmin") VALUES ($1,$2,$3) RETURNING id',
      [`visual-${tag}-${run}@example.test`, 'x', isAdmin]
    );
    const id = rows[0].id;
    ids.users.push(id);
    await pool.query(
      'INSERT INTO settings ("userId", key, value) VALUES ($1,\'vault_models\',$2)',
      [id, JSON.stringify(models)]
    );
    return id;
  };
  const makeTask = async (userId, title) => {
    const { rows } = await pool.query(
      'INSERT INTO tasks (title,"userId") VALUES ($1,$2) RETURNING id',
      [title, userId]
    );
    ids.tasks.push(rows[0].id);
    return rows[0].id;
  };

  try {
    priorFlag = await pool.query("SELECT value FROM workspace_settings WHERE key='feature_chatVisualCards'");
    await pool.query("DELETE FROM workspace_settings WHERE key='feature_chatVisualCards'");

    const models = [
      { id: 'claude-sonnet-5-5', name: 'Sonnet', emoji: '', provider: 'anthropic' },
      { id: 'gemini-2.5-flash', name: 'Flash', emoji: '', provider: 'gemini' },
    ];
    A = await makeUser('a', true, models);
    B = await makeUser('b', false, models);

    const server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;

    // ── 0. an admin can use Tickets: vault_ticket is offered too, and a ticket call gives a ticket card ──
    const ticketRun = await chat({ as: 'A', mode: 'ticket' });
    const ticketEnv = ticketRun.cards[0] && ticketRun.cards[0].a2ui;
    const { rows: ticketRows } = ticketEnv ? await pool.query('SELECT title, type, status, "createdBy" FROM tickets WHERE id=$1', [ticketEnv.dataModel['/ticketId']]) : { rows: [] };
    check('Anthropic: vault_ticket and vault_plan_step are offered beside vault_task, and a ticket call creates a ticket and one ticket card', () => {
      // card tools first, then the read-only data tools an admin also gets with figures and charts on (services/chatData)
      assert.deepStrictEqual(ticketRun.captured.anthropicParams.tools.map((t) => t.name).filter((n) => n.startsWith('vault_')), ['vault_task', 'vault_ticket', 'vault_plan_step', 'vault_finance', 'vault_shares']);
      assert.strictEqual(ticketRun.cards.length, 1);
      assert.strictEqual(ticketEnv.components[0].type, 'VaultTicketCard');
      assert.strictEqual(require('../services/cards').validate(ticketEnv).ok, true);
      assert.deepStrictEqual(ticketRun.row.uiData, ticketEnv);
      assert.deepStrictEqual(ticketRows[0], { title: 'Contact form broken', type: 'bug', status: 'open', createdBy: A });
    });
    if (ticketEnv) await pool.query('DELETE FROM tickets WHERE id=$1', [ticketEnv.dataModel['/ticketId']]);

    // ── a plan step from chat: matched by name in the person's own plan, added through Plans, one plan-step card ──
    const { rows: [vp] } = await pool.query(`INSERT INTO plans ("userId", title, "startDate") VALUES ($1,$2,'2026-12-01') RETURNING id`, [A, `Visual plan ${run}`]);
    const stepRun = await chat({ as: 'A', mode: 'planStep', planName: `visual plan ${run}` });
    const stepEnv = stepRun.cards[0] && stepRun.cards[0].a2ui;
    check('Anthropic: a vault_plan_step call adds the step to the named plan and gives one plan-step card', () => {
      assert.strictEqual(stepRun.cards.length, 1);
      assert.strictEqual(stepEnv.components[0].type, 'VaultPlanStepCard');
      assert.strictEqual(require('../services/cards').validate(stepEnv).ok, true);
      assert.deepStrictEqual([stepEnv.dataModel['/planId'], stepEnv.dataModel['/title'], stepEnv.dataModel['/durationDays']], [vp.id, 'Lodge with certifier', 2]);
      assert.deepStrictEqual(stepRun.row.uiData, stepEnv);
    });
    await pool.query('DELETE FROM plans WHERE id=$1', [vp.id]);

    // ── 1. flag on (admin): native Anthropic tool call creates a task ───────────────────
    const created = await chat({ as: 'A', mode: 'create' });
    let createdTaskId = null;
    check('Anthropic: a tool call creates a task owned by the caller and emits one validated card', () => {
      assert.strictEqual(created.status, 200);
      assert.ok(anthropicToolDefinition(created.captured.anthropicParams), 'vault_task was exposed');
      assert.strictEqual(created.cards.length, 1);
      assert.strictEqual(catalog.validateEnvelope(created.cards[0].a2ui).ok, true);
      createdTaskId = created.cards[0].a2ui.dataModel['/taskId'];
      assert.strictEqual(created.cards[0].a2ui.dataModel['/title'], TOOL_TITLE);
      assert.deepStrictEqual(created.row.uiData, created.cards[0].a2ui);
      assert.ok(created.captured.anthropicFollowup, 'one follow-up turn with tool_result was sent');
      assert.strictEqual(deltasText(created).includes('I will handle that.'), true);
      assert.strictEqual(deltasText(created).includes('task handled'), true, 'final prose is streamed');
    });
    if (createdTaskId) {
      const { rows } = await pool.query('SELECT title, status, "userId" FROM tasks WHERE id=$1', [createdTaskId]);
      check('Anthropic: the created task carries the authenticated user id', () => {
        assert.strictEqual(rows[0].title, TOOL_TITLE);
        assert.strictEqual(rows[0].status, 'todo');
        assert.strictEqual(rows[0].userId, A);
      });
    }

    // ── 1b. update and lookup the same task ──────────────────────────────────────────────
    const updated = await chat({ as: 'A', mode: 'update', taskId: createdTaskId });
    check('Anthropic: update changes only the caller\'s task and the card state follows', () => {
      assert.strictEqual(updated.cards.length, 1);
      assert.strictEqual(updated.cards[0].a2ui.dataModel['/taskId'], createdTaskId);
      assert.strictEqual(updated.cards[0].a2ui.dataModel['/completed'], true);
      assert.deepStrictEqual(updated.row.uiData, updated.cards[0].a2ui);
      assert.ok(updated.deltas.length >= 2, 'text deltas survived the tool round');
    });
    const { rows: updatedRows } = await pool.query('SELECT status FROM tasks WHERE id=$1', [createdTaskId]);
    check('Anthropic: the update is committed in tasks', () => assert.strictEqual(updatedRows[0].status, 'done'));

    const lookedUp = await chat({ as: 'A', mode: 'lookup', taskId: createdTaskId });
    check('Anthropic: lookup of one owned task emits a card without changing the task', () => {
      assert.strictEqual(lookedUp.cards.length, 1);
      assert.strictEqual(lookedUp.cards[0].a2ui.dataModel['/title'], TOOL_TITLE);
      assert.strictEqual(lookedUp.cards[0].a2ui.dataModel['/taskId'], createdTaskId);
      assert.deepStrictEqual(lookedUp.row.uiData, lookedUp.cards[0].a2ui);
    });

    // ── 1c. prose with a fenced JSON block is not a card anymore ─────────────────────────
    const prose = await chat({ as: 'A', mode: 'plain' });
    check('the retired fenced-JSON trigger produces no card even with the flag on', () => {
      assert.strictEqual(prose.cards.length, 0);
      assert.strictEqual(prose.row.uiData, null);
      assert.ok(prose.row.content.includes('vault-task-card'), 'the prose is left untouched');
      assert.ok(deltasText(prose).includes('vault-task-card'));
      assert.strictEqual(prose.captured.anthropicFollowup, null, 'no tool call means no follow-up');
    });

    // ── 1d. Gemini tool call creates a task ──────────────────────────────────────────────
    const geminiCreated = await chat({ as: 'A', model: 'gemini-2.5-flash', mode: 'create' });
    let geminiTaskId = null;
    check('Gemini: a function call creates a task owned by the caller and emits one card', () => {
      assert.strictEqual(geminiCreated.status, 200);
      assert.ok(geminiToolDeclaration(geminiCreated.captured.geminiConfig), 'functionDeclarations were exposed');
      assert.strictEqual(geminiCreated.cards.length, 1);
      assert.strictEqual(catalog.validateEnvelope(geminiCreated.cards[0].a2ui).ok, true);
      geminiTaskId = geminiCreated.cards[0].a2ui.dataModel['/taskId'];
      assert.deepStrictEqual(geminiCreated.row.uiData, geminiCreated.cards[0].a2ui);
      assert.ok(geminiCreated.captured.geminiFollowup?.some((part) => part.functionResponse), 'function response was sent back');
      assert.strictEqual(deltasText(geminiCreated).includes('task handled'), true, 'final prose is streamed');
    });
    if (geminiTaskId) {
      const { rows } = await pool.query('SELECT title, "userId" FROM tasks WHERE id=$1', [geminiTaskId]);
      check('Gemini: the created task carries the authenticated user id', () => {
        assert.strictEqual(rows[0].title, TOOL_TITLE);
        assert.strictEqual(rows[0].userId, A);
      });
    }

    // ── 2. flag off for a member: no tool, no card, no uiData ─────────────────────────────
    const offAnthropic = await chat({ as: 'B', mode: 'create' });
    check('flag off (Anthropic): no tool exposed, no a2ui event and no uiData', () => {
      assert.strictEqual(offAnthropic.status, 200);
      assert.strictEqual(offAnthropic.captured.anthropicParams?.tools, undefined);
      assert.strictEqual(offAnthropic.cards.length, 0);
      assert.strictEqual(offAnthropic.row.uiData, null);
      assert.ok(offAnthropic.deltas.length >= 1, 'text deltas still stream');
      assert.strictEqual(offAnthropic.captured.anthropicFollowup, null);
    });
    const offGemini = await chat({ as: 'B', model: 'gemini-2.5-flash', mode: 'create' });
    check('flag off (Gemini): no function declarations, no a2ui event and no uiData', () => {
      assert.strictEqual(offGemini.captured.geminiConfig?.tools, undefined);
      assert.strictEqual(offGemini.cards.length, 0);
      assert.strictEqual(offGemini.row.uiData, null);
      assert.ok(offGemini.deltas.length >= 1);
      assert.strictEqual(offGemini.captured.geminiFollowup, null);
    });
    const { rows: strayTasks } = await pool.query(
      'SELECT id FROM tasks WHERE title=$1 AND "userId"=$2', [TOOL_TITLE, B]
    );
    check('flag off: the model\'s attempted tool call wrote nothing', () => assert.strictEqual(strayTasks.length, 0));

    // ── 3. cross-user ids are refused on both providers ───────────────────────────────────
    const bTask = await makeTask(B, 'B private follow-up');
    const crossAnthropic = await chat({ as: 'A', mode: 'update', taskId: bTask });
    check('Anthropic: updating another user\'s task is refused with no card', () => {
      assert.strictEqual(crossAnthropic.cards.length, 0);
      assert.strictEqual(crossAnthropic.row.uiData, null);
      assert.ok(crossAnthropic.deltas.length >= 2, 'the assistant still finishes in prose');
      const toolResult = crossAnthropic.captured.anthropicFollowup?.messages?.at(-1)?.content?.[0]?.content || '';
      assert.ok(toolResult.includes('"ok":false'), 'the model saw a refusal');
      assert.ok(!toolResult.includes('B private follow-up'), 'no task title leaks into the tool result');
    });
    const crossGemini = await chat({ as: 'A', model: 'gemini-2.5-flash', mode: 'lookup', taskId: bTask });
    check('Gemini: looking up another user\'s task is refused with no card', () => {
      assert.strictEqual(crossGemini.cards.length, 0);
      assert.strictEqual(crossGemini.row.uiData, null);
      const response = crossGemini.captured.geminiFollowup?.find((part) => part.functionResponse)?.functionResponse?.response;
      assert.strictEqual(response?.ok, false);
      assert.ok(!JSON.stringify(response).includes('B private follow-up'), 'no task title leaks into the tool result');
    });
    const { rows: bTaskRows } = await pool.query('SELECT status FROM tasks WHERE id=$1', [bTask]);
    check('cross-user attempts leave the other person\'s task untouched', () => {
      assert.strictEqual(bTaskRows[0].status, 'todo');
    });

    // ── flag behaviour: switching the workspace flag on enables a member ─────────────────
    await pool.query(
      "INSERT INTO workspace_settings (key,value) VALUES ('feature_chatVisualCards','true') ON CONFLICT (key) DO UPDATE SET value='true'"
    );
    await pool.query(`UPDATE users SET "featureOverrides" = '{"tickets": false, "plans": false}' WHERE id=$1`, [B]);
    const memberOn = await chat({ as: 'B', mode: 'create' });
    check('workspace flag on enables the tool and a card for a member', () => {
      assert.ok(anthropicToolDefinition(memberOn.captured.anthropicParams));
      assert.ok(!memberOn.captured.anthropicParams.tools.some((t) => t.name === 'vault_ticket' || t.name === 'vault_plan_step'), 'a member with Tickets and Plans off is offered neither');
      assert.strictEqual(memberOn.cards.length, 1);
      assert.deepStrictEqual(memberOn.row.uiData, memberOn.cards[0].a2ui);
    });
    if (memberOn.cards[0]) {
      const { rows } = await pool.query('SELECT "userId" FROM tasks WHERE id=$1', [memberOn.cards[0].a2ui.dataModel['/taskId']]);
      check('the member card points at a task owned by that member', () => assert.strictEqual(rows[0].userId, B));
    }

    server.close();
  } finally {
    if (priorFlag?.rows?.length) {
      await pool.query("UPDATE workspace_settings SET value=$1 WHERE key='feature_chatVisualCards'", [priorFlag.rows[0].value]).catch(() => {});
    } else {
      await pool.query("DELETE FROM workspace_settings WHERE key='feature_chatVisualCards'").catch(() => {});
    }
    for (const sid of ids.sessions) {
      await pool.query('DELETE FROM messages WHERE "sessionId"=$1', [sid]).catch(() => {});
      await pool.query('DELETE FROM sessions WHERE "sessionId"=$1', [sid]).catch(() => {});
    }
    for (const id of ids.tasks) await pool.query('DELETE FROM tasks WHERE id=$1', [id]).catch(() => {});
    for (const id of ids.users) await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => {});
    await pool.end();
  }
  console.log(failed ? `chatVisualCards: ${failed} failed` : 'chatVisualCards tests passed');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
