'use strict';

// The Chat guide (the round button on the Chat page): points at Chat's real controls for a job, or says one is missing / the job is
// beyond Chat. JSON only; it sees no chats, files or notes. Mounted at /api/chat-tutor behind the AI rate limit.
const { makeGuideRouter } = require('./guideRouter');
const { askChatTutor } = require('../services/chatTutor');

module.exports = makeGuideRouter({ ask: askChatTutor, source: 'chatTutor', productName: 'Chat', logTag: '[chat/tutor]' });
