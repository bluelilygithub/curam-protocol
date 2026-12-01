'use strict';

// Design Lifter projects (docs/design-lifter.md, "Projects and pages", M3). A project is a brief (business name, offer, audience, tone
// notes, must-haves) plus pages built in one design's style. Each page keeps every version: a build, a change request or a restore makes
// a new one and becomes current. Builds and changes are background jobs on the page row (status building / ready / failed, stage,
// progress), polled by the page; a failed change leaves the current version as it was. At most 2 builds run at once per person, one per page.
// M3 builds the homepage only (pageBuilder.OUTLINES); M4 adds the internal page types, chrome sync and links.
// Delete goes to the recycle bin: a project with its pages and versions ('design-lifter-project'), a page with its versions
// ('design-lifter-page'). Every query filters on "userId"; another person's id answers 404.
// Injectable (pool, runPage) so tests need no model.

const { PAGE_TYPES } = require('./pageBuilder');

const MAX_RUNNING = 2;
const BRIEF_FIELDS = { businessName: 120, offer: 1000, audience: 600, toneNotes: 600, mustHaves: 1000 };
const err = (message, status) => Object.assign(new Error(message), { status, expose: true }); // expose: written for the person
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

function cleanBrief(brief) {
  const b = brief && typeof brief === 'object' ? brief : {};
  return Object.fromEntries(Object.entries(BRIEF_FIELDS).map(([k, max]) => [k, String(b[k] || '').trim().slice(0, max)]));
}

const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60);

function withCost(u) {
  let costUsd = null;
  try { costUsd = require('../costCalculator').calculateCost(u.model, u.inputTokens || 0, u.outputTokens || 0); } catch { /* unknown model */ }
  return costUsd;
}

function createProjects(deps = {}) {
  const d = {
    pool: deps.pool || (() => require('../../db').pool),
    runPage: deps.runPage || ((...a) => require('./pageBuilder').runPage(...a)),
    log: deps.log || ((...a) => { try { require('../../lib/logger').getLogger().error(...a); } catch { console.error(...a); } }),
  };
  const db = () => (typeof d.pool === 'function' ? d.pool() : d.pool);
  const q = (sql, params) => db().query(sql, params);

  async function ownProject(userId, id) {
    const { rows } = await q(`SELECT * FROM dl_projects WHERE id = $1 AND "userId" = $2`, [id, userId]);
    if (!rows[0]) throw err('That project is no longer here.', 404);
    return rows[0];
  }
  async function ownPage(userId, id) {
    const { rows } = await q(`SELECT * FROM dl_pages WHERE id = $1 AND "userId" = $2`, [id, userId]);
    if (!rows[0]) throw err('That page is no longer here.', 404);
    return rows[0];
  }

  /** Projects, newest first; `designId` narrows to one design. */
  async function list(userId, { designId } = {}) {
    const { rows } = await q(
      `SELECT p.id, p.name, p."designId", p."updatedAt", p."createdAt", d.name AS "designName",
              (SELECT COUNT(*) FROM dl_pages g WHERE g."projectId" = p.id) AS "pageCount"
         FROM dl_projects p JOIN dl_designs d ON d.id = p."designId"
        WHERE p."userId" = $1 AND ($2::int IS NULL OR p."designId" = $2)
        ORDER BY p."updatedAt" DESC LIMIT 100`, [userId, designId || null]);
    return rows.map((r) => ({ ...r, pageCount: Number(r.pageCount) }));
  }

  async function create(userId, { designId, name, brief }) {
    const { rows: [design] } = await q(`SELECT id, name, status, "designMd" FROM dl_designs WHERE id = $1 AND "userId" = $2`, [Number(designId) || 0, userId]);
    if (!design) throw err('That design is no longer here.', 404);
    if (!design.designMd) throw err('This design has no design.md yet. Wait for it to be worked out (or press Re-analyse), then start a project.', 400);
    const clean = cleanBrief(brief);
    const title = String(name || '').trim().slice(0, 120) || clean.businessName || `Project in the style of ${design.name}`.slice(0, 120);
    const { rows: [p] } = await q(`INSERT INTO dl_projects ("userId", "designId", name, brief) VALUES ($1, $2, $3, $4) RETURNING id`, [userId, design.id, title, JSON.stringify(clean)]);
    return p.id;
  }

  /** The project with its design's name and its pages (no HTML). */
  async function get(userId, id) {
    const p = await ownProject(userId, id);
    const { rows: [design] } = await q(`SELECT id, name, "sourceUrl", "sourceKind" FROM dl_designs WHERE id = $1 AND "userId" = $2`, [p.designId, userId]);
    const { rows: pages } = await q(
      `SELECT g.id, g."pageType", g.title, g.slug, g.status, g.stage, g.progress, g."errorMessage", g."currentVersionId", g."updatedAt",
              (SELECT COUNT(*) FROM dl_page_versions v WHERE v."pageId" = g.id) AS "versionCount"
         FROM dl_pages g WHERE g."projectId" = $1 AND g."userId" = $2 ORDER BY (g."pageType" = 'home') DESC, g."sortOrder", g.id`, [id, userId]);
    return { ...p, brief: parse(p.brief), design, pages: pages.map((g) => ({ ...g, versionCount: Number(g.versionCount) })) };
  }

  async function update(userId, id, { name, brief }) {
    const p = await ownProject(userId, id);
    const title = name === undefined ? p.name : String(name || '').trim().slice(0, 120);
    if (!title) throw err('Give the project a name.', 400);
    const nextBrief = brief === undefined ? parse(p.brief) : cleanBrief(brief);
    await q(`UPDATE dl_projects SET name = $3, brief = $4, "updatedAt" = NOW() WHERE id = $1 AND "userId" = $2`, [id, userId, title, JSON.stringify(nextBrief)]);
    return { id, name: title, brief: nextBrief };
  }

  async function checkCapacity(userId) {
    const { rows: [n] } = await q(`SELECT COUNT(*) AS n FROM dl_pages WHERE "userId" = $1 AND status = 'building'`, [userId]);
    if (Number(n.n) >= MAX_RUNNING) throw err(`${MAX_RUNNING} pages are already being built. Wait for one to finish.`, 429);
  }

  /** Adds a page and starts its build. M3: the homepage only. */
  async function addPage(userId, projectId, { pageType = 'home', title, slug, prompt }) {
    const project = await ownProject(userId, projectId);
    if (!PAGE_TYPES.includes(pageType)) throw err('Only the homepage can be built so far; internal pages come in the next milestone.', 400);
    await checkCapacity(userId);
    const name = String(title || '').trim().slice(0, 80) || (pageType === 'home' ? 'Home' : pageType);
    const s = pageType === 'home' ? 'index' : slugify(slug || name) || `page-${Date.now()}`;
    let page;
    try {
      ({ rows: [page] } = await q(
        `INSERT INTO dl_pages ("projectId", "userId", "pageType", title, slug, prompt, status, stage, progress) VALUES ($1, $2, $3, $4, $5, $6, 'building', 'Starting', 2) RETURNING id`,
        [project.id, userId, pageType, name, s, String(prompt || '').trim().slice(0, 2000)]));
    } catch (e) {
      if (e.code === '23505') throw err(pageType === 'home' ? 'This project already has a homepage. Open it to ask for changes.' : 'A page with that address already exists.', 409);
      throw e;
    }
    await q(`UPDATE dl_projects SET "updatedAt" = NOW() WHERE id = $1`, [project.id]);
    setImmediate(() => runJob(userId, page.id, { reason: 'build' }).catch((e) => d.log({ err: { message: e.message } }, '[designLifter] page job crashed')));
    return page.id;
  }

  /** The background job: build or change, then save a new version. Never throws. */
  async function runJob(userId, pageId, { reason, request = null }) {
    try {
      const page = await ownPage(userId, pageId);
      const project = await ownProject(userId, page.projectId);
      const { rows: [design] } = await q(`SELECT "designMd", "tokensCss", tokens, "textSamples", "sourceUrl" FROM dl_designs WHERE id = $1 AND "userId" = $2`, [project.designId, userId]);
      if (!design || !design.designMd) throw err('The design for this project has no design.md any more.', 400);
      let currentHtml = null;
      if (reason === 'change') {
        const { rows: [v] } = await q(`SELECT html FROM dl_page_versions WHERE id = $1 AND "pageId" = $2`, [page.currentVersionId, pageId]);
        if (!v) throw err('This page has no version to change yet. Build it first.', 400);
        currentHtml = v.html;
      }
      const label = reason === 'change' ? 'Making the change (AI)' : 'Writing the page (AI)';
      await q(`UPDATE dl_pages SET stage = $2, progress = 5 WHERE id = $1`, [pageId, label]);
      let lastWrite = 0;
      const out = await d.runPage({
        userId, design: { ...design, tokens: parse(design.tokens) }, brief: parse(project.brief), pageType: page.pageType, title: page.title, prompt: page.prompt, currentHtml, request,
      }, {
        onProgress: (attempt, f) => {
          if (Date.now() - lastWrite < 1500) return;
          lastWrite = Date.now();
          const pct = attempt === 0 ? 5 + Math.round(f * 75) : 80 + Math.round(f * 15);
          q(`UPDATE dl_pages SET stage = $2, progress = $3 WHERE id = $1 AND status = 'building'`, [pageId, attempt === 0 ? label : 'Fixing what the checks found (AI)', pct]).catch(() => {});
        },
      });
      await saveVersion(userId, pageId, { html: out.html, reason, changeRequest: request, warnings: out.warnings, usage: out.usage });
    } catch (e) {
      const plain = e && e.expose ? e.message
        : e && e.status ? `The AI service refused the request (${e.status}). Check the model and its key in Settings, then try again.`
          : 'The page could not be built.';
      if (!(e && e.expose)) d.log({ err: { message: e && e.message, status: e && e.status } }, '[designLifter] page build failed');
      await q(`UPDATE dl_pages SET status = 'failed', stage = NULL, progress = 100, "errorMessage" = $2, "updatedAt" = NOW() WHERE id = $1`, [pageId, plain]).catch(() => {});
    }
  }

  /** A new version (next number) that becomes current; the page is ready again. */
  async function saveVersion(userId, pageId, { html, reason, changeRequest = null, warnings = [], usage = null }) {
    const client = await db().connect();
    try {
      await client.query('BEGIN');
      const { rows: [{ n }] } = await client.query(`SELECT COALESCE(MAX("versionNo"), 0) + 1 AS n FROM dl_page_versions WHERE "pageId" = $1`, [pageId]);
      const { rows: [v] } = await client.query(
        `INSERT INTO dl_page_versions ("pageId", "userId", "versionNo", html, "changeRequest", reason, warnings, model, "inputTokens", "outputTokens", "costUsd")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [pageId, userId, n, html, changeRequest ? String(changeRequest).slice(0, 2000) : null, reason, JSON.stringify(warnings || []),
          usage ? usage.model : null, usage ? usage.inputTokens : null, usage ? usage.outputTokens : null, usage ? withCost(usage) : null]);
      await client.query(`UPDATE dl_pages SET "currentVersionId" = $2, status = 'ready', stage = NULL, progress = 100, "errorMessage" = NULL, "updatedAt" = NOW() WHERE id = $1 AND "userId" = $3`, [pageId, v.id, userId]);
      await client.query(`UPDATE dl_projects SET "updatedAt" = NOW() WHERE id = (SELECT "projectId" FROM dl_pages WHERE id = $1)`, [pageId]);
      await client.query('COMMIT');
      return v.id;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  /** The page with its current version's HTML and the list of versions (no HTML), plus what the preview needs. */
  async function getPage(userId, id) {
    const page = await ownPage(userId, id);
    const { rows: versions } = await q(
      `SELECT id, "versionNo", reason, "changeRequest", warnings, model, "inputTokens", "outputTokens", "costUsd", "createdAt"
         FROM dl_page_versions WHERE "pageId" = $1 AND "userId" = $2 ORDER BY "versionNo" DESC`, [id, userId]);
    const { rows: [cur] } = page.currentVersionId ? await q(`SELECT html FROM dl_page_versions WHERE id = $1 AND "userId" = $2`, [page.currentVersionId, userId]) : { rows: [] };
    const { rows: [ctx] } = await q(
      `SELECT d."tokensCss", d.id AS "designId",
              (SELECT c.id FROM dl_captures c WHERE c."designId" = d.id AND c."attachmentId" IS NOT NULL ORDER BY (c.width = 1440) DESC, c."sortOrder" LIMIT 1) AS "sourceCaptureId"
         FROM dl_projects p JOIN dl_designs d ON d.id = p."designId" WHERE p.id = $1 AND p."userId" = $2`, [page.projectId, userId]);
    return {
      ...page, html: cur ? cur.html : null, tokensCss: ctx ? ctx.tokensCss : null, sourceCaptureId: ctx ? ctx.sourceCaptureId : null,
      versions: versions.map((v) => ({ ...v, warnings: parse(v.warnings), costUsd: v.costUsd == null ? null : Number(v.costUsd) })),
    };
  }

  async function status(userId, id) {
    const p = await ownPage(userId, id);
    return { status: p.status, stage: p.stage, progress: p.progress, errorMessage: p.errorMessage, currentVersionId: p.currentVersionId };
  }

  /** One version's HTML, to look at an older one. */
  async function versionHtml(userId, pageId, versionId) {
    const { rows } = await q(`SELECT v.html FROM dl_page_versions v WHERE v.id = $1 AND v."pageId" = $2 AND v."userId" = $3`, [versionId, pageId, userId]);
    if (!rows[0]) throw err('That version is no longer here.', 404);
    return rows[0].html;
  }

  async function change(userId, id, request) {
    const page = await ownPage(userId, id);
    const text = String(request || '').trim();
    if (!text) throw err('Say what to change.', 400);
    if (text.length > 2000) throw err('Keep the change request under 2,000 characters.', 400);
    if (page.status === 'building') throw err('This page is already being built. Wait for it to finish.', 409);
    if (!page.currentVersionId) throw err('This page has no version to change yet. Build it first.', 400);
    await checkCapacity(userId);
    const { rowCount } = await q(`UPDATE dl_pages SET status = 'building', stage = 'Starting', progress = 2, "errorMessage" = NULL, "updatedAt" = NOW() WHERE id = $1 AND "userId" = $2 AND status <> 'building'`, [id, userId]);
    if (!rowCount) throw err('This page is already being built. Wait for it to finish.', 409);
    setImmediate(() => runJob(userId, id, { reason: 'change', request: text }).catch((e) => d.log({ err: { message: e.message } }, '[designLifter] page job crashed')));
  }

  /** Builds a failed first build again (no version yet), with the same prompt. */
  async function rebuild(userId, id) {
    const page = await ownPage(userId, id);
    if (page.status === 'building') throw err('This page is already being built.', 409);
    if (page.currentVersionId) throw err('This page has a version: ask for a change instead.', 400);
    await checkCapacity(userId);
    await q(`UPDATE dl_pages SET status = 'building', stage = 'Starting', progress = 2, "errorMessage" = NULL WHERE id = $1`, [id]);
    setImmediate(() => runJob(userId, id, { reason: 'build' }).catch((e) => d.log({ err: { message: e.message } }, '[designLifter] page job crashed')));
  }

  /** Restore: copy an older version as a new current one (code only). */
  async function restore(userId, id, versionId) {
    const page = await ownPage(userId, id);
    if (page.status === 'building') throw err('Wait for the build to finish first.', 409);
    const { rows: [v] } = await q(`SELECT "versionNo", html, warnings FROM dl_page_versions WHERE id = $1 AND "pageId" = $2 AND "userId" = $3`, [versionId, id, userId]);
    if (!v) throw err('That version is no longer here.', 404);
    return saveVersion(userId, id, { html: v.html, reason: 'restore', changeRequest: `Restored version ${v.versionNo}`, warnings: parse(v.warnings) });
  }

  async function inTransaction(fn) {
    const client = await db().connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  /** Delete a project (pages and versions with it) to the recycle bin. */
  function removeProject(userId, id, { moveToBin }) {
    return inTransaction(async (client) => {
      const { rows: [p] } = await client.query(`SELECT * FROM dl_projects WHERE id = $1 AND "userId" = $2 FOR UPDATE`, [id, userId]);
      if (!p) throw err('That project is no longer here.', 404);
      const { rows: ids } = await client.query(`SELECT id, status FROM dl_pages WHERE "projectId" = $1 AND "userId" = $2`, [id, userId]);
      if (ids.some((r) => r.status === 'building')) throw err('A page is being built. Wait for it to finish before deleting the project.', 409);
      const { pages, versions } = await pagePayload(client, userId, ids.map((r) => r.id));
      const binId = await moveToBin(client, { userId, type: 'design-lifter-project', id, title: p.name, detail: `${pages.length} page${pages.length === 1 ? '' : 's'}, ${versions.length} versions`, payload: { project: p, pages, versions } });
      await client.query(`DELETE FROM dl_projects WHERE id = $1 AND "userId" = $2`, [id, userId]);
      return binId;
    });
  }

  /** Delete one page (and its versions) to the recycle bin. */
  function removePage(userId, id, { moveToBin }) {
    return inTransaction(async (client) => {
      const { rows: [g] } = await client.query(`SELECT * FROM dl_pages WHERE id = $1 AND "userId" = $2 FOR UPDATE`, [id, userId]);
      if (!g) throw err('That page is no longer here.', 404);
      if (g.status === 'building') throw err('Wait for the build to finish before deleting the page.', 409);
      const { pages, versions } = await pagePayload(client, userId, [id]);
      const binId = await moveToBin(client, { userId, type: 'design-lifter-page', id, title: g.title, detail: `${versions.length} versions`, payload: { page: pages[0], versions } });
      await client.query(`DELETE FROM dl_pages WHERE id = $1 AND "userId" = $2`, [id, userId]);
      return binId;
    });
  }

  return { list, create, get, update, addPage, rebuild, getPage, status, versionHtml, change, restore, removeProject, removePage, runJob, saveVersion };
}

async function pagePayload(client, userId, pageIds) {
  if (!pageIds.length) return { pages: [], versions: [] };
  const { rows: pages } = await client.query(`SELECT * FROM dl_pages WHERE id = ANY($1::int[]) AND "userId" = $2 ORDER BY id`, [pageIds, userId]);
  const { rows: versions } = await client.query(`SELECT * FROM dl_page_versions WHERE "pageId" = ANY($1::int[]) AND "userId" = $2 ORDER BY id`, [pageIds, userId]);
  return { pages, versions };
}

/** For a design being deleted (jobs.js remove): its projects with their pages and versions, to go in the design's bin entry. */
async function projectsPayload(client, userId, designId) {
  const { rows: projects } = await client.query(`SELECT * FROM dl_projects WHERE "designId" = $1 AND "userId" = $2 ORDER BY id`, [designId, userId]);
  if (!projects.length) return { projects: [], pages: [], versions: [] };
  const { rows: ids } = await client.query(`SELECT id, status FROM dl_pages WHERE "projectId" = ANY($1::int[]) AND "userId" = $2`, [projects.map((p) => p.id), userId]);
  if (ids.some((r) => r.status === 'building')) throw err('A page of one of this design\'s projects is being built. Wait for it to finish.', 409);
  return { projects, ...(await pagePayload(client, userId, ids.map((r) => r.id))) };
}

module.exports = { createProjects, projectsPayload, cleanBrief, slugify, BRIEF_FIELDS, MAX_RUNNING };
