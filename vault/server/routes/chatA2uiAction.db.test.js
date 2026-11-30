#!/usr/bin/env node
/**
 * Visual chat card action endpoint, against a real Postgres. Covers the uiData JSONB round-trip,
 * a legitimate toggle, and both cross-user rejections (someone else's chat, someone else's task).
 *
 * Run: DATABASE_URL=postgresql://vault@127.0.0.1:15433/vault_local node server/routes/chatA2uiAction.db.test.js
 */
'use strict';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
if (!process.env.DATABASE_URL) {
  console.log('SKIP chatA2uiAction.db.test.js: set DATABASE_URL to a local Postgres');
  process.exit(0);
}
process.env.DISABLE_EXTERNAL_CRON = 'true';

const assert = require('assert');
const http = require('http');
const express = require('express');
const { pool } = require('../db');
const catalog = require('../services/chatUiCatalog');

const app = express();
app.use(express.json());
app.use('/api/chat', require('./chat'));

const run = Date.now();
const ids = { users: [], sessions: [], messages: [], tasks: [], tokens: [] };
let base;

const post = (path, body, token) => fetch(`${base}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify(body),
});

const envelopeFor = (sessionId, messageId, taskId) => {
  const envelope = catalog.buildTaskCardEnvelope({
    sessionId,
    messageId,
    card: { taskId, title: 'Chase the invoice', completed: false, priority: 'high', dueDate: null, notes: null },
  });
  assert.strictEqual(catalog.validateEnvelope(envelope).ok, true);
  return envelope;
};

(async () => {
  await new Promise((r) => setTimeout(r, 4000)); // db.js builds the schema on load
  let failed = 0;
  const check = (name, fn) => {
    try { fn(); console.log(`  ok   ${name}`); }
    catch (err) { failed += 1; console.log(`  FAIL ${name}: ${err.message}`); }
  };

  const makeUser = async (tag) => {
    const { rows } = await pool.query(
      'INSERT INTO users (email,"passwordHash","isAdmin") VALUES ($1,$2,true) RETURNING id',
      [`a2ui-${tag}-${run}@example.test`, 'x']
    );
    const id = rows[0].id;
    ids.users.push(id);
    const token = `a2ui-token-${tag}-${run}`;
    await pool.query('INSERT INTO auth_sessions (token,"userId","expiresAt") VALUES ($1,$2,NOW()+INTERVAL \'1 hour\')', [token, id]);
    ids.tokens.push(token);
    return { id, token };
  };
  const makeTask = async (userId) => {
    const { rows } = await pool.query('INSERT INTO tasks (title,"userId") VALUES ($1,$2) RETURNING id', ['Invoice follow-up', userId]);
    ids.tasks.push(rows[0].id);
    return rows[0].id;
  };
  const makeMessage = async (sessionId, envelope) => {
    const { rows } = await pool.query(
      'INSERT INTO messages ("sessionId",role,content,"uiData") VALUES ($1,\'assistant\',\'Here is the task.\',$2) RETURNING id',
      [sessionId, JSON.stringify(envelope)]
    );
    ids.messages.push(rows[0].id);
    return rows[0].id;
  };

  try {
    const A = await makeUser('a');
    const B = await makeUser('b');
    const aTask = await makeTask(A.id);
    const bTask = await makeTask(B.id);
    const aSession = `session-a2ui-a-${run}`;
    const bSession = `session-a2ui-b-${run}`;
    for (const [sid, uid] of [[aSession, A.id], [bSession, B.id]]) {
      await pool.query('INSERT INTO sessions ("sessionId","userId") VALUES ($1,$2)', [sid, uid]);
      ids.sessions.push(sid);
    }

    // Build the envelope with a placeholder id first, then remap to the real message id.
    const aDraft = envelopeFor(aSession, 1, aTask);
    const aMessageId = await makeMessage(aSession, aDraft);
    const aEnvelope = envelopeFor(aSession, aMessageId, aTask);
    await pool.query('UPDATE messages SET "uiData"=$1 WHERE id=$2', [JSON.stringify(aEnvelope), aMessageId]);

    const { rows: roundTrip } = await pool.query('SELECT "uiData" FROM messages WHERE id=$1', [aMessageId]);
    check('uiData JSONB round-trips as the exact validated envelope', () => {
      assert.deepStrictEqual(roundTrip[0].uiData, aEnvelope);
      assert.strictEqual(catalog.validateEnvelope(roundTrip[0].uiData).ok, true);
    });

    const server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;

    const badBody = await post('/api/chat/a2ui/action', { surfaceId: aEnvelope.surfaceId, messageId: aMessageId, actionName: 'dropTable', context: { taskId: aTask } }, A.token);
    check('an action outside the catalog is rejected before any DB work', () => {
      assert.strictEqual(badBody.status, 400);
    });

    const bOnA = await post('/api/chat/a2ui/action', { surfaceId: aEnvelope.surfaceId, messageId: aMessageId, actionName: 'toggleTaskComplete', context: { taskId: aTask } }, B.token);
    check("user B cannot toggle a task through user A's message", () => {
      assert.ok(bOnA.status === 403 || bOnA.status === 404, `got ${bOnA.status}`);
    });

    const bDraft = envelopeFor(bSession, 1, aTask);
    const bMessageId = await makeMessage(bSession, bDraft);
    const bEnvelope = envelopeFor(bSession, bMessageId, aTask);
    await pool.query('UPDATE messages SET "uiData"=$1 WHERE id=$2', [JSON.stringify(bEnvelope), bMessageId]);
    const bOnATask = await post('/api/chat/a2ui/action', { surfaceId: bEnvelope.surfaceId, messageId: bMessageId, actionName: 'toggleTaskComplete', context: { taskId: aTask } }, B.token);
    check("user B cannot toggle user A's task from their own message", () => {
      assert.ok(bOnATask.status === 403 || bOnATask.status === 404, `got ${bOnATask.status}`);
    });
    const { rows: aTaskAfter } = await pool.query('SELECT status FROM tasks WHERE id=$1', [aTask]);
    check("user A's task is untouched by both cross-user attempts", () => {
      assert.strictEqual(aTaskAfter[0].status, 'todo');
    });

    const good = await post('/api/chat/a2ui/action', { surfaceId: aEnvelope.surfaceId, messageId: aMessageId, actionName: 'toggleTaskComplete', context: { taskId: aTask } }, A.token);
    const goodBody = await good.json().catch(() => ({}));
    check('the owner can toggle their task and the stored card state changes', () => {
      assert.strictEqual(good.status, 200, JSON.stringify(goodBody));
      assert.strictEqual(goodBody.state.completed, true);
      assert.strictEqual(goodBody.uiData.dataModel['/completed'], true);
    });
    const { rows: finalRows } = await pool.query('SELECT status FROM tasks WHERE id=$1', [aTask]);
    const { rows: cardRows } = await pool.query('SELECT "uiData" FROM messages WHERE id=$1', [aMessageId]);
    check('the mutation and the uiData update are both committed', () => {
      assert.strictEqual(finalRows[0].status, 'done');
      assert.strictEqual(cardRows[0].uiData.dataModel['/completed'], true);
    });

    // Ticking from a card does what ticking in Tasks does: the activity log, the next repeat, and a plan step sent to Tasks.
    const { rows: [plan] } = await pool.query(`INSERT INTO plans ("userId", title, "startDate") VALUES ($1, 'Card plan', '2027-03-01') RETURNING id`, [A.id]);
    const { rows: [step] } = await pool.query(`INSERT INTO plan_steps ("planId", "userId", title, position, "durationDays") VALUES ($1,$2,'Footings',1,2) RETURNING id`, [plan.id, A.id]);
    const { rows: [planTask] } = await pool.query(`INSERT INTO tasks (title, "userId", recurrence, "dueDate") VALUES ('Footings', $1, 'weekly', '2027-03-02') RETURNING id`, [A.id]);
    ids.tasks.push(planTask.id);
    await pool.query(`INSERT INTO plan_links ("userId", "planId", "stepId", kind, "refId") VALUES ($1,$2,$3,'task',$4)`, [A.id, plan.id, step.id, String(planTask.id)]);
    const pDraft = envelopeFor(aSession, 1, planTask.id);
    const pMessageId = await makeMessage(aSession, pDraft);
    const pEnvelope = envelopeFor(aSession, pMessageId, planTask.id);
    await pool.query('UPDATE messages SET "uiData"=$1 WHERE id=$2', [JSON.stringify(pEnvelope), pMessageId]);
    const tick = await post('/api/chat/a2ui/action', { surfaceId: pEnvelope.surfaceId, messageId: pMessageId, actionName: 'toggleTaskComplete', context: { taskId: planTask.id } }, A.token);
    const { rows: [stepAfter] } = await pool.query('SELECT status FROM plan_steps WHERE id=$1', [step.id]);
    const { rows: log } = await pool.query(`SELECT content FROM task_comments WHERE "taskId"=$1 AND type='system'`, [planTask.id]);
    const { rows: nextRepeat } = await pool.query(`SELECT id FROM tasks WHERE "userId"=$1 AND title='Footings' AND id<>$2`, [A.id, planTask.id]);
    nextRepeat.forEach((r) => ids.tasks.push(r.id));
    check('a card tick goes through Tasks: the plan step follows, the activity log says so, the next repeat is made', () => {
      assert.strictEqual(tick.status, 200);
      assert.strictEqual(stepAfter.status, 'done');
      assert.ok(log.some((l) => /\(from a chat card\)/.test(l.content)), JSON.stringify(log));
      assert.strictEqual(nextRepeat.length, 1);
    });
    // the AI's own update (vault_task) goes the same way
    await pool.query(`UPDATE plan_steps SET status='todo' WHERE id=$1`, [step.id]);
    const tools = require('../services/chatUiTools');
    const reopened = await tools.executeVaultTask({ userId: A.id, input: { action: 'update', taskId: planTask.id, completed: false } });
    await tools.executeVaultTask({ userId: A.id, input: { action: 'update', taskId: planTask.id, completed: true } });
    const { rows: [stepAfterTool] } = await pool.query('SELECT status FROM plan_steps WHERE id=$1', [step.id]);
    check('a vault_task update that ticks the task also goes through Tasks', () => {
      assert.strictEqual(reopened.ok, true);
      assert.strictEqual(stepAfterTool.status, 'done');
    });
    await pool.query('DELETE FROM plans WHERE id=$1', [plan.id]);

    // The second task exists only so the ownership check has a real row to refuse.
    const { rows: bTaskAfter } = await pool.query('SELECT status FROM tasks WHERE id=$1', [bTask]);
    check("user B's own task is also unchanged", () => assert.strictEqual(bTaskAfter[0].status, 'todo'));
    server.close();
  } finally {
    for (const id of ids.messages) await pool.query('DELETE FROM messages WHERE id=$1', [id]).catch(() => {});
    for (const sid of ids.sessions) await pool.query('DELETE FROM sessions WHERE "sessionId"=$1', [sid]).catch(() => {});
    for (const id of ids.tasks) await pool.query('DELETE FROM tasks WHERE id=$1', [id]).catch(() => {});
    for (const token of ids.tokens) await pool.query('DELETE FROM auth_sessions WHERE token=$1', [token]).catch(() => {});
    for (const id of ids.users) await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => {});
    await pool.end();
  }
  console.log(failed ? `chatA2uiAction: ${failed} failed` : 'chatA2uiAction tests passed');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
