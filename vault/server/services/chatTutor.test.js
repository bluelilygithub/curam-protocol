'use strict';

// node server/services/chatTutor.test.js   (no npm script on purpose: it would change package.json). No model is called.

const { checkGuide } = require('./guideTestKit');
const service = require('./chatTutor');

checkGuide({
  name: 'chatTutor',
  service,
  askName: 'askChatTutor',
  feature: 'chat_guide',
  toolsFile: 'chat/chatTools.mjs',
  menuExport: 'CHAT_TOOLS',
  targetKey: 'tool',
  exampleToolId: 'settings',
  exampleStepId: 'attach',
  facts: [
    ['compose', 'does', /Enter.*Shift\+Enter starts a new line/s, 'Enter sends, Shift+Enter is a new line (what the box really does)'],
    ['delete', 'notes', /recycle bin for 30 days/, 'a deleted chat goes to the recycle bin'],
    ['summarize', 'notes', /four messages/, 'summarize needs four messages'],
    ['summarize', 'does', /Revert to full thread/, 'the revert button is named as on the page'],
    ['files', 'notes', /Only in a project chat/, 'workspace files are project-only'],
    ['model', 'notes', /Model Selection/, 'the model list depends on the workspace setting'],
    ['my-notes', 'notes', /Off unless you switch it on/, 'My notes is opt-in'],
    ['export', 'does', /Export Chat PDF.*Export Chat JSON.*Email Thread.*Extract Tasks/s, 'export choices named as on the page'],
  ],
  gaps: [/cannot see any chat/, /after 30 days/, /behind a login/],
  rules: [/Quick chat has no project files/, /never send, summarise, save or delete/],
  system: [/never answer their actual question yourself/],
}).then(async (tools) => {
  const assert = require('assert');
  // the page's Export menu really has the choices the guide names
  const fs = require('fs');
  const path = require('path');
  const exportMenu = fs.readFileSync(path.join(__dirname, '../../client/src/components/ExportMenu.jsx'), 'utf8');
  for (const label of ['Export Chat PDF', 'Export Chat JSON', 'Export Project', 'Email Thread', 'Extract Tasks']) {
    assert.ok(exportMenu.includes(`'${label}'`), `Export menu has "${label}"`);
  }
  assert.ok(tools.CHAT_TOOLS.length >= 10);
  console.log('chatTutor wording matches the page');
}).catch((e) => { console.error(e); process.exit(1); });
