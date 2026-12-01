'use strict';
// node server/routes/skills.test.js — only SKILL.md files under ~/.claude/skills or ~/.claude/plugins/cache may be opened or saved.
const assert = require('assert');
const path = require('path');
const os = require('os');
const { resolveSkill } = require('./skills');

const home = path.join(os.homedir(), '.claude');
assert.strictEqual(resolveSkill('skills/foo/SKILL.md'), path.join(home, 'skills', 'foo', 'SKILL.md'));
assert.ok(resolveSkill('plugins/cache/m/p/1.0.0/skills/x/skill.md'));
assert.strictEqual(resolveSkill('skills/foo/other.md'), null);
assert.strictEqual(resolveSkill('settings.json'), null);
assert.strictEqual(resolveSkill('SKILL.md'), null);
assert.strictEqual(resolveSkill('plugins/marketplaces/m/skills/x/SKILL.md'), null);
assert.strictEqual(resolveSkill('skills/../../evil/SKILL.md'), null);
assert.strictEqual(resolveSkill(path.join(os.tmpdir(), 'SKILL.md')), null);
assert.strictEqual(resolveSkill(''), null);
assert.strictEqual(resolveSkill(undefined), null);
console.log('skills.test.js: all passed');
