'use strict';

// The Stone Visualiser guide (the round button on the Vault /stone page): points at the visualiser's real panel sections and controls.
// JSON only; it sees nothing on screen. Mounted at /api/stone-tutor behind the AI rate limit.

const { makeGuideRouter } = require('./guideRouter');
const { askStoneTutor } = require('../services/stoneTutor');

module.exports = makeGuideRouter({ ask: askStoneTutor, source: 'stoneTutor', productName: 'Stone Visualiser', logTag: '[stone/tutor]' });
