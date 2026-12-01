'use strict';

// Design Lifter (docs/design-lifter.md), milestones 1-3: capture a site's pages (background job) or store uploaded screenshots, work
// each design out (tokens, font swaps, the AI description, design.md and tokens.css), list, open, rename, re-analyse and delete designs,
// and serve the screenshots and the two files; M3: projects (a brief) and pages built in a design's style, with versions, change requests
// and restore. Mounted behind requireFeature('designLifter') and aiLimiterExcept(GET) in server/index.js:
// every POST can start model calls; reads (status polling included) are never AI-limited. Every query is the caller's own.
// Logs never carry page text, screenshots or addresses beyond the host.

const express = require('express');
const multer = require('multer');
const path = require('path');
const { normaliseHttpUrl, checkSsrf } = require('../services/htmlFetch');
const { getLogger } = require('../middleware/requestContext');
const { renderAvailable } = require('../services/restyle/renderPage');
const { createDesignJobs, MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES } = require('../services/designLifter/jobs');
const { createProjects } = require('../services/designLifter/projects');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_SCREENSHOT_BYTES, files: MAX_SCREENSHOTS } });

function createRouter({ jobs = createDesignJobs(), projects = createProjects(), moveToBin = require('../services/recycleBin').moveToBin } = {}) {
  require('../services/recycleBin').loadAdapters(); // moveToBin refuses a type whose adapter is not loaded
  const router = express.Router();
  const idOf = (req) => Number(req.params.id) || 0;

  const fail = (res, err, where) => {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    getLogger().error({ err: { name: err && err.name, message: err && err.message } }, `[design-lifter${where}]`);
    return res.status(500).json({ error: 'Something went wrong.' });
  };

  router.get('/config', (req, res) => res.json({ browser: renderAvailable(), maxScreenshots: MAX_SCREENSHOTS, maxInternalPages: 4 }));

  router.get('/designs', async (req, res) => {
    try { res.json({ designs: await jobs.list(req.user.id, { search: req.query.search }) }); } catch (err) { fail(res, err, '/designs'); }
  });

  // POST /designs/from-url { url, pages: [address or path, at most 4], name? } -> 202 { id }
  router.post('/designs/from-url', async (req, res) => {
    const body = req.body || {};
    let url;
    try {
      url = normaliseHttpUrl(body.url);
      await checkSsrf(new URL(url).hostname);
    } catch {
      return res.status(400).json({ error: 'Enter a public web address (http or https).' });
    }
    if (!renderAvailable()) return res.status(503).json({ error: 'The headless browser is not installed on this server.' });
    try {
      const id = await jobs.startFromUrl(req.user.id, { url, pages: body.pages, name: body.name });
      getLogger().info({ designLifter: { designId: id, host: new URL(url).hostname } }, '[design-lifter] capture started');
      res.status(202).json({ id });
    } catch (err) { fail(res, err, '/designs/from-url'); }
  });

  // POST /designs/from-screenshots multipart: name?, files (1-10 PNG / JPEG / WebP, 10 MB each) -> 201 { id }
  router.post('/designs/from-screenshots', (req, res) => {
    upload.array('files', MAX_SCREENSHOTS)(req, res, async (uploadErr) => {
      if (uploadErr) {
        const tooMany = uploadErr.code === 'LIMIT_FILE_COUNT' || uploadErr.code === 'LIMIT_UNEXPECTED_FILE';
        return res.status(400).json({ error: tooMany ? `At most ${MAX_SCREENSHOTS} screenshots.` : uploadErr.code === 'LIMIT_FILE_SIZE' ? 'Each screenshot must be 10 MB or smaller.' : 'The upload failed.' });
      }
      try {
        res.status(201).json({ id: await jobs.createFromScreenshots(req.user.id, { name: req.body && req.body.name, files: req.files }) });
      } catch (err) { fail(res, err, '/designs/from-screenshots'); }
    });
  });

  router.get('/designs/:id/status', async (req, res) => {
    try { res.json(await jobs.status(req.user.id, idOf(req))); } catch (err) { fail(res, err, '/status'); }
  });

  // POST /designs/:id/reanalyse -> 202: tokens, font swaps and the description again, on the stored captures (model calls)
  router.post('/designs/:id/reanalyse', async (req, res) => {
    try { await jobs.reanalyse(req.user.id, idOf(req)); res.status(202).json({ ok: true }); } catch (err) { fail(res, err, '/reanalyse'); }
  });

  // GET /designs/:id/design.md and /designs/:id/tokens.css: downloads (inline=1 shows them instead)
  for (const [name, which, type] of [['design.md', 'md', 'text/markdown'], ['tokens.css', 'css', 'text/css']]) {
    router.get(`/designs/:id/${name}`, async (req, res) => {
      try {
        const file = await jobs.fileOf(req.user.id, idOf(req), which);
        res.set('Content-Type', `${type}; charset=utf-8`);
        if (req.query.inline !== '1') res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
        res.send(file.text);
      } catch (err) { fail(res, err, `/${name}`); }
    });
  }

  router.get('/designs/:id', async (req, res) => {
    try { res.json(await jobs.get(req.user.id, idOf(req))); } catch (err) { fail(res, err, '/designs/:id'); }
  });

  router.patch('/designs/:id', async (req, res) => {
    try { res.json(await jobs.rename(req.user.id, idOf(req), req.body && req.body.name)); } catch (err) { fail(res, err, '/designs/:id patch'); }
  });

  router.delete('/designs/:id', async (req, res) => {
    try { res.json({ binId: await jobs.remove(req.user.id, idOf(req), { moveToBin }) }); } catch (err) { fail(res, err, '/designs/:id delete'); }
  });

  // ── M3: projects (a brief + pages in a design's style), pages, versions ──
  const pageId = (req) => Number(req.params.id) || 0;
  const send = (where, fn, code = 200) => async (req, res) => {
    try { const out = await fn(req); res.status(code).json(out === undefined ? { ok: true } : out); } catch (err) { fail(res, err, where); }
  };
  router.get('/projects', send('/projects', async (req) => ({ projects: await projects.list(req.user.id, { designId: Number(req.query.designId) || null }) })));
  router.post('/projects', send('/projects post', async (req) => ({ id: await projects.create(req.user.id, req.body || {}) }), 201));
  router.get('/projects/:id', send('/projects/:id', (req) => projects.get(req.user.id, idOf(req))));
  router.patch('/projects/:id', send('/projects/:id patch', (req) => projects.update(req.user.id, idOf(req), req.body || {})));
  router.delete('/projects/:id', send('/projects/:id delete', async (req) => ({ binId: await projects.removeProject(req.user.id, idOf(req), { moveToBin }) })));
  // POST /projects/:id/pages { pageType, title?, slug?, prompt } -> 202 { id }: the build runs in the background (model call)
  router.post('/projects/:id/pages', send('/projects/:id/pages', async (req) => ({ id: await projects.addPage(req.user.id, idOf(req), req.body || {}) }), 202));
  router.get('/pages/:id/status', send('/pages/:id/status', (req) => projects.status(req.user.id, pageId(req))));
  router.get('/pages/:id/versions/:versionId', send('/pages/:id/versions', async (req) => ({ html: await projects.versionHtml(req.user.id, pageId(req), Number(req.params.versionId) || 0) })));
  router.post('/pages/:id/change', send('/pages/:id/change', (req) => projects.change(req.user.id, pageId(req), req.body && req.body.request), 202));
  router.post('/pages/:id/rebuild', send('/pages/:id/rebuild', (req) => projects.rebuild(req.user.id, pageId(req)), 202));
  router.post('/pages/:id/restore/:versionId', send('/pages/:id/restore', async (req) => ({ versionId: await projects.restore(req.user.id, pageId(req), Number(req.params.versionId) || 0) })));
  router.get('/pages/:id', send('/pages/:id', (req) => projects.getPage(req.user.id, pageId(req))));
  router.delete('/pages/:id', send('/pages/:id delete', async (req) => ({ binId: await projects.removePage(req.user.id, pageId(req), { moveToBin }) })));

  router.get('/captures/:id/image', async (req, res) => {
    try {
      const file = await jobs.imageOf(req.user.id, idOf(req));
      res.set('Cache-Control', 'private, max-age=86400');
      res.type(file.mime || 'jpeg').sendFile(path.resolve(file.path), // UPLOAD_DIR may be relative (it is locally)
        (e) => { if (e && !res.headersSent) res.status(404).json({ error: 'Picture not found.' }); });
    } catch (err) { fail(res, err, '/captures/:id/image'); }
  });

  return router;
}

module.exports = createRouter();
module.exports.createRouter = createRouter;
