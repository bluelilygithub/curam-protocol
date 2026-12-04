'use strict';

// The Games guide (the round button on Vault's /games page): points at the right game and its controls for what a person wants to do, or
// says it is missing / beyond Games. JSON only; it sees no games or scores. Mounted at /api/games-tutor behind the AI rate limit.
const { makeGuideRouter } = require('./guideRouter');
const { askGamesTutor } = require('../services/gamesTutor');

module.exports = makeGuideRouter({ ask: askGamesTutor, source: 'gamesTutor', productName: 'Games', logTag: '[games/tutor]' });
