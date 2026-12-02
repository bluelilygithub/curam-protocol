'use strict';

// POST /api/graphics/change { imageDataUrl, instruction } -> { imageDataUrl, width, height, cost }
// "Change this picture" in Generate and Article images: the SAME picture, changed by words, through Sketchbook's instruction-following
// edit model (services/sketchbookEngine.js change(): FAL, env SKETCHBOOK_EDIT_MODEL; on a local copy ComfyUI image-to-image, which only
// nudges). Behind the paid-tool guard (graphics.js), logged as graphics_change, priced by cost-preview?tool=change.

const express = require('express');
const router = express.Router();
const engine = require('../../services/sketchbookEngine');
const wf = require('../../services/imageWorkflow');

const INSTRUCTION_MAX = 800;

// One change, ending with the genai-image-workflow skill's preserve clause (edit-templates.md). `exact`: the instruction was already worded
// from the skill's template (POST /article/edit-instruction) and ends with that clause, so it is sent as it is.
function buildEditPrompt(instruction, preserve = wf.DEFAULT_PRESERVE, exact = false) {
  return [
    exact ? instruction : `Edit this picture: ${instruction}`,
    exact ? '' : preserve,
    'No captions, no lettering, no watermark.',
  ].filter(Boolean).join('\n');
}

router.post('/change', async (req, res) => {
  try {
    const instruction = String(req.body?.instruction || '').replace(/\s+/g, ' ').trim().slice(0, INSTRUCTION_MAX);
    if (!instruction) return res.status(400).json({ error: 'Say what should change' });
    if (!/^data:image\//i.test(String(req.body?.imageDataUrl || ''))) return res.status(400).json({ error: 'A valid image is required' });
    const src = await engine.normalise(req.body.imageDataUrl); // a JPEG at most 1024px: what the edit model takes, and a small upload
    const preserve = wf.preserveClause((await wf.loadSkill(req.user.id)).files);
    const out = await engine.change({ userId: req.user.id, prompt: buildEditPrompt(instruction, preserve, req.body?.exact === true), imageDataUrl: src.imageDataUrl, feature: 'graphics_change' });
    const done = await engine.normalise(out.imageDataUrl);
    res.json({ ok: true, imageDataUrl: done.imageDataUrl, width: done.width, height: done.height, model: out.model, cost: { usd: out.costUsd } });
  } catch (err) {
    if (err.code === 'CONTENT_RESTRICTED') return res.status(422).json({ error: err.message, code: err.code, matches: err.matches });
    if (err.status === 400) return res.status(400).json({ error: err.message });
    // Never pass the provider's own status on (a 401 would sign the person out of Vault); its text goes to the log only.
    console.warn('[graphics-change] edit failed:', err.message);
    res.status(502).json({ error: 'The image service could not change the picture. Try again, or put it differently.' });
  }
});

module.exports = router;
module.exports.buildEditPrompt = buildEditPrompt;
