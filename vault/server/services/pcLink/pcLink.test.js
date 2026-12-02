'use strict';
// node server/services/pcLink/pcLink.test.js — what Vault refuses to send to a PC, and that Vault and the PC program agree on the tools.
// Stubs ../../db so nothing touches a database.

const assert = require('assert');
const path = require('path');
require.cache[path.join(__dirname, '..', '..', 'db.js')] = { exports: { pool: {} } };
const pcLink = require('./index');
const { refusal, cleanTools, hashToken, TOOL_RX } = pcLink._test;

// refusals, in the order a person meets them
assert.strictEqual(refusal(null, 'skills.list').code, 'not_set_up');
assert.strictEqual(refusal({ tools: ['pc.ping'] }, 'skills.list').code, 'not_allowed');
assert.strictEqual(refusal({ tools: ['skills.list'] }, 'skills.list'), null);
assert.strictEqual(refusal({ tools: [] }, 'rm -rf').code, 'bad_tool');
assert.strictEqual(new pcLink.PcLinkError('offline', 'x').status, 409);
assert.strictEqual(new pcLink.PcLinkError('not_allowed', 'x').status, 400);

// the PC's tool list is cleaned before it is stored
assert.deepStrictEqual(cleanTools(['skills.list', 'bad name', 7, 'x.y', '../a.b']), ['skills.list', 'x.y']);
assert.deepStrictEqual(cleanTools('nope'), []);
assert.ok(TOOL_RX.test('pc.ping') && !TOOL_RX.test('pc.') && !TOOL_RX.test('PC.ping'));

// keys are stored hashed
assert.match(hashToken('a'.repeat(64)), /^[0-9a-f]{64}$/);
assert.notStrictEqual(hashToken('a'.repeat(64)), 'a'.repeat(64));

// Vault reads the program's version from the file it hands out, and every tool in that file is a name Vault accepts
assert.match(pcLink.latestAgentVersion(), /^\d+\.\d+\.\d+$/);
const agent = require('../../assets/pc-link/vault-pc-link');
assert.strictEqual(pcLink.latestAgentVersion(), agent.AGENT_VERSION);
for (const t of Object.keys(agent.TOOLS)) assert.ok(TOOL_RX.test(t), `${t} passes Vault's tool-name check`);

// the Skills route and the PC program use the same path rule
const { validPath } = require('../../routes/skills');
for (const p of ['skills/a/SKILL.md', 'plugins/cache/m/p/1/skills/x/SKILL.md', 'skills/../x/SKILL.md', 'skills/SKILL.md', 'plugins/marketplaces/a/b/SKILL.md', 'skills/a/b.md']) {
  assert.strictEqual(validPath(p), agent.validSkillPath(p), `Vault and the PC agree on ${p}`);
}

// events the PC sends by itself: refused unless the PC allows that group and something in Vault listens (no database touched)
(async () => {
  const dev = { userId: 1, tools: ['pc.ping', 'skills.list'] };
  assert.strictEqual((await pcLink.handleEvent(dev, 'notes.changed', {})).ok, false, 'group not allowed');
  assert.strictEqual((await pcLink.handleEvent(dev, 'bad name', {})).ok, false, 'bad name');
  assert.strictEqual((await pcLink.handleEvent(dev, 'skills.nobodyListens', {})).ok, false, 'no listener');
  assert.throws(() => pcLink.onEvent('Bad Name', () => {}), /Bad PC Link event name/);
  console.log('pcLink.test.js: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
