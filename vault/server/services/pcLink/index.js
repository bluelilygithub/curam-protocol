'use strict';

// PC Link: the one connection between Vault (on Railway) and the owner's own PC, for every app that needs the PC. A small Node program on
// the PC (server/assets/pc-link/vault-pc-link.js) keeps asking Vault for work (long-poll, outbound only, no open port on the PC), runs the
// named tools it has been allowed to run, and posts the result back. Apps never talk to the PC directly; they call this service:
//
//   const pcLink = require('../services/pcLink');
//   const files = await pcLink.runOnPc(userId, 'skills.list', {}, { source: 'skills' });          // wait for the answer (PC must be online)
//   await pcLink.queueOnPc(userId, 'skills.write', { path, content }, { source: 'skills' });       // send now or whenever the PC is next on
//   pcLink.onResult('skills.write', async (job) => { ... });                                      // react when a queued job finishes
//   pcLink.onEvent('skills.changed', async (userId, data) => { ... });                            // changes the PC reports by itself
//
// A tool only runs if the PC program has it AND the owner allowed its group on that PC (setup --allow). Full guide: docs/pc-link.md.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pool } = require('../../db');

const AGENT_PATH = path.join(__dirname, '../../assets/pc-link/vault-pc-link.js');
const ONLINE_MS = 60 * 1000;               // the PC asks at least every ~25 s while it is on
const RUNNING_LIMIT_MIN = 10;              // a job the PC took and never answered
const KEEP_DATA_MIN = 60;                  // args and result are emptied this long after a job ends
const KEEP_JOBS_DAYS = 30;                 // log rows kept
const TOOL_RX = /^[a-z][a-z0-9-]*\.[a-z][a-zA-Z0-9-]*$/;

class PcLinkError extends Error {
  constructor(code, message) { super(message); this.code = code; this.status = code === 'not_allowed' || code === 'bad_tool' ? 400 : 409; }
}

const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('hex');
const groupOf = (tool) => tool.split('.')[0];

let cachedVersion = null;
function latestAgentVersion() {
  if (!cachedVersion) {
    const m = fs.readFileSync(AGENT_PATH, 'utf8').match(/const AGENT_VERSION = '([^']+)'/);
    cachedVersion = m ? m[1] : 'unknown';
  }
  return cachedVersion;
}

// The person's PC as Vault last saw it: null when PC Link was never set up.
async function getDevice(userId) {
  const { rows } = await pool.query(
    `SELECT id, "userId", hostname, "agentVersion", tools, "createdAt", "lastSeenAt" FROM pc_link_devices WHERE "userId" = $1`, [userId]);
  const d = rows[0];
  if (!d) return null;
  const tools = Array.isArray(d.tools) ? d.tools : [];
  return { ...d, tools, online: !!d.lastSeenAt && Date.now() - new Date(d.lastSeenAt).getTime() < ONLINE_MS };
}

async function isOnline(userId) {
  return !!(await getDevice(userId))?.online;
}

// Why a tool cannot be sent to this person's PC, or null when it can
function refusal(device, tool) {
  if (!TOOL_RX.test(tool)) return new PcLinkError('bad_tool', `"${tool}" is not a PC Link tool name.`);
  if (!device) return new PcLinkError('not_set_up', 'PC Link is not set up yet. Open Admin → PC Link to connect your PC.');
  if (!device.tools.includes(tool)) {
    return new PcLinkError('not_allowed', `Your PC does not allow "${tool}". On the PC Link page, update the program or allow the "${groupOf(tool)}" tools.`);
  }
  return null;
}

async function insertJob(userId, tool, args, { source, summary, expiresInMs }) {
  const { rows } = await pool.query(
    `INSERT INTO pc_link_jobs ("userId", tool, args, summary, source, "expiresAt")
     VALUES ($1, $2, $3, $4, $5, NOW() + ($6 || ' milliseconds')::interval) RETURNING id, "createdAt"`,
    [userId, tool, JSON.stringify(args || {}), summary ? String(summary).slice(0, 300) : null, source || null, String(Math.round(expiresInMs))]);
  return rows[0];
}

/**
 * Send a job and wait for the PC's answer. Throws PcLinkError (code not_set_up | offline | not_allowed | failed | timeout).
 * A job the PC has not picked up when the wait ends is expired, so it never runs later by surprise.
 */
async function runOnPc(userId, tool, args = {}, { source, summary, timeoutMs = 60000 } = {}) {
  const device = await getDevice(userId);
  const no = refusal(device, tool);
  if (no) throw no;
  if (!device.online) throw new PcLinkError('offline', 'Your PC is not connected to Vault right now. Turn it on (PC Link starts by itself when you log in).');
  const job = await insertJob(userId, tool, args, { source, summary, expiresInMs: timeoutMs });
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await pool.query(`SELECT status, result, error FROM pc_link_jobs WHERE id = $1`, [job.id]);
    const j = rows[0];
    if (j.status === 'done') return j.result;
    if (j.status === 'failed') throw new PcLinkError('failed', `Your PC could not do it: ${j.error || 'no reason given'}`);
    if (j.status === 'expired' || Date.now() > until) {
      await pool.query(`UPDATE pc_link_jobs SET status = 'expired', "finishedAt" = NOW(), error = 'Timed out waiting for the PC.' WHERE id = $1 AND status = 'queued'`, [job.id]);
      throw new PcLinkError('timeout', 'Your PC did not answer in time. Check the PC Link page.');
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

/**
 * Send a job without waiting: it runs now if the PC is on, otherwise when it next connects (within expiresInMs, default 30 days).
 * Returns { id, online }. Throws PcLinkError for not_set_up / not_allowed / bad_tool.
 */
async function queueOnPc(userId, tool, args = {}, { source, summary, expiresInMs = 30 * 24 * 3600 * 1000 } = {}) {
  const device = await getDevice(userId);
  const no = refusal(device, tool);
  if (no) throw no;
  const job = await insertJob(userId, tool, args, { source, summary, expiresInMs });
  return { id: job.id, online: device.online };
}

// ── finished-job handlers (for queued jobs whose app wants to know they ran) ──
const handlers = new Map();
function onResult(tool, fn) {
  if (!handlers.has(tool)) handlers.set(tool, []);
  handlers.get(tool).push(fn);
}

// ── changes the PC reports by itself (its watchers), e.g. 'skills.changed' ──
// An event's group (the part before the dot) must be one the PC allows, or it is ignored. fn(userId, data, log) may throw; the PC
// then sends the same changes again later.
const eventHandlers = new Map();
function onEvent(type, fn) {
  if (!TOOL_RX.test(type)) throw new Error(`Bad PC Link event name: ${type}`);
  if (!eventHandlers.has(type)) eventHandlers.set(type, []);
  eventHandlers.get(type).push(fn);
}

async function handleEvent(device, type, data, log) {
  if (typeof type !== 'string' || !TOOL_RX.test(type)) return { ok: false, error: 'bad event name' };
  const allowedGroups = new Set(device.tools.map(groupOf));
  if (!allowedGroups.has(groupOf(type))) return { ok: false, error: `this PC does not allow "${groupOf(type)}"` };
  const fns = eventHandlers.get(type) || [];
  if (!fns.length) return { ok: false, error: 'nothing in Vault listens for this event' };
  let summary = null;
  for (const fn of fns) summary = (await fn(device.userId, data, log)) || summary;
  // a log row, so the PC Link page shows what the PC sent as well as what Vault asked for
  await pool.query(
    `INSERT INTO pc_link_jobs ("userId", tool, summary, source, status, "expiresAt", "startedAt", "finishedAt") VALUES ($1, $2, $3, 'pc', 'done', NOW(), NOW(), NOW())`,
    [device.userId, type, summary ? String(summary).slice(0, 300) : null]);
  return { ok: true, summary };
}

// ── used by the routes the PC program calls ──

async function deviceForToken(token) {
  if (!/^[0-9a-f]{64}$/.test(String(token || ''))) return null;
  const { rows } = await pool.query(`SELECT id, "userId" FROM pc_link_devices WHERE "tokenHash" = $1`, [hashToken(token)]);
  return rows[0] || null;
}

const cleanTools = (list) => (Array.isArray(list) ? list : []).filter((t) => typeof t === 'string' && TOOL_RX.test(t)).slice(0, 200);
const cleanText = (v, n) => (v == null ? null : String(v).replace(/[^\w.\- ]/g, '').slice(0, n) || null);

async function hello(deviceId, { hostname, version, tools }) {
  await pool.query(`UPDATE pc_link_devices SET "lastSeenAt" = NOW(), hostname = COALESCE($2, hostname), "agentVersion" = COALESCE($3, "agentVersion"), tools = $4 WHERE id = $1`,
    [deviceId, cleanText(hostname, 80), cleanText(version, 20), JSON.stringify(cleanTools(tools))]);
}

async function touch(deviceId) {
  await pool.query(`UPDATE pc_link_devices SET "lastSeenAt" = NOW() WHERE id = $1`, [deviceId]);
}

async function housekeeping(userId) {
  await pool.query(`UPDATE pc_link_jobs SET status = 'expired', "finishedAt" = NOW(), error = 'The PC was not on in time.' WHERE "userId" = $1 AND status = 'queued' AND "expiresAt" < NOW()`, [userId]);
  await pool.query(`UPDATE pc_link_jobs SET status = 'failed', "finishedAt" = NOW(), error = 'The PC took this job and never answered.' WHERE "userId" = $1 AND status = 'running' AND "startedAt" < NOW() - ($2 || ' minutes')::interval`, [userId, String(RUNNING_LIMIT_MIN)]);
  await pool.query(`UPDATE pc_link_jobs SET args = '{}', result = NULL WHERE "userId" = $1 AND status IN ('done', 'failed', 'expired') AND "finishedAt" < NOW() - ($2 || ' minutes')::interval AND (args <> '{}' OR result IS NOT NULL)`, [userId, String(KEEP_DATA_MIN)]);
  await pool.query(`DELETE FROM pc_link_jobs WHERE "userId" = $1 AND "createdAt" < NOW() - ($2 || ' days')::interval AND status <> 'queued'`, [userId, String(KEEP_JOBS_DAYS)]);
}

// The oldest waiting job this PC allows, marked running
async function claimNext(userId, tools) {
  const { rows } = await pool.query(
    `UPDATE pc_link_jobs SET status = 'running', "startedAt" = NOW()
     WHERE id = (SELECT id FROM pc_link_jobs WHERE "userId" = $1 AND status = 'queued' AND "expiresAt" > NOW() AND tool = ANY($2::text[])
                 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, tool, args`, [userId, tools]);
  return rows[0] || null;
}

async function finishJob(userId, jobId, { ok, result, error }, log) {
  const { rows } = await pool.query(
    `UPDATE pc_link_jobs SET status = $3, result = $4, error = $5, "finishedAt" = NOW()
     WHERE id = $1 AND "userId" = $2 AND status = 'running' RETURNING id, "userId", tool, args, result, "createdAt"`,
    [jobId, userId, ok ? 'done' : 'failed', ok ? JSON.stringify(result ?? null) : null, ok ? null : String(error || 'Failed').slice(0, 1000)]);
  const job = rows[0];
  if (!job || !ok) return !!job;
  for (const fn of handlers.get(job.tool) || []) {
    try { await fn(job); } catch (err) { log?.error({ err, tool: job.tool, jobId }, '[pcLink] result handler failed'); }
  }
  return true;
}

// ── owner's side ──

// A new key replaces the old one; the old PC program stops working until set up with the new key. Plain key returned once.
async function createKey(userId) {
  const token = newToken();
  await pool.query(
    `INSERT INTO pc_link_devices ("userId", "tokenHash") VALUES ($1, $2)
     ON CONFLICT ("userId") DO UPDATE SET "tokenHash" = EXCLUDED."tokenHash", "createdAt" = NOW(), "lastSeenAt" = NULL, hostname = NULL, "agentVersion" = NULL, tools = '[]'`,
    [userId, hashToken(token)]);
  return token;
}

module.exports = {
  runOnPc, queueOnPc, onResult, onEvent, getDevice, isOnline, PcLinkError,
  // routes only
  latestAgentVersion, deviceForToken, hello, touch, housekeeping, claimNext, finishJob, handleEvent, createKey, AGENT_PATH,
  // tests
  _test: { hashToken, refusal, cleanTools, TOOL_RX },
};
