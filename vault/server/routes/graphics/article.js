'use strict';

// Graphics -> "Article images", following the owner's genai-image-workflow skill (services/imageWorkflow, docs/image-workflow.md).
// POST /api/graphics/article/read { url } -> { title, text, notice }                       free: a page fetch, no AI
// GET  /api/graphics/article/workflow -> { checklist, styleSource, skillSource, placeholders }  free: which skill and style are in use
// POST /api/graphics/article/interview { title, text, wants } -> { takeaway, groups[questions], styleSource, skillSource }
// POST /api/graphics/article/briefs { title, text, wants, answers, style, sizes, rewrite? } -> { images[{ brief, description, ... }] }
// POST /api/graphics/article/plan { title, text, wants, style, sizes } -> the skill's non-interactive mode: { images, assumptions }
// POST /api/graphics/article/edit-instruction { item, detail } -> { instruction }   one change from the skill's edit template
// Every AI answer carries { prompt, system }: the exact text sent. Sending { ..., prompt } back uses that edited text instead.
// The AI routes are behind the paid-tool guard (graphics.js): light model, logged as graphics_article, counted in the daily limit.
// The pictures are drawn by the page through the existing generate / change / smart-crop / expand / vectorize / text routes.

const express = require('express');
const router = express.Router();
const { readArticleUrl } = require('../../services/graphicsArticle');
const wf = require('../../services/imageWorkflow');
const article = require('../../services/imageWorkflow/article');

const fail = (res, err, fallback) => res.status(err.status || 500).json({ error: err.message || fallback });
const input = (b = {}) => ({ title: b.title, text: b.text, wants: b.wants, style: b.style, sizes: b.sizes || {} });
// `prompt` (optional): the person's edited version of the prompt the page was shown; it is sent instead of the one Vault builds
const edited = (b = {}) => (typeof b.prompt === 'string' ? b.prompt : undefined);

router.post('/article/read', async (req, res) => {
  try {
    const url = String(req.body?.url || '').trim();
    if (!url) return res.status(400).json({ error: 'Enter the address of the article' });
    const out = await readArticleUrl(url);
    if (!out.text) return res.status(422).json({ error: 'No article text was found on that page. Paste the text instead.' });
    res.json({ ok: true, ...out });
  } catch (err) {
    // Fetch errors (private address, not found, blocked) are the person's to fix, so say them plainly.
    res.status(err.status || 400).json({ error: `Could not read that page: ${err.message || 'unknown error'}. Paste the text instead.` });
  }
});

router.get('/article/workflow', async (req, res) => {
  try {
    const skill = await wf.loadSkill(req.user.id);
    const style = await wf.resolveStyle(req.user.id, skill);
    res.json({ checklist: wf.checklist(skill.files), styleSource: style.sourceLabel, skillSource: skill.sourceLabel, placeholders: style.placeholders, banned: style.banned });
  } catch (err) { fail(res, err, 'Could not read the image workflow.'); }
});

router.post('/article/interview', async (req, res) => {
  try { res.json({ ok: true, ...(await article.interview(req.user.id, { ...input(req.body), prompt: edited(req.body) })) }); } catch (err) { fail(res, err, 'The questions could not be prepared.'); }
});

router.post('/article/briefs', async (req, res) => {
  try {
    res.json({ ok: true, ...(await article.writeBriefs(req.user.id, { ...input(req.body), answers: req.body?.answers, rewrite: req.body?.rewrite, prompt: edited(req.body) })) });
  } catch (err) { fail(res, err, 'The briefs could not be written.'); }
});

router.post('/article/plan', async (req, res) => {
  try { res.json({ ok: true, ...(await article.planNonInteractive(req.user.id, input(req.body))) }); } catch (err) { fail(res, err, 'Planning failed'); }
});

router.post('/article/edit-instruction', async (req, res) => {
  try { res.json({ ok: true, ...(await article.editInstruction(req.user.id, { item: req.body?.item, detail: req.body?.detail, prompt: edited(req.body) })) }); } catch (err) { fail(res, err, 'Could not word that change.'); }
});

module.exports = router;
