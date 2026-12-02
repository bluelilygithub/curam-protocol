'use strict';

// PC Link routes (docs/pc-link.md). Two routers:
//   - `router` (default export): the owner's PC Link page, mounted at /api/pc-link behind requireAdmin.
//   - `agentRouter`: what the PC program calls, mounted at /api/pc-link-agent BEFORE requireAuth. It has no login; it proves itself with
//     its 64-hex key, stored only as a hash. Everything it sends is checked here; everything it may do is decided on the PC.

const fs = require('fs');
const express = require('express');
const { pool } = require('../db');
const { getLogger } = require('../middleware/requestContext');
const pcLink = require('../services/pcLink');

const LONG_POLL_MS = 25000;   // under Railway's and Node's idle limits; the PC asks again at once
const POLL_STEP_MS = 400;      // how quickly a new job reaches a waiting PC
const TOUCH_EVERY_MS = 10000;  // "last seen" is refreshed this often while the PC waits

const sendAgent = (res) => {
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="vault-pc-link.js"');
  res.send(fs.readFileSync(pcLink.AGENT_PATH, 'utf8'));
};

// ── the PC program ──────────────────────────────────────────────────────────────────────────────────────────────────────

const agentRouter = express.Router();

agentRouter.use(async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const device = await pcLink.deviceForToken(header.startsWith('Bearer ') ? header.slice(7) : '');
    if (!device) return res.status(401).json({ error: 'This PC Link key is not valid any more. Make a new key on the PC Link page.' });
    req.pcDevice = device;
    next();
  } catch (err) { next(err); }
});

// On start and every few minutes: who the PC is and which tools it allows. The program only says hello between jobs, so a job still
// marked running was lost (the PC restarted or dropped mid-job) and goes back in the queue; tools must be safe to run twice.
agentRouter.post('/hello', async (req, res, next) => {
  try {
    await pcLink.hello(req.pcDevice.id, req.body || {});
    await pool.query(`UPDATE pc_link_jobs SET status = 'queued', "startedAt" = NULL WHERE "userId" = $1 AND status = 'running' AND "expiresAt" > NOW()`, [req.pcDevice.userId]);
    res.json({ ok: true, latestVersion: pcLink.latestAgentVersion() });
  } catch (err) { next(err); }
});

// Long-poll: answers with the next job as soon as there is one, or { job: null } after ~25 s
agentRouter.post('/next', async (req, res, next) => {
  const { id: deviceId, userId } = req.pcDevice;
  // req 'close' fires when the body has been read, not when the PC drops; watch the response and the socket instead
  let closed = false;
  res.on('close', () => { if (!res.writableEnded) closed = true; });
  const gone = () => closed || req.socket?.destroyed;
  try {
    const device = await pcLink.getDevice(userId);
    const tools = device?.tools || [];
    await pcLink.housekeeping(userId);
    const until = Date.now() + LONG_POLL_MS;
    let touched = 0;
    while (!gone()) {
      if (Date.now() - touched > TOUCH_EVERY_MS) { await pcLink.touch(deviceId); touched = Date.now(); }
      const job = tools.length ? await pcLink.claimNext(userId, tools) : null;
      if (job) {
        if (gone()) { // the PC went away between the claim and the answer: put it back
          await pool.query(`UPDATE pc_link_jobs SET status = 'queued', "startedAt" = NULL WHERE id = $1 AND status = 'running'`, [job.id]);
          return;
        }
        return res.json({ job });
      }
      if (Date.now() > until) return res.json({ job: null });
      await new Promise((r) => setTimeout(r, POLL_STEP_MS));
    }
  } catch (err) { next(err); }
});

agentRouter.post('/jobs/:id/result', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'Job not found.' });
    const { ok, result, error } = req.body || {};
    const done = await pcLink.finishJob(req.pcDevice.userId, Number(req.params.id), { ok: ok === true, result, error }, getLogger());
    if (!done) return res.status(409).json({ error: 'That job is not running any more.' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// Changes the PC noticed by itself (its watchers): { type: 'skills.changed', data }. Answers ok:false (200) for an event Vault will not
// take, so the PC drops it; a 500 makes the PC send it again later.
agentRouter.post('/events', async (req, res, next) => {
  try {
    const device = await pcLink.getDevice(req.pcDevice.userId);
    await pcLink.touch(req.pcDevice.id);
    const { type, data } = req.body || {};
    res.json(await pcLink.handleEvent(device, type, data, getLogger()));
  } catch (err) { next(err); }
});

// `node vault-pc-link.js update` downloads the newest program with its own key
agentRouter.get('/program', (req, res, next) => { try { sendAgent(res); } catch (err) { next(err); } });

// ── the owner's PC Link page ────────────────────────────────────────────────────────────────────────────────────────────

const router = express.Router();

router.get('/status', async (req, res, next) => {
  try {
    const userId = req.user.id;
    await pcLink.housekeeping(userId);
    const device = await pcLink.getDevice(userId);
    const { rows } = await pool.query(`SELECT COUNT(*) AS n FROM pc_link_jobs WHERE "userId" = $1 AND status = 'queued'`, [userId]);
    res.json({
      device: device && { hostname: device.hostname, agentVersion: device.agentVersion, tools: device.tools, createdAt: device.createdAt, lastSeenAt: device.lastSeenAt, online: device.online },
      latestVersion: pcLink.latestAgentVersion(),
      waiting: Number(rows[0].n),
    });
  } catch (err) { next(err); }
});

router.get('/jobs', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, tool, summary, source, status, error, "createdAt", "startedAt", "finishedAt" FROM pc_link_jobs WHERE "userId" = $1 ORDER BY id DESC LIMIT 50`, [req.user.id]);
    res.json({ jobs: rows });
  } catch (err) { next(err); }
});

router.post('/key', async (req, res, next) => {
  try {
    const token = await pcLink.createKey(req.user.id);
    getLogger().info({ userId: req.user.id }, '[pcLink] new key made (old PC program disconnected)');
    res.json({ token });
  } catch (err) { next(err); }
});

// Disconnect the PC: the key stops working. A device row is a credential, not content, so no recycle bin (docs/pc-link.md).
router.delete('/device', async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM pc_link_devices WHERE "userId" = $1`, [req.user.id]);
    await pool.query(`UPDATE pc_link_jobs SET status = 'expired', "finishedAt" = NOW(), error = 'PC Link was disconnected.' WHERE "userId" = $1 AND status = 'queued'`, [req.user.id]);
    getLogger().info({ userId: req.user.id }, '[pcLink] PC disconnected');
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// Round trip to the PC, for the Test button
router.post('/test', async (req, res, next) => {
  try {
    const started = Date.now();
    const result = await pcLink.runOnPc(req.user.id, 'pc.ping', {}, { source: 'pcLink', summary: 'Connection test', timeoutMs: 15000 });
    res.json({ ok: true, ms: Date.now() - started, result });
  } catch (err) {
    if (err instanceof pcLink.PcLinkError) return res.status(err.status).json({ error: err.message, code: err.code });
    next(err);
  }
});

router.get('/program', (req, res, next) => { try { sendAgent(res); } catch (err) { next(err); } });

module.exports = router;
module.exports.agentRouter = agentRouter;
