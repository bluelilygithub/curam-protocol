'use strict';

// The Chat guide (the round button on Vault's /chat and project chat pages): a person says what they want to do ("make it read my
// PDF", "use a cheaper model", "where did yesterday's chat go") and the guide points at the real controls, in order, or says plainly
// that Chat does not do it. It never sees any chat, file or note. Built on guideCore.js; the ids are the page's own, listed in
// client/src/pages/chat/chatTools.mjs (a test keeps the two in step). See docs/guide-chat.md.

const { createGuide, REPLY_FORMAT, VERDICT_HELP } = require('./guideCore');

const CATALOG = [
  { id: 'new', label: 'New chat', group: 'Chats',
    does: 'Press New chat at the top of the list on the left (or + New chat in the chat list at the top of the page) for a blank chat in the same place: Quick chat, or the project you are in. Ctrl+N does the same.',
    notes: 'The chat you were in is kept. A chat is only saved once its first message is sent.' },
  { id: 'context', label: 'Context', group: 'Chats',
    does: 'On a blank chat, the Context list under the welcome text chooses Quick chat or one of your projects before the first message is sent.',
    notes: 'Quick chat has no project files; your memory and persona still apply. A project chat also reads the project\'s brief, pinned files and web pages. After the first message the place is fixed here; a chat can be moved to a project later from Chat History.' },
  { id: 'history', label: 'Chat History', group: 'Chats',
    does: 'Press Chat History on the left (or in the top bar) to see every chat, search them, see stars and bookmarks, move a chat to a project, and restore a deleted chat.',
    notes: 'From a project chat it opens already filtered to that project.' },
  { id: 'recent', label: 'Recent chats', group: 'Chats',
    does: 'Under Recent chats on the left, press a chat to open it. The search box at the top of the list filters it by name.',
    notes: 'It shows the recent chats of the place you are in (Quick chat or this project). Older ones are in Chat History.' },
  { id: 'compose', label: 'Message box', group: 'This chat',
    does: 'Type in the message box at the bottom and press Enter (or the send arrow) to send. Shift+Enter starts a new line. A picture can be pasted straight into the box.',
    notes: 'If your workspace lets you choose models, Chat may suggest a better-suited model before sending; you can switch or carry on.' },
  { id: 'mic', label: 'Microphone', group: 'This chat',
    does: 'Press the microphone beside the message box and speak; the words are typed into the box. Press Stop when done, then send.',
    notes: 'It only shows when the browser (or this computer) offers speech to text.' },
  { id: 'mention', label: '@ in the message box', group: 'This chat',
    does: 'Type @ in the message box to pick a file to add, or to search the web, your Gmail or your calendar and attach what you pick to the message.',
    notes: 'Gmail and calendar only show when they are connected in Settings.' },
  { id: 'stop', label: 'Stop', group: 'This chat',
    does: 'While an answer is being written, the send button becomes a square Stop button. Press it to stop the answer where it is.',
    notes: 'What was written so far stays.' },
  { id: 'attach', label: 'Attach a file', group: 'This chat',
    does: 'Press Attach a file on the left, or the upload button under the message box, and choose a file. It is read by this chat.',
    notes: 'PDF, Word, text, code and pictures work. The "Files in context" bar above the conversation lists what the chat can see; the x on a file removes it from this chat.' },
  { id: 'link', label: 'Attach a web page', group: 'This chat',
    does: 'Press Attach a web page on the left, or the link button under the message box, paste the address and press Enter. The page is read before the chat answers.',
    notes: 'Only public pages can be read: pages behind a login cannot.' },
  { id: 'files', label: 'Workspace files', group: 'This chat',
    does: 'In a project chat, press Workspace files on the left (or Files at the top) to open the project\'s files beside the chat. Pin a file there so every chat in the project can read it.',
    notes: 'Only in a project chat; Quick chat has no workspace files.' },
  { id: 'settings', label: 'Chat settings', group: 'This chat',
    does: 'Press Chat settings on the left (or Settings at the top right) to open the settings for this chat: model, temperature, Web search, My notes, Reasoning, read-aloud voice and Export / Share.',
    notes: 'The running cost of the chat is shown at the top of the settings when there is one.' },
  { id: 'model', label: 'Model', group: 'This chat',
    does: 'In Chat settings, under Model, pick the model for this chat. The header turns red for the most expensive one.',
    notes: 'Only shown when your workspace lets members choose models (Settings, Feature Access, Model Selection). Which models are offered is set by the admin in Settings.' },
  { id: 'temperature', label: 'Temperature', group: 'This chat',
    does: 'In Chat settings, under Temperature, choose how adventurous the wording is: lower for exact, factual answers, higher for ideas and drafts.',
    notes: '' },
  { id: 'web-search', label: 'Web search', group: 'This chat',
    does: 'In Chat settings, press Web search to turn it on or off. When on, the chat can look things up on the web while it answers.',
    notes: 'It can make answers slower and cost a little more.' },
  { id: 'my-notes', label: 'My notes', group: 'This chat',
    does: 'In Chat settings, press My notes to let this chat read your notes that match what you write. It shows which notes it used.',
    notes: 'Off unless you switch it on, and remembered for this chat only.' },
  { id: 'writing-style', label: 'Essay / Decorative', group: 'This chat',
    does: 'In Chat settings, press Essay (or Decorative) to switch how replies are written. Essay: flowing paragraphs with few headings or bullet points. Decorative: headings, lists and bold.',
    notes: 'New chats start in Essay; the choice is remembered for this chat. Charts and figures appear in either style.' },
  { id: 'reasoning', label: 'Reasoning', group: 'This chat',
    does: 'In Chat settings, press Reasoning to let the larger models think a problem through before answering.',
    notes: 'Only shown for the larger models. Answers take longer and cost more.' },
  { id: 'voice', label: 'Read-aloud voice', group: 'This chat',
    does: 'In Chat settings, choose the voice used when a reply is read aloud.',
    notes: 'Only shown when the browser can read aloud.' },
  { id: 'export', label: 'Export / Share', group: 'This chat',
    does: 'At the bottom of Chat settings, Export / Share offers Export Chat PDF, Export Chat JSON, Export Project, Email Thread and Extract Tasks.',
    notes: 'It unlocks once the chat has its first message.' },
  { id: 'reply-actions', label: 'Reply buttons', group: 'This chat',
    does: 'Under each reply are buttons to read it aloud, save it to Notes, save it as Markdown, open it in the side panel, and branch it into a new chat. Your own messages can be branched from or deleted.',
    notes: '' },
  { id: 'selection', label: 'Select text in a reply', group: 'This chat',
    does: 'Select some text in a reply and press the button that appears to turn it into a task in Tasks.',
    notes: '' },
  { id: 'follow-ups', label: 'Follow-up questions', group: 'This chat',
    does: 'After some replies, suggested follow-up questions appear. Press one, then Ask here to ask it in this chat, or branch it into a new chat (in a project).',
    notes: '' },
  { id: 'rename', label: 'Rename', group: 'Keep and share',
    does: 'Press Rename on the left (or the chat\'s name at the top), type the new name and press Enter.',
    notes: 'Needs a chat with at least one message.' },
  { id: 'star', label: 'Star', group: 'Keep and share',
    does: 'Press Star on the left (or Star in the ... menu at the top right) to star the chat; press again to remove the star.',
    notes: 'Starred chats show a star in the chat lists and in Chat History.' },
  { id: 'summarize', label: 'Summarize', group: 'Keep and share',
    does: 'Press Summarize on the left (or in the ... menu at the top right). The AI then works from a summary of the chat instead of the whole thread. A bar says so, with View to read the summary and Revert to full thread.',
    notes: 'Needs at least four messages. It keeps long chats faster and cheaper; nothing is deleted.' },
  { id: 'save-notes', label: 'Save chat to Notes', group: 'Keep and share',
    does: 'Press Save chat to Notes on the left (or in the ... menu) to save the whole conversation as a new note.',
    notes: 'One reply can be saved on its own with the button under it.' },
  { id: 'download', label: 'Download', group: 'Keep and share',
    does: 'Press Download on the left (or in the ... menu) to download the conversation as a Markdown file.',
    notes: 'For a PDF or JSON copy use Export / Share in Chat settings.' },
  { id: 'delete', label: 'Delete chat', group: 'Keep and share',
    does: 'Press Delete chat on the left (or in the ... menu), then Delete in the bar that asks first.',
    notes: 'The chat goes to the recycle bin for 30 days and can be restored from Chat History.' },
];

const RULES = [
  'Start from the list on the left: New chat and Chat History find chats, This chat gives the chat things to read and sets how it answers, Keep and share names, saves and deletes the chat that is open.',
  'A Quick chat has no project files; a project chat reads the project\'s brief, pinned files and web pages. Memory and persona apply to both.',
  'Rename, Star, Summarize, Save chat to Notes, Download and Delete need a chat with at least one message.',
  'The model list in Chat settings only shows when the workspace lets members choose models.',
  'A deleted chat waits in the recycle bin for 30 days.',
  'The Open buttons in this chat only switch to a tool: they open the settings, the file or web page box, or the workspace files, or point at the item on the left. They never send, summarise, save or delete anything by themselves.',
];

const NOT_POSSIBLE = [
  'Seeing or searching your chats from this guide: it cannot see any chat, file or note. Use Chat History to search.',
  'Getting a deleted chat back after 30 days in the recycle bin.',
  'Reading web pages behind a login, or files from Google Drive or OneDrive directly: download the file and attach it.',
  'Sharing a live chat with another member; export it (PDF, JSON) or email the thread instead.',
  'Changing which models are offered: an admin does that in Settings.',
  'Undoing a summary partly: Revert to full thread puts the whole chat back, or the summary stays.',
];

const SYSTEM = `You are the guide to Chat in Vault for one person who is chatting with an AI assistant. They say, in everyday words, what they want to do. You point them to the right controls on the Chat page, in order, and explain how each works.

Rules:
- Use ONLY the tools and rules given below. Never invent a button or a feature, and never promise something the notes say Chat cannot do.
- You cannot see any chat, file, note or answer. Never state or guess what is in them, and never answer their actual question yourself in place of the chat: point at the control.
- Be plain and short, as to a friend who is not technical. Avoid jargon.
- Give steps in order. Each step names exactly one tool by its id and says in a sentence what to do there.
- If they want the chat to read something, say which way fits: Attach a file, Attach a web page, @ in the message box, or (in a project) Workspace files to pin it for every chat.
- If they worry about cost or speed, mention Summarize for long chats and the model choice in Chat settings when it is shown.
- If you need one more fact to answer, ask ONE short question and give no steps.
${VERDICT_HELP}

${REPLY_FORMAT}`;

const guide = createGuide({
  name: 'Chat guide', feature: 'chat_guide', catalog: CATALOG, rules: RULES, notPossible: NOT_POSSIBLE, system: SYSTEM,
  toolWord: 'tool', sectionTitle: 'CHAT CONTROLS',
  fallbackAnswer: 'Sorry, I could not work that out. Could you say again what you want to do in Chat, in a sentence?',
});

module.exports = {
  CATALOG, RULES, NOT_POSSIBLE, SYSTEM, VERDICTS: guide.VERDICTS,
  buildTutorPrompt: guide.buildPrompt, cleanMessages: guide.cleanMessages, normalizeTutorReply: guide.normalizeReply,
  askChatTutor: guide.ask,
};
