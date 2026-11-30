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
    await pool.query(`UPDATE users SET "featureOverrides" = '{"tickets": false, "plans": false}' WHERE id = $1`, [B]);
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

    // ── Plan-step card: the vault_plan_step tool and the card's buttons go through Plans (or Tasks for a step sent there) ──
    const stepTool = require('../services/cards/planStepTool');
    const stepCard = require('../services/cards/planStepCard');
    const mkPlan = async (owner, title, isTemplate = false) => (await pool.query(`INSERT INTO plans ("userId", title, "startDate", "isTemplate") VALUES ($1,$2,'2026-12-01',$3) RETURNING id`, [owner, title, isTemplate])).rows[0].id;
    const mkStep = async (owner, planId, title, days, pos) => (await pool.query(`INSERT INTO plan_steps ("planId","userId",title,position,"durationDays") VALUES ($1,$2,$3,$4,$5) RETURNING id`, [planId, owner, title, pos, days])).rows[0].id;
    const smith = await mkPlan(adm.id, `Smith extension ${run}`);
    await mkPlan(adm.id, `Smith kitchen ${run}`);
    await mkPlan(adm.id, `Brown template ${run}`, true);
    const drawings = await mkStep(adm.id, smith, 'Drawings', 3, 1);
    const survey = await mkStep(adm.id, smith, 'Site survey', 1, 2);
    const tool = (userId, input) => stepTool.execute({ userId, input, logger: quiet });
    const stepsIn = async (planId) => Number((await pool.query('SELECT COUNT(*) AS n FROM plan_steps WHERE "planId"=$1', [planId])).rows[0].n);

    let out = await tool(adm.id, { action: 'create', planName: `Smith ${run}`, title: 'Lodge with certifier' });
    check('two plans match: the tool asks which, names both, and adds nothing', () => {
      assert.strictEqual(out.ok, false);
      assert.ok(/More than one plan/.test(out.result.error) && out.result.error.includes('Smith extension') && out.result.error.includes('Smith kitchen'), out.result.error);
    });
    assert.strictEqual(await stepsIn(smith), 2);
    out = await tool(adm.id, { action: 'lookup', planName: `Brown template ${run}`, stepName: 'x' });
    check('a template is never matched', () => assert.ok(/No plan matches/.test(out.result.error), out.result.error));
    const { rows: [adm2] } = await pool.query(`INSERT INTO users (email,"passwordHash","isAdmin") VALUES ($1,'x',true) RETURNING id`, [`cards-adm2-${run}@example.test`]);
    made.users.push(adm2.id);
    out = await tool(adm2.id, { action: 'lookup', planId: smith, stepId: drawings });
    const out2 = await tool(adm2.id, { action: 'lookup', planName: `Smith extension ${run}`, stepName: 'Drawings' });
    check('someone else\'s plan is never found, by id or by name', () => { assert.strictEqual(out.ok, false); assert.strictEqual(out2.ok, false); assert.ok(/not found|No plan/.test(out.result.error + out2.result.error)); });
    out = await tool(B, { action: 'lookup', planName: 'Smith', stepName: 'Drawings' });
    check('someone without Plans cannot use the tool', () => assert.ok(/not available/.test(out.result.error), out.result.error));

    out = await tool(adm.id, { action: 'create', planName: `smith extension ${run}`, title: 'Lodge with certifier', durationDays: 2, waitsOn: ['drawings'] });
    const look = await tool(adm.id, { action: 'lookup', planName: `Smith extension ${run}`, stepName: 'drawings' });
    const { rows: deps } = out.ok ? await pool.query('SELECT "blockedByStepId" FROM plan_step_deps WHERE "stepId"=$1', [out.card.stepId]) : { rows: [] };
    check('create: the step is added through Plans, waits on Drawings, and its card shows dates after Drawings ends', () => {
      assert.strictEqual(out.ok, true, JSON.stringify(out.result));
      assert.deepStrictEqual(deps.map((d) => d.blockedByStepId), [drawings]);
      assert.deepStrictEqual([out.card.title, out.card.durationDays, out.card.status], ['Lodge with certifier', 2, 'todo']);
      assert.ok(look.ok && look.card.end && out.card.start > look.card.end, `${look.card && look.card.end} then ${out.card.start}`);
    });
    const lodge = out.card;

    const ssid = `cards-s-${run}`;
    await pool.query('INSERT INTO sessions ("sessionId","userId") VALUES ($1,$2)', [ssid, adm.id]); made.sessions.push(ssid);
    const smsg = (await pool.query(`INSERT INTO messages ("sessionId",role,content) VALUES ($1,'assistant','Added') RETURNING id`, [ssid])).rows[0].id;
    const senv = stepCard.buildPlanStepCardEnvelope({ sessionId: ssid, messageId: smsg, step: lodge });
    await cards.recordCard(pool, { userId: adm.id, host: 'chat', hostRef: `${ssid}:${smsg}`, envelope: senv });
    const sbody = (actionName, ctx = {}) => ({ surfaceId: senv.surfaceId, actionName, context: { stepId: lodge.stepId, planId: smith, ...ctx } });
    r = await act(adm.id, sbody('startStep', { planId: smith + 1 }));
    check('a context naming another plan is refused', () => assert.strictEqual(r.status, 403));
    r = await act(adm.id, sbody('startStep'));
    const r2 = await act(adm.id, sbody('finishStep'));
    const { rows: [ls] } = await pool.query('SELECT status FROM plan_steps WHERE id=$1', [lodge.stepId]);
    check('Start then Mark done go through Plans; the card ends on Reopen and keeps its dates', () => {
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.state.status, 'in-progress');
      assert.strictEqual(r2.body.state.status, 'done');
      assert.strictEqual(ls.status, 'done');
      assert.deepStrictEqual(r2.body.uiData.components.slice(1).map((c) => c.props.call['@call']), ['reopenStep', 'openPlan']);
      assert.strictEqual(r2.body.uiData.dataModel['/start'], lodge.start);
    });
    r = await act(adm2.id, sbody('reopenStep'));
    check('another person holding no card for it is refused', () => assert.strictEqual(r.status, 404));

    // a step sent to Tasks: the button ticks the task through Tasks, and the step follows
    const { rows: [stask] } = await pool.query(`INSERT INTO tasks (title,"userId") VALUES ('Site survey',$1) RETURNING id`, [adm.id]);
    await pool.query(`INSERT INTO plan_links ("userId","planId","stepId",kind,"refId") VALUES ($1,$2,$3,'task',$4)`, [adm.id, smith, survey, String(stask.id)]);
    out = await tool(adm.id, { action: 'update', planName: `Smith extension ${run}`, stepName: 'survey', status: 'done' });
    const { rows: [st] } = await pool.query('SELECT status FROM tasks WHERE id=$1', [stask.id]);
    const { rows: [ss] } = await pool.query('SELECT status FROM plan_steps WHERE id=$1', [survey]);
    const { rows: slog } = await pool.query('SELECT content FROM task_comments WHERE "taskId"=$1', [stask.id]);
    check('a step in Tasks is ticked through its task: task done, step done, the task log says from a plan card', () => {
      assert.strictEqual(out.ok, true, JSON.stringify(out.result));
      assert.strictEqual(st.status, 'done');
      assert.strictEqual(ss.status, 'done');
      assert.ok(slog.some((l) => /from a plan card/.test(l.content)), JSON.stringify(slog));
    });
    await pool.query('DELETE FROM plans WHERE "userId"=$1', [adm.id]);

    // ── Ticket proposal card: Tickets' Fill in with AI → a card; Confirm creates the stored draft, once ──
    const ticketDraft = require('../services/ticketDraft');
    const realDraft = ticketDraft.draftFromText;
    ticketDraft.draftFromText = async () => ({ title: 'Fix invoice totals for Acme', type: 'bug', priority: 'high', dueDate: '2026-12-05', clientId: null, clientName: null, description: 'Totals are wrong.', model: 'stub-model' });
    const tapp = express();
    tapp.use(express.json());
    tapp.use((req, _res, next) => { req.user = { id: Number(req.headers['x-test-user']), isAdmin: req.headers['x-test-admin'] === '1' }; next(); });
    tapp.use('/api/tickets', require('./tickets'));
    const tserver = await new Promise((resolve) => { const s = tapp.listen(0, () => resolve(s)); });
    const draftAs = async (user, admin) => { const res = await fetch(`http://127.0.0.1:${tserver.address().port}/api/tickets/draft`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-user': String(user), 'x-test-admin': admin ? '1' : '0' }, body: JSON.stringify({ text: 'Acme says the invoice totals are wrong' }) }); return { status: res.status, body: await res.json() }; };
    try {
      // an old unconfirmed proposal, to be cleared by the next draft
      const old = require('../services/cards/ticketProposalCard').buildProposalEnvelope({ surface: `tdraft${adm.id}`, number: 1000, draft: { title: 'Old draft', type: 'idea', priority: 'low', ticketId: null } });
      await cards.recordCard(pool, { userId: adm.id, host: 'tickets', envelope: old });
      await pool.query(`UPDATE vault_cards SET "createdAt" = NOW() - INTERVAL '31 days' WHERE "userId"=$1 AND "surfaceId"=$2`, [adm.id, old.surfaceId]);

      const d = await draftAs(adm.id, true);
      const prop = d.body.card;
      const { rows: oldLeft } = await pool.query('SELECT 1 FROM vault_cards WHERE "userId"=$1 AND "surfaceId"=$2', [adm.id, old.surfaceId]);
      const { rows: [propRow] } = prop ? await pool.query('SELECT host, kind FROM vault_cards WHERE "userId"=$1 AND "surfaceId"=$2', [adm.id, prop.surfaceId]) : { rows: [] };
      check('Fill in with AI (Visual cards on) returns the draft and a recorded proposal card; a 31-day-old unconfirmed one is cleared', () => {
        assert.strictEqual(d.status, 200);
        assert.strictEqual(d.body.title, 'Fix invoice totals for Acme');
        assert.strictEqual(cards.validate(prop).ok, true);
        assert.deepStrictEqual(propRow, { host: 'tickets', kind: 'ticketProposal' });
        assert.strictEqual(oldLeft.length, 0);
      });
      await pool.query(`UPDATE users SET "featureOverrides" = '{"chatVisualCards": false}' WHERE id=$1`, [A]);
      const dOff = await draftAs(A, false);
      check('with Visual cards off, the draft comes without a card (the form is filled as before)', () => { assert.strictEqual(dOff.status, 200); assert.strictEqual(dOff.body.card, null); });

      const pbody = (actionName, context = {}) => ({ surfaceId: prop.surfaceId, actionName, context });
      r = await act(adm.id, pbody('editProposal'));
      check('Edit in form is never accepted by the server', () => assert.strictEqual(r.status, 400));
      r = await act(adm.id, pbody('confirmProposal', { title: 'Something else', priority: 'low' }));
      check('Confirm cannot carry changed fields', () => assert.strictEqual(r.status, 403));
      r = await act(B, pbody('confirmProposal'));
      check('someone else cannot confirm it', () => assert.strictEqual(r.status, 404));
      // two presses at once: one ticket
      const [c1, c2] = await Promise.all([act(adm.id, pbody('confirmProposal')), act(adm.id, pbody('confirmProposal'))]);
      const { rows: made } = await pool.query(`SELECT id, title, type, priority, "dueDate"::text AS "dueDate", "createdBy" FROM tickets WHERE title = 'Fix invoice totals for Acme' AND "createdBy" = $1`, [adm.id]);
      check('Confirm creates exactly the stored draft, once, even pressed twice at the same time', () => {
        assert.strictEqual(c1.status, 200, JSON.stringify(c1.body)); assert.strictEqual(c2.status, 200, JSON.stringify(c2.body));
        assert.strictEqual(made.length, 1);
        assert.deepStrictEqual({ ...made[0], id: 0 }, { id: 0, title: 'Fix invoice totals for Acme', type: 'bug', priority: 'high', dueDate: '2026-12-05', createdBy: adm.id });
        assert.strictEqual(c1.body.state.ticketId, made[0].id); assert.strictEqual(c2.body.state.ticketId, made[0].id);
        assert.deepStrictEqual(c1.body.uiData.components.slice(1).map((c) => c.props.call['@call']), ['openTicket']);
      });
      r = await act(adm.id, pbody('openTicket', { ticketId: made[0] ? made[0].id : 0 }));
      check('Open ticket on the confirmed card works', () => assert.strictEqual(r.status, 200));
    } finally {
      ticketDraft.draftFromText = realDraft;
      tserver.close();
    }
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
