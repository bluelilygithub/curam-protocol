'use strict';

// How the recycle bin puts back deleted Design Lifter things (server/services/designLifter/jobs.js and projects.js):
//   design-lifter-design   a design with its captures, and its projects with their pages and versions (M3)
//   design-lifter-project  a project with its pages and versions
//   design-lifter-page     a page with its versions
// The screenshots are attachments that stay on disk while a design is in the bin, and go (files and rows) when the bin lets it go for good.
// Ids may change on restore, so links between the rows (project -> design, page -> project, version -> page, page -> current version)
// are mapped. See docs/recycle-bin.md and docs/design-lifter.md.

const fs = require('fs');
const { register } = require('../index');
const { insertRow } = require('../rowRestore');

const json = (v) => (v == null ? null : JSON.stringify(v));

/** Pages and their versions, under projects whose new ids are in `projectIds` (old id -> new id). */
async function restorePages(db, userId, pages, versions, projectIds) {
  const pageIds = new Map();
  for (const g of pages || []) {
    const projectId = projectIds.get(g.projectId) ?? g.projectId;
    pageIds.set(g.id, await insertRow(db, 'dl_pages', g, { userId, override: { projectId, currentVersionId: null, status: 'ready', stage: null } }));
  }
  const versionIds = new Map();
  for (const v of versions || []) {
    if (!pageIds.has(v.pageId)) continue;
    versionIds.set(v.id, await insertRow(db, 'dl_page_versions', v, { userId, override: { pageId: pageIds.get(v.pageId), warnings: json(v.warnings || []) } }));
  }
  for (const g of pages || []) {
    if (g.currentVersionId != null && versionIds.has(g.currentVersionId)) {
      await db.query(`UPDATE dl_pages SET "currentVersionId" = $1 WHERE id = $2 AND "userId" = $3`, [versionIds.get(g.currentVersionId), pageIds.get(g.id), userId]);
    }
  }
  return pageIds;
}

async function restoreProjects(db, userId, payload, designIds) {
  const projectIds = new Map();
  for (const p of payload.projects || []) {
    const designId = designIds.get(p.designId) ?? p.designId;
    projectIds.set(p.id, await insertRow(db, 'dl_projects', p, { userId, override: { designId, brief: json(p.brief || {}), imageMap: json(p.imageMap || {}) } }));
  }
  await restorePages(db, userId, payload.pages, payload.versions, projectIds);
  return projectIds;
}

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
        analysisUsage: json(design.analysisUsage),
      },
    });
    for (const c of payload.captures || []) {
      await insertRow(db, 'dl_captures', c, { userId, override: { designId, computed: json(c.computed) } });
    }
    await restoreProjects(db, userId, payload, new Map([[design.id, designId]]));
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

register('design-lifter-project', {
  label: 'Design Lifter project',
  async restore(db, userId, payload) {
    const project = payload && payload.project;
    if (!project || !project.name) throw new Error('This deleted project has nothing to restore.');
    const { rows } = await db.query(`SELECT 1 FROM dl_designs WHERE id = $1 AND "userId" = $2`, [project.designId, userId]);
    if (!rows.length) throw new Error('The design this project used has been deleted. Restore the design first.');
    const projectIds = await restoreProjects(db, userId, { projects: [project], pages: payload.pages, versions: payload.versions }, new Map());
    return { entityId: projectIds.get(project.id) };
  },
});

register('design-lifter-page', {
  label: 'Design Lifter page',
  async restore(db, userId, payload) {
    const page = payload && payload.page;
    if (!page || !page.title) throw new Error('This deleted page has nothing to restore.');
    const { rows } = await db.query(`SELECT 1 FROM dl_projects WHERE id = $1 AND "userId" = $2`, [page.projectId, userId]);
    if (!rows.length) throw new Error('The project this page belonged to has been deleted. Restore the project first.');
    const { rows: clash } = await db.query(`SELECT 1 FROM dl_pages WHERE "projectId" = $1 AND (slug = $2 OR ("pageType" = 'home' AND $3 = 'home'))`, [page.projectId, page.slug, page.pageType]);
    if (clash.length) throw new Error(page.pageType === 'home' ? 'This project has a homepage again. Delete it first to restore this one.' : 'A page with the same address exists. Delete or rename it first.');
    const pageIds = await restorePages(db, userId, [page], payload.versions, new Map());
    return { entityId: pageIds.get(page.id) };
  },
});
