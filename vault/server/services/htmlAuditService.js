'use strict';

const { pool } = require('../db');
const { runLighthousePair } = require('./htmlLighthouse');
const { captureIf, makeFingerprint } = require('./SuggestionService');
const { fetchPageSource, gzip, gunzip } = require('./htmlPageSource');
const { compareRuns, worstDrop, compareForPrompt, urlKey } = require('./htmlRunCompare');
const { normaliseHttpUrl } = require('./htmlFetch');

const KEEP_SOURCE_RUNS = 5; // raw page source kept for the newest runs of each address; older runs keep only the summary

function parseJson(val) {
  if (val == null) return {};
  if (typeof val === 'string') {
    try { return JSON.parse(val); } catch { return {}; }
  }
  return val;
}

function hostnameOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function rowToAudit(row) {
  const report = parseJson(row.report);
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    hostname: hostnameOf(row.url),
    score: Number(row.score),
    summary: row.summary || report.summary || '',
    strategy: row.strategy || report.strategy || 'both',
    report,
    actionsDone: parseJson(row.actionsDone),
    changeNotes: row.changeNotes || '',
    hasSource: !!row.hasSource,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function listAudits(userId) {
  const { rows } = await pool.query(
    `SELECT id, name, url, score, summary, strategy, "createdAt", "updatedAt"
       FROM html_audits
      WHERE "userId"=$1
      ORDER BY "updatedAt" DESC
      LIMIT 80`,
    [userId]
  );
  return rows.map((r) => rowToAudit(r));
}

async function getAudit(userId, id) {
  const { rows } = await pool.query(
    `SELECT id, name, url, score, summary, strategy, report, "actionsDone", "changeNotes", "createdAt", "updatedAt",
            ("pageSource" IS NOT NULL) AS "hasSource"
       FROM html_audits WHERE id=$1 AND "userId"=$2`,
    [id, userId]
  );
  if (!rows[0]) return null;
  return rowToAudit(rows[0]);
}

/** The newest run of the same address saved before this one, or null. */
async function previousRunId(userId, audit) {
  const { rows } = await pool.query(
    `SELECT id, url FROM html_audits
      WHERE "userId"=$1 AND id<>$2 AND "createdAt" <= $3
      ORDER BY "createdAt" DESC, id DESC LIMIT 500`,
    [userId, audit.id, audit.createdAt]
  );
  const key = urlKey(audit.url);
  return rows.find((r) => urlKey(r.url) === key)?.id || null;
}

/** Compare a run with `withId`, or with the previous run of the same address. Returns null when there is nothing to compare with. */
async function compareAudits(userId, id, withId = null) {
  const audit = await getAudit(userId, id);
  if (!audit) return null;
  const otherId = withId || await previousRunId(userId, audit);
  if (!otherId || Number(otherId) === audit.id) return { audit, compare: null };
  const other = await getAudit(userId, Number(otherId));
  if (!other) return { audit, compare: null };
  const [older, newer] = new Date(other.createdAt) <= new Date(audit.createdAt) ? [other, audit] : [audit, other];
  return { audit, compare: compareRuns(older, newer) };
}

async function getPageSource(userId, id) {
  const { rows } = await pool.query(
    `SELECT url, "createdAt", "pageSource" FROM html_audits WHERE id=$1 AND "userId"=$2`,
    [id, userId]
  );
  if (!rows[0]?.pageSource) return null;
  return { url: rows[0].url, createdAt: rows[0].createdAt, html: gunzip(rows[0].pageSource) };
}

const EXPLAIN_SYSTEM = `You explain why a web page's Google PageSpeed (Lighthouse) results changed between two test runs, for a website owner who is not technical.
You get the measured differences and the likely causes Vault found by fixed rules. Use only those facts: never invent a file, a number or a cause.
If the owner says what they changed before the newer run, say which measured changes fit what they did and which do not; their note is a claim, so do not treat it as proof.
Write 3 to 6 short paragraphs or a short list, in plain Australian English:
1. What changed that matters, mobile first.
2. The most likely cause of each big change, naming the file, script, image or page change from the facts.
3. What to do next (undo, fix or keep), and what to re-test.
Say plainly when the facts do not show a clear cause, or when a warning (a Lighthouse upgrade, a slower test machine) could explain it. Explain web terms in a few everyday words.`;

/** "Explain in plain English": one cheap-model call over the comparison. */
async function explainCompare(userId, id, withId = null, deps = {}) {
  const res = await compareAudits(userId, id, withId);
  if (!res?.compare) return null;
  const getModels = deps.getModels || require('./modelResolver').getModelsForUser;
  const call = deps.callModel || require('./callModel').callModel;
  const modelId = (await getModels(userId)).light;
  if (!modelId) throw Object.assign(new Error('No AI model is set up in Settings'), { status: 400 });
  const result = await call(modelId, compareForPrompt(res.compare), { system: EXPLAIN_SYSTEM, maxTokens: 900, returnUsage: true, timeoutMs: 60000 });
  (deps.logUsage || require('../utils/logUsage').logUsage)({
    userId, model: result.model || modelId, inputTokens: result.inputTokens, outputTokens: result.outputTokens, feature: 'page_speed_explain', latencyMs: result.latencyMs,
  });
  return { text: String(result.text || '').trim(), model: result.model || modelId };
}

async function deleteAudit(userId, id) {
  const { rowCount } = await pool.query(
    `DELETE FROM html_audits WHERE id=$1 AND "userId"=$2`,
    [id, userId]
  );
  return rowCount > 0;
}

const MAX_NOTES = 4000;
const cleanNotes = (v) => String(v || '').trim().slice(0, MAX_NOTES);

/** "Changes I made": save the paragraph on one run. Returns the saved text, or null when the run is not found. */
async function setChangeNotes(userId, id, notes) {
  const text = cleanNotes(notes);
  const { rowCount } = await pool.query(
    `UPDATE html_audits SET "changeNotes"=$1 WHERE id=$2 AND "userId"=$3`,
    [text, id, userId]
  );
  return rowCount ? text : null;
}

async function createAudit(userId, { url, name, changeNotes } = {}) {
  const target = normaliseHttpUrl(url);
  // The page source is fetched alongside the two Google tests; a failed fetch never fails the run.
  const [report, src] = await Promise.all([runLighthousePair(target), fetchPageSource(target)]);
  report.pageSource = src.ok
    ? { fetchedAt: src.fetchedAt, status: src.status, finalUrl: src.finalUrl, summary: src.summary }
    : { fetchedAt: src.fetchedAt, status: src.status, problem: src.problem };
  const host = hostnameOf(report.finalUrl || target);
  const projectName = String(name || '').trim() || host;
  const savedUrl = report.finalUrl || target;

  const { rows } = await pool.query(
    `INSERT INTO html_audits ("userId", name, url, score, summary, strategy, report, "pageSource", "changeNotes")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, name, url, score, summary, strategy, report, "actionsDone", "changeNotes", "createdAt", "updatedAt", ("pageSource" IS NOT NULL) AS "hasSource"`,
    [
      userId,
      projectName.slice(0, 80),
      savedUrl,
      report.score,
      report.summary,
      'both',
      JSON.stringify(report),
      src.ok ? gzip(src.html) : null,
      cleanNotes(changeNotes),
    ]
  );
  const audit = rowToAudit(rows[0]);
  await pool.query(
    `UPDATE html_audits SET "pageSource"=NULL
      WHERE "userId"=$1 AND url=$2 AND "pageSource" IS NOT NULL
        AND id NOT IN (SELECT id FROM html_audits WHERE "userId"=$1 AND url=$2 AND "pageSource" IS NOT NULL ORDER BY "createdAt" DESC LIMIT ${KEEP_SOURCE_RUNS})`,
    [userId, savedUrl]
  ).catch((err) => console.warn('[html] prune page source:', err.message));

  // A sharp drop since the last run of this address goes to the inbox with its likely cause.
  try {
    const res = await compareAudits(userId, audit.id);
    const drop = res?.compare ? worstDrop(res.compare) : null;
    await captureIf(!!drop, {
      userId,
      source: 'html',
      category: 'alert',
      fingerprint: makeFingerprint('html', `drop:${audit.id}`),
      title: `Page speed dropped on ${host} (${drop?.device}): ${drop?.text}`.slice(0, 200),
      body: drop ? `Compared with the run of ${new Date(res.compare.before.createdAt).toLocaleDateString('en-AU')}. Likely causes:\n${drop.causes.map((c) => `- ${c}`).join('\n') || '- No clear cause found; run it again to see if it holds.'}` : '',
      context: `/html/${audit.id}`,
    });
  } catch (err) {
    console.warn('[html] compare after run:', err.message);
  }
  await captureIf(audit.score < 50, {
    userId,
    source: 'html',
    category: 'alert',
    fingerprint: makeFingerprint('html', `weak-lighthouse:${audit.id}`),
    title: `HTML Lighthouse scored ${audit.score} for ${host}`,
    body: audit.summary,
    context: `/html/${audit.id}`,
  });
  return audit;
}

const ACTION_VIEWS = new Set(['mobile', 'desktop']);
const MAX_ACTIONS_PER_VIEW = 300;

/**
 * Tick / untick one action on the Actions tab, with an optional note of what was done. Pure: returns the new actionsDone object.
 * An entry that is not done and has no note is removed. Throws (status 400) on bad input.
 */
function applyActionUpdate(current, { view, key, done, note }, now = new Date()) {
  const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
  if (!ACTION_VIEWS.has(view)) throw bad('view must be mobile or desktop');
  const k = String(key || '').trim();
  if (!k || k.length > 160) throw bad('action key is required (max 160 characters)');
  const cleanNote = note == null ? null : String(note).slice(0, 1000);
  const next = { ...(current && typeof current === 'object' ? current : {}) };
  const bag = { ...(next[view] && typeof next[view] === 'object' ? next[view] : {}) };
  const prev = bag[k] || {};
  const isDone = done == null ? !!prev.done : !!done;
  const entry = {
    done: isDone,
    doneAt: isDone ? (prev.done && prev.doneAt ? prev.doneAt : now.toISOString()) : null,
    note: cleanNote == null ? (prev.note || '') : cleanNote.trim(),
  };
  if (!entry.done && !entry.note) delete bag[k];
  else bag[k] = entry;
  if (Object.keys(bag).length > MAX_ACTIONS_PER_VIEW) throw bad('too many actions');
  next[view] = bag;
  return next;
}

async function setActionDone(userId, id, update) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT "actionsDone" FROM html_audits WHERE id=$1 AND "userId"=$2 FOR UPDATE`,
      [id, userId]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    const next = applyActionUpdate(parseJson(rows[0].actionsDone), update);
    // "updatedAt" is left alone on purpose: the run list is ordered by it and ticking should not reorder it.
    await client.query(
      `UPDATE html_audits SET "actionsDone"=$1 WHERE id=$2 AND "userId"=$3`,
      [JSON.stringify(next), id, userId]
    );
    await client.query('COMMIT');
    return next;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  listAudits, getAudit, createAudit, deleteAudit, setActionDone, applyActionUpdate, compareAudits, getPageSource, explainCompare, setChangeNotes,
};
