'use strict';
// node server/config/skillSafety.test.js — which skills the Skills app marks safe, caution, locked or unused (docs/skills.md "Safe to edit").
const assert = require('assert');
const { classify, RULES, LABELS } = require('./skillSafety');

for (const r of RULES) assert.ok(r.match instanceof RegExp && LABELS[r.level] && r.reason.length > 40, `rule ${r.match} has a level and a reason`);
const L = (p) => classify(p).level;
assert.strictEqual(L('skills/genai-image-workflow/SKILL.md'), 'safe');
assert.strictEqual(L('skills/synced/abc_def/docx/SKILL.md'), 'locked');
assert.strictEqual(L('plugins/cache/understand-anything/understand-anything/2.9.8/skills/understand/SKILL.md'), 'locked');
assert.strictEqual(L('plugins/cache/ponytail/ponytail/5.3.3/skills/ponytail/SKILL.md'), 'locked');
assert.strictEqual(L('plugins/cache/ponytail/ponytail/5.3.3/.openclaw/skills/ponytail/SKILL.md'), 'unused');
assert.strictEqual(L('plugins/cache/agiprolabs-claude-trading-skills/trading-skills/1.0.0/skills/backtrader/SKILL.md'), 'caution');
assert.strictEqual(L('plugins/cache/some-new/plugin/1.0.0/skills/x/SKILL.md'), 'caution', 'an unknown plugin is caution, not safe');
assert.strictEqual(L('elsewhere/x/SKILL.md'), 'caution', 'an unknown place is caution');
assert.strictEqual(classify('skills/a/SKILL.md').label, 'Safe to edit');
console.log('skillSafety.test.js: all passed');
