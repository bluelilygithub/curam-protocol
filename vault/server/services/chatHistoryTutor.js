'use strict';

// The Chat History guide (the round button on Vault's /history page): a person says what they want ("find the chat about oak
// pricing", "I deleted a chat by mistake", "where are my starred messages") and the guide points at the real controls, in order, or
// says plainly that Chat History does not do it. It never sees any chat. Built on guideCore.js; the ids are the page's own, listed in
// client/src/pages/chatHistory/historyTools.mjs (a test keeps the two in step). See docs/guide-chat.md.

const { createGuide, REPLY_FORMAT, VERDICT_HELP } = require('./guideCore');

const CATALOG = [
  { id: 'history', label: 'All chats', group: 'Find chats',
    does: 'Press All chats on the left (or History at the top on a phone) to list every chat, newest first, from Quick chat and all your projects. Each row shows where the chat lives, the date, its name and the start of its last message.',
    notes: 'Opened from a project chat, the list shows only that project until Clear filter is pressed.' },
  { id: 'period', label: 'Time period', group: 'Find chats',
    does: 'On All chats, press a period button above the list: All time, Today, Yesterday, This week, Last 7 days, This month, Last month, Last 30 days, or Custom to pick a From and To date.',
    notes: 'The same buttons narrow the older deleted chats on Deleted.' },
  { id: 'filter', label: 'Filter box', group: 'Find chats',
    does: 'On All chats, type in the filter box above the list. It keeps the chats whose name, project or last message contains those words.',
    notes: 'It does not search every message inside a chat, only the name, the project and the last message. It works within the period that is picked, so choose All time to look everywhere.' },
  { id: 'open-chat', label: 'Open a chat', group: 'Find chats',
    does: 'On All chats, press a row to open that chat in Chat, in Quick chat or its project, where you left it.',
    notes: '' },
  { id: 'move', label: 'Move', group: 'Find chats',
    does: 'On All chats, a Quick chat has a Move button on its row. Press it, pick the workspace (project) and press Move. From then on the chat can read that project\'s files.',
    notes: 'Only Quick chats have Move. A chat already in a project cannot be moved from here.' },
  { id: 'project-filter', label: 'Clear filter', group: 'Find chats',
    does: 'When the page says "Showing chats for" a project, press Clear filter to see the chats of every project and Quick chat.',
    notes: '' },
  { id: 'bookmarks', label: 'Bookmarks', group: 'Find chats',
    does: 'Press Bookmarks on the left (or ★ Bookmarks at the top on a phone) to see the messages you bookmarked, grouped by chat. Press a chat or a message to open that chat.',
    notes: 'The number beside Bookmarks counts them.' },
  { id: 'bookmark-star', label: 'Bookmark a message', group: 'Find chats',
    does: 'Inside a chat, hover a message and press the star to bookmark it; press it again to remove the bookmark. It then shows under Bookmarks here.',
    notes: 'Bookmarking a message is different from starring a whole chat (Star in the chat\'s menu).' },
  { id: 'deleted', label: 'Deleted', group: 'Find chats',
    does: 'Press Deleted on the left (or Deleted at the top on a phone) to see deleted chats: first the recycle bin, then the chats deleted before the recycle bin existed.',
    notes: 'A deleted chat is hidden from projects, folders, search and chat context until it is restored.' },
  { id: 'restore', label: 'Restore', group: 'Find chats',
    does: 'On Deleted, press Restore on a chat to put it back where it was, with all its messages.',
    notes: 'The recycle bin keeps a chat for 30 days after it is deleted. The same list is in Settings, Recycle bin.' },
  { id: 'delete-for-good', label: 'Delete for good', group: 'Find chats',
    does: 'On Deleted, press the bin button on a chat in the recycle bin, then Yes, to remove it for good straight away.',
    notes: 'This cannot be undone.' },
  { id: 'older-deleted', label: 'Deleted before the recycle bin', group: 'Find chats',
    does: 'On Deleted, under "Deleted before the recycle bin", chats deleted earlier are listed with their own period buttons and filter box. Press Restore to bring one back.',
    notes: 'These are not removed after 30 days; they stay until restored.' },
  { id: 'new', label: 'New chat', group: 'Start',
    does: 'Press New chat on the left (or the New chat button at the top). When the list shows one project, the chat starts in that project; otherwise it is a Quick chat.',
    notes: '' },
];

const RULES = [
  'Start from the list on the left: All chats to find and open a chat, Bookmarks for starred messages, Deleted to get a chat back, New chat to start one. On a phone the same three lists are the buttons at the top.',
  'The filter box only looks at a chat\'s name, its project and its last message, within the time period picked.',
  'A deleted chat can be restored for 30 days from the recycle bin; after that it is gone. Chats deleted before the recycle bin stay until restored.',
  'Only Quick chats can be moved into a project from here.',
  'The Open buttons in this chat only switch to a tool: they show All chats, Bookmarks or Deleted, or point at New chat. They never open, move, restore or delete a chat by themselves.',
];

const NOT_POSSIBLE = [
  'Seeing or searching your chats from this guide: it cannot see any chat. Use the filter box on All chats.',
  'Searching every message inside every chat: the filter only checks the chat name, project and last message.',
  'Getting a chat back after 30 days in the recycle bin, or after Delete for good.',
  'Moving a chat out of a project, or from one project to another, on this page.',
  'Deleting, renaming or starring a chat from this list: open the chat and use its menu.',
  'Seeing another member\'s chats.',
];

const SYSTEM = `You are the guide to Chat History in Vault for one person looking for an earlier chat, a bookmarked message or a deleted chat. They say, in everyday words, what they want to do. You point them to the right controls on the Chat History page, in order, and explain how each works.

Rules:
- Use ONLY the tools and rules given below. Never invent a button or a feature, and never promise something the notes say Chat History cannot do.
- You cannot see any chat, bookmark or deleted chat. Never state or guess what is in them or whether a chat exists: point at the control that finds it.
- Be plain and short, as to a friend who is not technical. Avoid jargon.
- Give steps in order. Each step names exactly one tool by its id and says in a sentence what to do there.
- If they deleted a chat, say it can be restored for 30 days and point at Deleted and Restore.
- If they cannot find a chat with the filter, suggest All time and fewer, simpler words, and say the filter only checks the name, project and last message.
- If you need one more fact to answer, ask ONE short question and give no steps.
${VERDICT_HELP}

${REPLY_FORMAT}`;

const guide = createGuide({
  name: 'Chat History guide', feature: 'chat_history_guide', catalog: CATALOG, rules: RULES, notPossible: NOT_POSSIBLE, system: SYSTEM,
  toolWord: 'tool', sectionTitle: 'CHAT HISTORY CONTROLS',
  fallbackAnswer: 'Sorry, I could not work that out. Could you say again which chat you want to find or get back, in a sentence?',
});

module.exports = {
  CATALOG, RULES, NOT_POSSIBLE, SYSTEM, VERDICTS: guide.VERDICTS,
  buildTutorPrompt: guide.buildPrompt, cleanMessages: guide.cleanMessages, normalizeTutorReply: guide.normalizeReply,
  askChatHistoryTutor: guide.ask,
};
