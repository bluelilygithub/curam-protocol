'use strict';

// Removes Plans drafts (Draft with AI) nobody touched for 30 days, with their files, the same period as the recycle bin. It sends nothing
// outside Vault and only deletes expired rows, so (like the recycle-bin purge) it runs on every server without a cron lock: two servers
// running it at once would delete the same rows, which is harmless.

const { pool } = require('../db');
const { purgeExpiredDrafts } = require('../services/planDraft');

const DAY_MS = 24 * 60 * 60 * 1000;
let timer = null;

async function run() {
  try {
    const n = await purgeExpiredDrafts(pool);
    if (n) console.log(`[plans] removed ${n} unused draft${n === 1 ? '' : 's'} older than 30 days`);
  } catch (err) {
    console.warn('[plans] draft purge failed:', err.message);
  }
}

function startPlanDraftsPurge() {
  setTimeout(run, 90 * 1000); // shortly after boot
  timer = setInterval(run, DAY_MS);
  timer.unref?.();
}

module.exports = { startPlanDraftsPurge, run };
