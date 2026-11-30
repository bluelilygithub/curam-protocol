'use strict';
// node server/services/chatSearchNotice.test.js   (no database, no AI)
const assert = require('node:assert/strict');
const n = require('./chatSearchNotice');

assert.equal(n.pathHasSearch({}), true, 'Anthropic and Gemini paths have search');
assert.equal(n.pathHasSearch({ deepSeek: true }), false);
assert.equal(n.pathHasSearch({ ollama: true }), false);

const blocks = [{ type: 'text', text: 'Persona', cache_control: { type: 'ephemeral' } }, { type: 'text', text: `Today is Monday.\n\n${n.WEB_SEARCH_NOTICE}` }];
const out = n.withoutWebSearch(blocks);
assert.equal(out[0], blocks[0], 'other blocks are left as they are');
assert.ok(!out[1].text.includes('Web search enabled'), 'a model with no search tool is not told it can search');
assert.ok(out[1].text.includes('cannot search the web') && out[1].text.includes('Today is Monday.'));
assert.ok(blocks[1].text.includes('Web search enabled'), 'the original blocks are not changed');
assert.deepEqual(n.withoutWebSearch([{ type: 'text', text: 'No search here' }]), [{ type: 'text', text: 'No search here' }]);
// the visual-card tool guidance is removed for a model that is not given the tool
{
  const { SYSTEM_GUIDANCE } = { SYSTEM_GUIDANCE: 'Visual task cards are available. Call the `vault_task` tool ONLY when...' };
  const b = [{ type: 'text', text: `Today is Monday.

${SYSTEM_GUIDANCE}

User profile.` }];
  const out = n.withoutNotice(b, SYSTEM_GUIDANCE);
  assert.ok(!out[0].text.includes('vault_task'), 'a model with no card tool is not told about it');
  assert.equal(out[0].text, 'Today is Monday.\n\nUser profile.');
  assert.equal(n.withoutNotice(b, '')[0], b[0]);
}
console.log('chatSearchNotice: all passed');
