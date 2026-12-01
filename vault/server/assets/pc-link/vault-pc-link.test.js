'use strict';
// node server/assets/pc-link/vault-pc-link.test.js — the PC program's own locks: which paths a tool may touch, which tools may run,
// and that skills.write keeps a backup and never leaves .claude. Runs against a throwaway folder, never the real .claude.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pclink-'));
process.env.VAULT_PC_LINK_CLAUDE_DIR = path.join(tmp, '.claude');
process.env.VAULT_PC_LINK_DIR = path.join(tmp, '.vault-pc-link');
const agent = require('./vault-pc-link');
const { TOOLS, validSkillPath, skillFile, allowedTools, parseAllow } = agent;

(async () => {
  // paths
  assert.ok(validSkillPath('skills/a/SKILL.md'));
  assert.ok(validSkillPath('plugins/cache/m/p/1.0.0/skills/x/skill.md'));
  for (const bad of ['skills/SKILL.md', 'skills/a/notes.md', 'plugins/marketplaces/m/skills/x/SKILL.md', 'skills/../settings/SKILL.md',
    'skills/./a/SKILL.md', 'skills//a/SKILL.md', 'skills/a\\..\\b/SKILL.md', 'skills/C:/a/SKILL.md', '/skills/a/SKILL.md', '', null]) {
    assert.ok(!validSkillPath(bad), `refuses ${bad}`);
    assert.throws(() => skillFile(bad), /Refused/);
  }

  // allow-list: pc.ping always, the rest only by group
  assert.deepStrictEqual(allowedTools({ allow: [] }), ['pc.ping']);
  assert.deepStrictEqual(allowedTools({ allow: ['skills'] }).sort(), ['pc.ping', 'skills.list', 'skills.write']);
  assert.throws(() => parseAllow('skills,shell'), /Unknown tool group/);
  for (const [name, t] of Object.entries(TOOLS)) {
    assert.ok(/^[a-z][a-z0-9-]*\.[a-z][a-zA-Z0-9-]*$/.test(name), `${name} is a valid tool name`);
    assert.strictEqual(name.split('.')[0], t.group, `${name} is in its own group`);
    assert.ok(t.about && typeof t.run === 'function');
  }

  // the program contains no way to run a command for Vault: its only child processes start itself (wscript on Windows, node elsewhere)
  const src = fs.readFileSync(path.join(__dirname, 'vault-pc-link.js'), 'utf8');
  assert.ok(!/\b(exec|execSync|execFile|execFileSync|spawnSync|fork)\(/.test(src), 'no exec-style calls');
  assert.deepStrictEqual(src.match(/spawn\([^,]+/g), ["spawn('wscript.exe'", 'spawn(process.execPath'], 'spawn only starts PC Link itself');
  assert.ok(!/shell:\s*true/.test(src), 'never a shell');

  // skills.write: new file, overwrite with backup, unchanged, refusals
  const r1 = await TOOLS['skills.write'].run({ path: 'skills/demo/SKILL.md', content: 'one' });
  assert.strictEqual(r1.backedUp, false);
  const file = path.join(tmp, '.claude', 'skills', 'demo', 'SKILL.md');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'one');
  const r2 = await TOOLS['skills.write'].run({ path: 'skills/demo/SKILL.md', content: 'two' });
  assert.strictEqual(r2.backedUp, true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'two');
  const backups = fs.readdirSync(path.join(tmp, '.vault-pc-link', 'backups', 'skills', 'demo'));
  assert.strictEqual(backups.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(tmp, '.vault-pc-link', 'backups', 'skills', 'demo', backups[0]), 'utf8'), 'one');
  assert.ok((await TOOLS['skills.write'].run({ path: 'skills/demo/SKILL.md', content: 'two' })).unchanged);
  await assert.rejects(TOOLS['skills.write'].run({ path: 'skills/../../evil/SKILL.md', content: 'x' }), /Refused/);
  await assert.rejects(TOOLS['skills.write'].run({ path: 'skills/demo/SKILL.md' }), /Refused/);
  assert.ok(!fs.existsSync(path.join(tmp, 'evil')));

  // skills.list: finds SKILL.md in both roots, skips node_modules and marketplaces
  fs.mkdirSync(path.join(tmp, '.claude', 'plugins', 'cache', 'm', 'p', '1.0.0', 'skills', 'x'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.claude', 'plugins', 'cache', 'm', 'p', '1.0.0', 'skills', 'x', 'SKILL.md'), 'plugin');
  fs.mkdirSync(path.join(tmp, '.claude', 'skills', 'demo', 'node_modules', 'y'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.claude', 'skills', 'demo', 'node_modules', 'y', 'SKILL.md'), 'no');
  fs.mkdirSync(path.join(tmp, '.claude', 'plugins', 'marketplaces', 'm', 'z'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.claude', 'plugins', 'marketplaces', 'm', 'z', 'SKILL.md'), 'no');
  const { skills } = await TOOLS['skills.list'].run();
  assert.deepStrictEqual(skills.map((s) => s.path).sort(), ['plugins/cache/m/p/1.0.0/skills/x/SKILL.md', 'skills/demo/SKILL.md']);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('vault-pc-link.test.js: all passed');
})().catch((e) => { console.error(e); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(1); });
