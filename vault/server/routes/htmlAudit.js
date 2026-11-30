'use strict';

const express = require('express');
const {
  listAudits,
  getAudit,
  createAudit,
  deleteAudit,
  setActionDone,
  compareAudits,
  getPageSource,
  explainCompare,
  setChangeNotes,
} = require('../services/htmlAuditService');
const { aiLimiter } = require('../middleware/aiRateLimit');

const router = express.Router();

const withIdOf = (req) => (req.query.with || req.body?.with ? Number(req.query.with || req.body.with) || null : null);

router.get('/audits', async (req, res) => {
  try {
    res.json(await listAudits(req.user.id));
  } catch (err) {
    console.error('[html/audits GET]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/audits', async (req, res) => {
  try {
    const audit = await createAudit(req.user.id, {
      url: req.body?.url,
      name: req.body?.name,
      changeNotes: req.body?.changeNotes,
    });
    res.status(201).json(audit);
  } catch (err) {
    console.error('[html/audits POST]', err.message);
    res.status(400).json({ error: err.message });
  }
});

// Actions tab: tick / untick one action for one device, with an optional note of what was done. Body { key, done?, note? }.
router.put('/audits/:id/actions/:view', async (req, res) => {
  try {
    const next = await setActionDone(req.user.id, Number(req.params.id), {
      view: req.params.view,
      key: req.body?.key,
      done: req.body?.done,
      note: req.body?.note,
    });
    if (!next) return res.status(404).json({ error: 'Not found' });
    return res.json({ actionsDone: next });
  } catch (err) {
    console.error('[html/audits/:id/actions PUT]', err.message);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not save' });
  }
});

// Changes I made: the owner's paragraph on one run. Body { changeNotes }.
router.put('/audits/:id/notes', async (req, res) => {
  try {
    const saved = await setChangeNotes(req.user.id, Number(req.params.id), req.body?.changeNotes);
    if (saved === null) return res.status(404).json({ error: 'Not found' });
    return res.json({ changeNotes: saved });
  } catch (err) {
    console.error('[html/audits/:id/notes PUT]', err.message);
    res.status(500).json({ error: 'Could not save' });
  }
});

// What changed: this run against ?with=<id>, or against the previous run of the same address. { compare: null } when there is none.
router.get('/audits/:id/compare', async (req, res) => {
  try {
    const out = await compareAudits(req.user.id, Number(req.params.id), withIdOf(req));
    if (!out) return res.status(404).json({ error: 'Not found' });
    return res.json({ compare: out.compare });
  } catch (err) {
    console.error('[html/audits/:id/compare GET]', err.message);
    res.status(500).json({ error: 'Could not compare these runs' });
  }
});

// "Explain in plain English": the one route here that calls a model.
router.post('/audits/:id/compare/explain', aiLimiter, async (req, res) => {
  try {
    const out = await explainCompare(req.user.id, Number(req.params.id), withIdOf(req));
    if (!out) return res.status(404).json({ error: 'There is no earlier run of this address to compare with' });
    return res.json(out);
  } catch (err) {
    console.error('[html/audits/:id/compare/explain POST]', err.message);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not write the explanation' });
  }
});

// The saved raw page source, as a plain-text download (never served as HTML from Vault's own address).
router.get('/audits/:id/source', async (req, res) => {
  try {
    const src = await getPageSource(req.user.id, Number(req.params.id));
    if (!src) return res.status(404).json({ error: 'No page source is saved for this run' });
    let host = 'page';
    try { host = new URL(src.url).hostname.replace(/[^a-z0-9.-]+/gi, '-'); } catch { /* keep default */ }
    const day = new Date(src.createdAt).toISOString().slice(0, 10);
    res.set('Content-Type', 'text/plain; charset=utf-8');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Disposition', `attachment; filename="page-source-${host}-${day}.html.txt"`);
    return res.send(src.html);
  } catch (err) {
    console.error('[html/audits/:id/source GET]', err.message);
    res.status(500).json({ error: 'Could not load the page source' });
  }
});

router.get('/audits/:id', async (req, res) => {
  try {
    const audit = await getAudit(req.user.id, Number(req.params.id));
    if (!audit) return res.status(404).json({ error: 'Not found' });
    return res.json(audit);
  } catch (err) {
    console.error('[html/audits/:id GET]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/audits/:id', async (req, res) => {
  try {
    const ok = await deleteAudit(req.user.id, Number(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[html/audits/:id DELETE]', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
