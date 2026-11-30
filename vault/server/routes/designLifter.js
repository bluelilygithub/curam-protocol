'use strict';

// Design Lifter (docs/design-lifter.md), milestone 1: capture a site's pages (background job) or store uploaded screenshots, list,
// open, rename and delete designs, and serve the screenshots. Mounted behind requireFeature('designLifter'). No model calls yet, so no
// aiLimiter here (it goes on the model routes when they arrive, never on the status route). Every query is the caller's own.
// Logs never carry page text, screenshots or addresses beyond the host.

const express = require('express');
const multer = require('multer');
const path = require('path');
const { normaliseHttpUrl, checkSsrf } = require('../services/htmlFetch');
const { getLogger } = require('../middleware/requestContext');
const { renderAvailable } = require('../services/restyle/renderPage');
const { createDesignJobs, MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES } = require('../services/designLifter/jobs');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_SCREENSHOT_BYTES, files: MAX_SCREENSHOTS } });

function createRouter({ jobs = createDesignJobs(), moveToBin = require('../services/recycleBin').moveToBin } = {}) {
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

  router.get('/designs/:id', async (req, res) => {
    try { res.json(await jobs.get(req.user.id, idOf(req))); } catch (err) { fail(res, err, '/designs/:id'); }
  });

  router.patch('/designs/:id', async (req, res) => {
    try { res.json(await jobs.rename(req.user.id, idOf(req), req.body && req.body.name)); } catch (err) { fail(res, err, '/designs/:id patch'); }
  });

  router.delete('/designs/:id', async (req, res) => {
    try { res.json({ binId: await jobs.remove(req.user.id, idOf(req), { moveToBin }) }); } catch (err) { fail(res, err, '/designs/:id delete'); }
  });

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
