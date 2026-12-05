#!/usr/bin/env node
'use strict';

/**
 * Builds the Stone Visualiser prototype (vault/stone-visualiser/) into vault/dist/stone-visualiser/. Its modules are not in the base image
 * (accepted: a prototype), so it installs from its own lockfile with npm ci each deploy.
 *
 * TEMPORARY SEAM: called from scripts/buildCellarPlanner.js, because Vault's build chain lives in the root package.json, which must not be edited
 * for this prototype. Never throws and never exits: a failure logs a warning and Vault's build (and Cellar's) carries on. docs/stone-visualiser.md.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

module.exports = function buildStoneVisualiser() {
  const dir = path.join(__dirname, '..', 'stone-visualiser');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const run = (args, label) => {
    const r = spawnSync(npm, args, { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) throw new Error(`${label} failed (exit ${r.status})`);
  };
  try {
    if (!fs.existsSync(dir)) throw new Error('stone-visualiser/ folder not found');
    if (!fs.existsSync(path.join(dir, 'node_modules', 'vite'))) run(['ci', '--include=dev', '--no-audit', '--no-fund'], 'stone-visualiser npm ci');
    run(['run', 'build'], 'stone-visualiser build');
    console.log('[stone-visualiser] built into dist/stone-visualiser');
  } catch (e) {
    console.warn(`\n[stone-visualiser] WARNING: ${e.message}. Vault build continues without the Stone Visualiser.\n`);
  }
};

if (require.main === module) module.exports();
