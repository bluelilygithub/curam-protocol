'use strict';

// How the recycle bin puts back a deleted Design Lifter design with its captures (server/services/designLifter/jobs.js remove()). The
// screenshots are attachments that stay on disk while the design is in the bin, and go (files and rows) when the bin lets it go for good.
// See docs/recycle-bin.md and docs/design-lifter.md.

const fs = require('fs');
const { register } = require('../index');
const { insertRow } = require('../rowRestore');

const json = (v) => (v == null ? null : JSON.stringify(v));

register('design-lifter-design', {
  label: 'Design Lifter design',
  async restore(db, userId, payload) {
    const design = payload && payload.design;
    if (!design || !design.name) throw new Error('This deleted design has nothing to restore.');
    // JSONB values go in as text: the driver would turn an object into a Postgres array-style value otherwise
    const designId = await insertRow(db, 'dl_designs', design, {
      userId,
      override: {
        tokens: json(design.tokens), analysis: json(design.analysis), fontSwaps: json(design.fontSwaps || []), textSamples: json(design.textSamples || []),
      },
    });
    for (const c of payload.captures || []) {
      await insertRow(db, 'dl_captures', c, { userId, override: { designId, computed: json(c.computed) } });
    }
    return { entityId: designId };
  },
  // by attachment id: a restored capture may have a new id
  async discard(db, userId, payload) {
    const ids = ((payload && payload.captures) || []).map((c) => c.attachmentId).filter(Number.isInteger);
    if (!ids.length) return;
    const { rows } = await db.query(`DELETE FROM attachments WHERE id = ANY($1::int[]) AND "userId" = $2 AND "entityType" = 'dl-capture' RETURNING "storedPath"`, [ids, userId]);
    for (const a of rows) {
      try { fs.unlinkSync(a.storedPath); } catch { /* already gone */ }
    }
  },
});
