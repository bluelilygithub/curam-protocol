'use strict';
// node server/routes/skills.test.js — only SKILL.md paths under skills/ or plugins/cache/ (relative to .claude) are accepted.
// Stubs ../db so requiring the route does not run the boot schema.
const assert = require('assert');
const path = require('path');
require.cache[path.join(__dirname, '..', 'db.js')] = { exports: { pool: {} } };
const { validPath } = require('./skills');

assert.ok(validPath('skills/foo/SKILL.md'));
assert.ok(validPath('skills/synced/abc/foo/skill.md'));
assert.ok(validPath('plugins/cache/m/p/1.0.0/skills/x/SKILL.md'));
assert.ok(validPath('skills/foo/other.md'), 'supporting .md files of a skill');
assert.ok(!validPath('skills/foo/run.py'));
assert.ok(!validPath('settings.json'));
assert.ok(!validPath('skills/SKILL.md'));
assert.ok(!validPath('plugins/marketplaces/m/skills/x/SKILL.md'));
assert.ok(!validPath('skills/../../evil/SKILL.md'));
assert.ok(!validPath('skills/./x/SKILL.md'));
assert.ok(!validPath('skills//x/SKILL.md'));
assert.ok(!validPath('skills/a\\..\\b/SKILL.md'));
assert.ok(!validPath('/skills/x/SKILL.md'));
assert.ok(!validPath(''));
assert.ok(!validPath(undefined));
console.log('skills.test.js: all passed');
