// What the Chat History page shows in its left-hand list, the hover text for it, the (i) box, and the controls its guide (the round
// button) can point at. The ids are the guide's catalogue (server/services/chatHistoryTutor.js); `node server/services/chatHistoryTutor.test.js`
// fails if the two lists drift apart. `tool` is the left-hand item the guide's Open button shows.

export const HISTORY_TOOLS = [
  { id: 'history', label: 'All chats', group: 'Find chats', icon: 'clock' },
  { id: 'bookmarks', label: 'Bookmarks', group: 'Find chats', icon: 'star' },
  { id: 'deleted', label: 'Deleted', group: 'Find chats', icon: 'trash' },
  { id: 'new', label: 'New chat', group: 'Start', icon: 'plus' },
];

export const GROUPS = ['Find chats', 'Start'];

export const GROUP_TIPS = {
  'Find chats': 'Every chat you have had, the messages you bookmarked, and chats you deleted (to get them back).',
  Start: 'Start a new chat from here.',
};

export const TOOL_TIPS = {
  history: 'Every chat, newest first, in Quick chat and all your projects. Pick a time period, filter by words, open a chat, or move a quick chat into a project.',
  bookmarks: 'Messages you starred inside a chat, grouped by chat. Press one to open that chat.',
  deleted: 'Chats you deleted. Restore one within 30 days of deleting it; older deletions made before the recycle bin are kept until restored.',
  new: 'Start a new chat. When the list is showing one project, the chat starts in that project; otherwise it is a Quick chat.',
};

export const TOOL_BLURBS = {
  history: 'Find and open any chat.',
  bookmarks: 'Messages you saved with the star.',
  deleted: 'Get a deleted chat back.',
  new: 'A blank chat, in the project you are viewing or as a Quick chat.',
};

// The longer text for the (i) "How Chat History works" box.
export const HOW_IT_WORKS = [
  ['All chats', 'Every chat you have had, newest first, from Quick chat and all your projects. Each row shows where the chat lives, the date, its name and the start of the last message. Press a row to open the chat where you left it.'],
  ['Narrowing the list', 'The period buttons (Today, Last 7 days, This month, Custom and so on) choose which dates are shown. The filter box narrows the list by the chat\'s name, its project, or its last message. Opened from a project, the list shows only that project; Clear filter shows everything again.'],
  ['Moving a quick chat', 'A Quick chat has a Move button on its row. Pick a project and the chat moves there, so it can read the project\'s files from then on.'],
  ['Bookmarks', 'In a chat, hover a message and press the star to bookmark it. Bookmarks lists those messages here, grouped by chat; press one to open the chat.'],
  ['Deleted chats', 'A deleted chat waits in the recycle bin for 30 days: press Restore to put it back, or delete it for good. After 30 days it is gone. Chats deleted before the recycle bin existed are listed underneath and stay until you restore them.'],
  ['The guide', 'The round button at the bottom right is the Chat History guide: ask it how to find or get back a chat and it points at the right controls. It cannot see your chats.'],
];

// Everything the guide can point at: the left-hand items plus the controls inside them.
export const GUIDE_TOOLS = [
  ...HISTORY_TOOLS.map((t) => ({ id: t.id, label: t.label, tool: t.id })),
  { id: 'period', label: 'Time period', tool: 'history' },
  { id: 'filter', label: 'Filter box', tool: 'history' },
  { id: 'open-chat', label: 'Open a chat', tool: 'history' },
  { id: 'move', label: 'Move', tool: 'history' },
  { id: 'project-filter', label: 'Clear filter', tool: 'history' },
  { id: 'restore', label: 'Restore', tool: 'deleted' },
  { id: 'delete-for-good', label: 'Delete for good', tool: 'deleted' },
  { id: 'older-deleted', label: 'Deleted before the recycle bin', tool: 'deleted' },
  { id: 'bookmark-star', label: 'Bookmark a message', tool: 'bookmarks' },
];
