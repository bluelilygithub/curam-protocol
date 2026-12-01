'use strict';

// node server/services/chatHistoryTutor.test.js   (no npm script on purpose: it would change package.json). No model is called.

const { checkGuide } = require('./guideTestKit');
const service = require('./chatHistoryTutor');

checkGuide({
  name: 'chatHistoryTutor',
  service,
  askName: 'askChatHistoryTutor',
  feature: 'chat_history_guide',
  toolsFile: 'chatHistory/historyTools.mjs',
  menuExport: 'HISTORY_TOOLS',
  targetKey: 'tool',
  exampleToolId: 'history',
  exampleStepId: 'restore',
  facts: [
    ['filter', 'notes', /only the name, the project and the last message/, 'the filter does not search every message'],
    ['restore', 'notes', /30 days/, 'the recycle bin keeps a chat for 30 days'],
    ['delete-for-good', 'notes', /cannot be undone/, 'delete for good is final'],
    ['move', 'notes', /Only Quick chats/, 'only quick chats have Move'],
    ['older-deleted', 'notes', /not removed after 30 days/, 'older deletions stay'],
    ['period', 'does', /Last 30 days.*Custom/s, 'the period buttons are named as on the page'],
  ],
  gaps: [/cannot see any chat/, /every message inside every chat/, /after 30 days/],
  rules: [/restored for 30 days/, /never open, move, restore or delete/],
  system: [/whether a chat exists/],
}).then(async () => {
  // the period buttons the guide names are the ones the page shows
  const assert = require('assert');
  const fs = require('fs');
  const path = require('path');
  const page = fs.readFileSync(path.join(__dirname, '../../client/src/pages/ChatHistoryPage.jsx'), 'utf8');
  const periods = service.CATALOG.find((t) => t.id === 'period').does;
  for (const m of page.matchAll(/\{ key: '[a-z0-9-]+', label: '([^']+)' \}/g)) assert.ok(periods.includes(m[1]), `the guide names the "${m[1]}" period`);
  console.log('chatHistoryTutor wording matches the page');
}).catch((e) => { console.error(e); process.exit(1); });
