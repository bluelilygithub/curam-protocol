'use strict';

// Graphics -> "Article images" (services/graphicsArticle.js).
// POST /api/graphics/article/read { url } -> { title, text, notice }   (free: a page fetch, no AI)
// POST /api/graphics/article/plan { title, text, wants: { featured, banner, inline }, style } -> { images, truncated }
//   Behind the paid-tool guard (graphics.js): one light-model call, logged as graphics_article, counted in the daily limit.
// The pictures themselves are drawn by the page through the existing generate / smart-crop / expand / vectorize / text routes.

const express = require('express');
const router = express.Router();
const { planArticleImages, readArticleUrl } = require('../../services/graphicsArticle');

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

router.post('/article/plan', async (req, res) => {
  try {
    const out = await planArticleImages(req.user.id, {
      title: req.body?.title,
      text: req.body?.text,
      wants: req.body?.wants,
      style: req.body?.style,
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Planning failed' });
  }
});

module.exports = router;
