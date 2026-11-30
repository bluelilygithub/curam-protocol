#!/usr/bin/env node
/**
 * The shared card route, POST /api/cards/action, against a real Postgres (docs/cards.md): a chat card made before vault_cards existed
 * is adopted on first use, a card recorded by chat works, the button acts through Tasks (plan step, activity log), and another person,
 * a forged surface, a button the kind does not allow and a context naming another task are all refused.
 *
 * Run: DATABASE_URL=postgresql://vault@127.0.0.1:15433/vault_local node server/routes/cards.db.test.js
 */
'use strict';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
if (!process.env.DATABASE_URL) { console.log('SKIP cards.db.test.js: set DATABASE_URL to a local Postgres'); process.exit(0); }
process.env.DISABLE_EXTERNAL_CRON = 'true';

const assert = require('assert');
const express = require('express');
const { pool } = require('../db');
const catalog = require('../services/chatUiCatalog');
const cards = require('../services/cards');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.user = { id: Number(req.headers['x-test-user']) }; next(); });
app.use('/api/cards', require('./cards'));

const run = Date.now();
(async () => {
  await new Promise((r) => setTimeout(r, 4000)); // db.js builds the schema on load
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/cards`;
  const act = async (user, body) => { const r = await fetch(`${base}/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-user': String(user) }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const made = { users: [], sessions: [] };
  let failed = 0;
  const check = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (err) { failed += 1; console.log(`  FAIL ${name}: ${err.message}`); } };
  try {
    const mk = async (t) => { const { rows } = await pool.query('INSERT INTO users (email,"passwordHash","isAdmin") VALUES ($1,$2,false) RETURNING id', [`cards-${t}-${run}@example.test`, 'x']); made.users.push(rows[0].id); return rows[0].id; };
    const A = await mk('a'); const B = await mk('b');
    const sid = `cards-${run}`;
    await pool.query('INSERT INTO sessions ("sessionId","userId") VALUES ($1,$2)', [sid, A]); made.sessions.push(sid);
    const { rows: [plan] } = await pool.query(`INSERT INTO plans ("userId", title) VALUES ($1,'Card kit plan') RETURNING id`, [A]);
    const { rows: [step] } = await pool.query(`INSERT INTO plan_steps ("planId","userId",title,position,"durationDays") VALUES ($1,$2,'Step',1,1) RETURNING id`, [plan.id, A]);
    const { rows: [task] } = await pool.query(`INSERT INTO tasks (title,"userId") VALUES ('Renew rego',$1) RETURNING id`, [A]);
    const { rows: [other] } = await pool.query(`INSERT INTO tasks (title,"userId") VALUES ('Other',$1) RETURNING id`, [A]);
    await pool.query(`INSERT INTO plan_links ("userId","planId","stepId",kind,"refId") VALUES ($1,$2,$3,'task',$4)`, [A, plan.id, step.id, String(task.id)]);
    // an older chat card: only on its message, not yet in vault_cards
    const { rows: [msg] } = await pool.query(`INSERT INTO messages ("sessionId",role,content) VALUES ($1,'assistant','Here') RETURNING id`, [sid]);
    const env = catalog.buildTaskCardEnvelope({ sessionId: sid, messageId: msg.id, card: { taskId: task.id, title: 'Renew rego', completed: false, priority: 'high', dueDate: null, notes: null } });
    await pool.query('UPDATE messages SET "uiData"=$1 WHERE id=$2', [JSON.stringify(env), msg.id]);
    const body = { surfaceId: env.surfaceId, actionName: 'toggleTaskComplete', context: { taskId: task.id } };

    let r = await act(B, body);
    check('another person cannot use the card', () => assert.strictEqual(r.status, 404));
    r = await act(A, { ...body, surfaceId: `vault-${sid}-999999` });
    check('a surface with no card is not found', () => assert.strictEqual(r.status, 404));
    r = await act(A, { ...body, actionName: 'deleteTask' });
    check('a button the kind does not have is refused', () => assert.strictEqual(r.status, 400));
    r = await act(A, { ...body, context: { taskId: other.id } });
    check('a context naming another task is refused', () => assert.strictEqual(r.status, 403));
    r = await act(A, { ...body, extra: 1 });
    check('an action with extra fields is refused', () => assert.strictEqual(r.status, 400));
    const { rows: untouched } = await pool.query('SELECT status FROM tasks WHERE id=$1', [task.id]);
    check('nothing changed so far', () => assert.strictEqual(untouched[0].status, 'todo'));

    r = await act(A, body);
    const { rows: [t] } = await pool.query('SELECT status FROM tasks WHERE id=$1', [task.id]);
    const { rows: [s] } = await pool.query('SELECT status FROM plan_steps WHERE id=$1', [step.id]);
    const { rows: [m] } = await pool.query('SELECT "uiData" FROM messages WHERE id=$1', [msg.id]);
    const { rows: rec } = await pool.query('SELECT host, "hostRef", kind FROM vault_cards WHERE "userId"=$1 AND "surfaceId"=$2', [A, env.surfaceId]);
    check('the owner ticks it: the older card is adopted and recorded, the task is done through Tasks, the plan step follows, the message shows it', () => {
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.state.completed, true);
      assert.strictEqual(t.status, 'done');
      assert.strictEqual(s.status, 'done');
      assert.strictEqual(m.uiData.dataModel['/completed'], true);
      assert.deepStrictEqual(rec, [{ host: 'chat', hostRef: `${sid}:${msg.id}`, kind: 'task' }]);
    });
    r = await act(A, body);
    check('ticking again reopens it', () => { assert.strictEqual(r.body.state.completed, false); });

    // recordCard: a card shown by another tool is recorded and works the same way
    const env2 = catalog.buildTaskCardEnvelope({ sessionId: 'tickets', messageId: 1, card: { taskId: other.id, title: 'Other', completed: false, priority: 'low', dueDate: null, notes: null } });
    const id = await cards.recordCard(pool, { userId: A, host: 'tickets', hostRef: 'T-1', envelope: env2 });
    r = await act(A, { surfaceId: env2.surfaceId, actionName: 'toggleTaskComplete', context: { taskId: other.id } });
    check('a card recorded by another tool acts the same way', () => { assert.ok(id > 0); assert.strictEqual(r.status, 200); assert.strictEqual(r.body.state.completed, true); });
    let threw = null;
    try { await cards.recordCard(pool, { userId: A, host: 'nowhere', envelope: env2 }); } catch (e) { threw = e; }
    check('an unknown host is refused', () => assert.ok(threw instanceof cards.CardError));
    await pool.query('DELETE FROM plans WHERE id=$1', [plan.id]);

    // ── Ticket card: the vault_ticket tool and the card's buttons go through Tickets' own create and update ──
    const ticketTool = require('../services/cards/ticketTool');
    const ticketCard = require('../services/cards/ticketCard');
    const quiet = { info() {} };
    const { rows: [adm] } = await pool.query(`INSERT INTO users (email,"passwordHash","isAdmin") VALUES ($1,'x',true) RETURNING id`, [`cards-adm-${run}@example.test`]);
    made.users.push(adm.id);
    await pool.query(`UPDATE users SET "featureOverrides" = '{"tickets": false}' WHERE id = $1`, [B]);
    const created = await ticketTool.execute({ userId: adm.id, input: { action: 'create', title: 'Contact form broken', type: 'bug', priority: 'high' }, logger: quiet });
    const tid = created.card && created.card.ticketId;
    check('the tool creates a ticket through Tickets (open, bug, high) and returns its card', () => {
      assert.strictEqual(created.ok, true, JSON.stringify(created.result));
      assert.deepStrictEqual([created.card.status, created.card.type, created.card.priority], ['open', 'bug', 'high']);
    });
    const denied = await ticketTool.execute({ userId: B, input: { action: 'lookup', ticketId: tid }, logger: quiet });
    check('someone with Tickets off cannot use the tool', () => assert.strictEqual(denied.ok, false));
    const bad = await ticketTool.execute({ userId: adm.id, input: { action: 'create', title: 'x', assigneeId: 1 }, logger: quiet });
    check('the tool refuses fields it does not know', () => assert.strictEqual(bad.ok, false));

    const tsid = `cards-t-${run}`;
    await pool.query('INSERT INTO sessions ("sessionId","userId") VALUES ($1,$2)', [tsid, adm.id]); made.sessions.push(tsid);
    const { rows: [tmsg] } = await pool.query(`INSERT INTO messages ("sessionId",role,content) VALUES ($1,'assistant','Logged') RETURNING id`, [tsid]);
    const tenv = ticketCard.buildTicketCardEnvelope({ sessionId: tsid, messageId: tmsg.id, ticket: created.card });
    check('the card passes the kit check; one with an extra button does not', () => {
      assert.strictEqual(cards.validate(tenv).ok, true);
      assert.strictEqual(cards.validate({ ...tenv, components: [...tenv.components, { ...tenv.components[1], id: 'again' }] }).ok, false);
    });
    await cards.recordCard(pool, { userId: adm.id, host: 'chat', hostRef: `${tsid}:${tmsg.id}`, envelope: tenv });
    const tbody = (actionName) => ({ surfaceId: tenv.surfaceId, actionName, context: { ticketId: tid } });
    r = await act(adm.id, { ...tbody('startTicket'), context: { ticketId: tid + 1 } });
    check('a context naming another ticket is refused', () => assert.strictEqual(r.status, 403));
    r = await act(adm.id, tbody('toggleTaskComplete'));
    check('a task button on a ticket card is refused', () => assert.strictEqual(r.status, 400));
    r = await act(adm.id, tbody('startTicket'));
    const { rows: [tk1] } = await pool.query('SELECT status FROM tickets WHERE id=$1', [tid]);
    check('Start puts the ticket in progress and the card now offers Mark done, not Start', () => {
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual(tk1.status, 'in_progress');
      const calls = r.body.uiData.components.slice(1).map((c) => c.props.call['@call']);
      assert.deepStrictEqual(calls, ['closeTicket', 'openTicket']);
    });
    r = await act(adm.id, tbody('closeTicket'));
    const { rows: [tk2] } = await pool.query('SELECT status, "closedAt" FROM tickets WHERE id=$1', [tid]);
    const { rows: hist } = await pool.query(`SELECT body FROM ticket_events WHERE "ticketId"=$1 AND kind='change' ORDER BY id`, [tid]);
    const { rows: [tm] } = await pool.query('SELECT "uiData" FROM messages WHERE id=$1', [tmsg.id]);
    check('Mark done closes it through Tickets: closed date, history lines, the message card shows Reopen', () => {
      assert.strictEqual(tk2.status, 'done');
      assert.ok(tk2.closedAt);
      assert.deepStrictEqual(hist.map((h) => h.body), ['Status: Open → In progress', 'Status: In progress → Done']);
      assert.deepStrictEqual(tm.uiData.components.slice(1).map((c) => c.props.call['@call']), ['reopenTicket', 'openTicket']);
    });
    // someone with Tickets off holding the same card is still refused
    await cards.recordCard(pool, { userId: B, host: 'chat', hostRef: `${tsid}:${tmsg.id}`, envelope: tenv });
    r = await act(B, tbody('reopenTicket'));
    const { rows: [tk3] } = await pool.query('SELECT status FROM tickets WHERE id=$1', [tid]);
    check('someone with Tickets off cannot press its buttons', () => { assert.strictEqual(r.status, 404); assert.strictEqual(tk3.status, 'done'); });
    await pool.query('DELETE FROM tickets WHERE id=$1', [tid]);
  } finally {
    await pool.query('DELETE FROM messages WHERE "sessionId" = ANY($1)', [made.sessions]).catch(() => {});
    await pool.query('DELETE FROM sessions WHERE "sessionId" = ANY($1)', [made.sessions]).catch(() => {});
    await pool.query('DELETE FROM tasks WHERE "userId" = ANY($1)', [made.users]).catch(() => {});
    await pool.query('DELETE FROM vault_cards WHERE "userId" = ANY($1)', [made.users]).catch(() => {});
    await pool.query('DELETE FROM tickets WHERE "createdBy" = ANY($1)', [made.users]).catch(() => {});
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [made.users]).catch(() => {});
    server.close();
    await pool.end();
  }
  console.log(failed ? `cards: ${failed} failed` : 'cards route tests passed');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
