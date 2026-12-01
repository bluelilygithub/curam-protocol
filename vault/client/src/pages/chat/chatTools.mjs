// What the Chat page shows in its left-hand list, the hover text for it, the (i) box, and the controls its guide (the round button)
// can point at. The ids are the guide's catalogue (server/services/chatTutor.js); `node server/services/chatTutor.test.js` fails if the
// two lists drift apart. `tool` is the left-hand item the guide's Open button shows. Recent chats are added to the list by the page.

export const CHAT_TOOLS = [
  { id: 'new', label: 'New chat', group: 'Chats', icon: 'plus' },
  { id: 'history', label: 'Chat History', group: 'Chats', icon: 'clock' },
  { id: 'compose', label: 'Message box', group: 'This chat', icon: 'send' },
  { id: 'attach', label: 'Attach a file', group: 'This chat', icon: 'upload' },
  { id: 'link', label: 'Attach a web page', group: 'This chat', icon: 'link' },
  { id: 'files', label: 'Workspace files', group: 'This chat', icon: 'files', projectOnly: true },
  { id: 'settings', label: 'Chat settings', group: 'This chat', icon: 'settings' },
  { id: 'rename', label: 'Rename', group: 'Keep and share', icon: 'pen-line', needsChat: true },
  { id: 'star', label: 'Star', group: 'Keep and share', icon: 'star', needsChat: true },
  { id: 'summarize', label: 'Summarize', group: 'Keep and share', icon: 'sparkles', needsChat: true },
  { id: 'save-notes', label: 'Save chat to Notes', group: 'Keep and share', icon: 'pen-line', needsChat: true },
  { id: 'download', label: 'Download', group: 'Keep and share', icon: 'file-down', needsChat: true },
  { id: 'delete', label: 'Delete chat', group: 'Keep and share', icon: 'trash', needsChat: true },
];

export const GROUPS = ['Chats', 'This chat', 'Keep and share'];

export const GROUP_TIPS = {
  Chats: 'Start a new chat, or find an earlier one. Your most recent chats are listed below.',
  'This chat': 'Write a message, give the chat files or web pages to read, and choose the model and other settings.',
  'Keep and share': 'Name, star, shorten, save, download or delete the chat that is open.',
};

export const TOOL_TIPS = {
  new: 'Start a blank chat here. The chat you were in is kept and stays in Recent chats and Chat History.',
  history: 'Every chat you have had, with search, stars and bookmarks. In a project it opens filtered to that project.',
  compose: 'Jump to the message box. Enter sends, Shift+Enter adds a line, @ adds files, emails, calendar events or a web search.',
  attach: 'Add a file (PDF, Word, text, code or a picture) for this chat to read. You can also paste a picture into the message box.',
  link: 'Give this chat a web page address to read before it answers.',
  files: 'The project\'s files: pin a file so every chat in the project can read it.',
  settings: 'Model, temperature, web search, My notes, reasoning, the read-aloud voice, and Export / Share.',
  rename: 'Give this chat a name you will recognise later.',
  star: 'Star this chat so it is easy to find in Chat History.',
  summarize: 'Shorten a long chat into a summary the AI works from, to keep answers fast and cheaper. You can put the full chat back.',
  'save-notes': 'Save the whole conversation as a note in Notes.',
  download: 'Download this conversation as a Markdown file.',
  delete: 'Delete this chat. It asks first, and the chat waits in the recycle bin for 30 days.',
};

// One short line per item, used by the guide and the hover text; the page has no separate screens, so these stay short.
export const TOOL_BLURBS = {
  new: 'A blank chat in the same place: Quick chat, or the project you are in.',
  history: 'Find, open, move or restore earlier chats.',
  compose: 'Type or speak your message and send it.',
  attach: 'Files this chat should read.',
  link: 'Web pages this chat should read.',
  files: 'Files every chat in this project can read.',
  settings: 'How this chat answers.',
  rename: 'Name this chat.',
  star: 'Mark this chat as important.',
  summarize: 'Make a long chat shorter.',
  'save-notes': 'Keep this chat in Notes.',
  download: 'Save this chat as a file.',
  delete: 'Remove this chat (recycle bin for 30 days).',
};

// The longer text for the (i) "How Chat works" box.
export const HOW_IT_WORKS = [
  ['Quick chat or a project', 'Quick chat is for anything: it has no project files, but your memory and persona still apply. A project chat also reads the project\'s brief, pinned files and web pages. On a blank chat, the Context list under the welcome text switches between them before you send.'],
  ['Writing a message', 'Type in the message box, or press the microphone and speak. Enter sends; Shift+Enter starts a new line. Type @ to add a file, an email, a calendar event or a web search to the message. Press the square button to stop an answer part-way.'],
  ['Giving it things to read', 'Attach a file (the upload button) or a web page (the link button) for this chat. In a project, Workspace files lets you pin a file so every chat in the project can read it. The "Files in context" bar above the conversation shows what this chat can see.'],
  ['Settings', 'Chat settings holds the model (when your workspace lets you choose), temperature (how adventurous the wording is), Web search, My notes (the chat reads your matching notes and shows which ones it used), Reasoning for the larger models, the read-aloud voice, and Export / Share (PDF, JSON, email the thread, extract tasks).'],
  ['Working with a reply', 'Under each reply: read it aloud, save it to Notes, save it as Markdown, open it in the side panel, or branch it into a new chat. Select some text in a reply to turn it into a task. Suggested follow-up questions can be asked here or branched.'],
  ['Keeping and finding chats', 'Your recent chats are in the list on the left; Chat History has all of them with search and stars. Rename, Star, Summarize, Save chat to Notes, Download and Delete work on the chat that is open. A deleted chat waits in the recycle bin for 30 days.'],
  ['The guide', 'The round button at the bottom right is the Chat guide: ask it how to do something here and it points at the right controls. It cannot see your chats.'],
];

// Everything the guide can point at: the left-hand items plus the controls they lead to.
export const GUIDE_TOOLS = [
  ...CHAT_TOOLS.map((t) => ({ id: t.id, label: t.label, tool: t.id })),
  { id: 'context', label: 'Context', tool: 'new' },
  { id: 'recent', label: 'Recent chats', tool: 'history' },
  { id: 'mic', label: 'Microphone', tool: 'compose' },
  { id: 'mention', label: '@ in the message box', tool: 'compose' },
  { id: 'stop', label: 'Stop', tool: 'compose' },
  { id: 'reply-actions', label: 'Reply buttons', tool: 'compose' },
  { id: 'selection', label: 'Select text in a reply', tool: 'compose' },
  { id: 'follow-ups', label: 'Follow-up questions', tool: 'compose' },
  { id: 'model', label: 'Model', tool: 'settings' },
  { id: 'temperature', label: 'Temperature', tool: 'settings' },
  { id: 'web-search', label: 'Web search', tool: 'settings' },
  { id: 'my-notes', label: 'My notes', tool: 'settings' },
  { id: 'reasoning', label: 'Reasoning', tool: 'settings' },
  { id: 'voice', label: 'Read-aloud voice', tool: 'settings' },
  { id: 'export', label: 'Export / Share', tool: 'settings' },
];
