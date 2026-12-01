'use strict';

// The Chat History guide (the round button on /history): points at the page's real controls for a job, or says one is missing / the
// job is beyond Chat History. JSON only; it sees no chats. Mounted at /api/chat-history-tutor behind the AI rate limit.
const { makeGuideRouter } = require('./guideRouter');
const { askChatHistoryTutor } = require('../services/chatHistoryTutor');

module.exports = makeGuideRouter({ ask: askChatHistoryTutor, source: 'chatHistoryTutor', productName: 'Chat History', logTag: '[history/tutor]' });
