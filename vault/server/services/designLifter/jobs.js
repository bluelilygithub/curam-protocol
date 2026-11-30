'use strict';

// Design Lifter designs (docs/design-lifter.md). A design comes from either
//   - a public site: the homepage plus up to 4 internal pages on the same domain, each opened in headless Chromium at 1440 and 390 wide
//     (capture.js) as a background job on the Geo-check / PDF -> HTML pattern: start answers at once with the id, the page polls status;
//   - uploaded screenshots (a mood board, 1-10 pictures): stored straight away, nothing measured.
// Rules: one site capture at a time server-wide (each is a Chromium; memory on Railway is not measured yet); at most 10 captures an hour
// per person; pictures are attachments (entityType 'dl-capture') so they count toward the person's 500 MB; a restart marks a running
// capture as failed (server/db.js); delete goes to the recycle bin with the captures (adapter 'design-lifter-design').
// M1 stops after capture: tokens, analysis and design.md come in M2, so a captured design is 'ready' with tokens still empty.
// Injectable (pool, capturePage, launchBrowser, saveImage, checkSsrf) so tests need no browser. Logs never carry page text or addresses.

const { registrableDomain } = require('../dnsLookup/whoHosts');

const MAX_INTERNAL_PAGES = 4;
const MAX_SCREENSHOTS = 10;
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
const CAPTURES_PER_HOUR = 10;
const SCREENSHOT_FORMATS = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const err = (message, status) => Object.assign(new Error(message), { status });
const siteOf = (u) => registrableDomain(new URL(u).hostname.replace(/^www\./, '').toLowerCase());
const cleanName = (name, fallback) => String(name || '').trim().slice(0, 120) || fallback;

/** The homepage plus the internal pages (full addresses or paths), checked: same site, http(s), no repeats, at most 4. */
function resolvePages(homeUrl, pages) {
  const home = new URL(homeUrl);
  const list = Array.isArray(pages) ? pages.map((p) => String(p || '').trim()).filter(Boolean) : [];
  if (list.length > MAX_INTERNAL_PAGES) throw err(`Pick at most ${MAX_INTERNAL_PAGES} internal pages.`, 400);
  const seen = new Set([home.href.replace(/#.*$/, '')]);
  const out = [];
  for (const p of list) {
    let u;
    try { u = new URL(p, home); } catch { throw err(`Not a web address: ${p.slice(0, 80)}`, 400); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw err(`Not a web address: ${p.slice(0, 80)}`, 400);
    if (siteOf(u.href) !== siteOf(home.href)) throw err(`${u.hostname} is not on the same site as the homepage. Internal pages must be on ${siteOf(home.href)}.`, 400);
    u.hash = '';
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    out.push(u.href);
  }
  return out;
}

function createDesignJobs(deps = {}) {
  const d = {
    pool: deps.pool || (() => require('../../db').pool),
    capturePage: deps.capturePage || ((...a) => require('./capture').capturePage(...a)),
    launchBrowser: deps.launchBrowser || (() => require('../geoCheck/capture').launchBrowser()),
    checkSsrf: deps.checkSsrf || ((host) => require('../htmlFetch').checkSsrf(host)),
    imageMeta: deps.imageMeta || ((buffer) => require('sharp')(buffer).metadata()),
    saveImage: deps.saveImage || (({ userId, designId, captureId, buffer, mime, filename }) => require('../../utils/attachments').saveBufferAttachment({
      userId, entityType: 'dl-capture', entityId: captureId, folder: `design-lifter-${designId}`, buffer, mime, filename,
    })),
    log: deps.log || ((...a) => { try { require('../../lib/logger').getLogger().error(...a); } catch { console.error(...a); } }),
  };
  const db = () => (typeof d.pool === 'function' ? d.pool() : d.pool);
  const q = (sql, params) => db().query(sql, params);

  async function own(userId, id) {
    const { rows } = await q(`SELECT * FROM dl_designs WHERE id = $1 AND "userId" = $2`, [id, userId]);
    if (!rows[0]) throw err('That design is no longer here.', 404);
    return rows[0];
  }

  /** Start capturing a site. `url` is already normalised and checked with checkSsrf by the route. Returns the design id. */
  async function startFromUrl(userId, { url, pages, name }) {
    const internal = resolvePages(url, pages);
    for (const p of internal) {
      try { await d.checkSsrf(new URL(p).hostname); } catch { throw err('Enter public web addresses only.', 400); }
    }
    const { rows: busy } = await q(`SELECT "userId" FROM dl_designs WHERE "sourceKind" = 'url' AND status IN ('pending', 'capturing') LIMIT 1`);
    if (busy[0]) throw err(busy[0].userId === userId ? 'A capture is already running. Wait for it to finish.' : 'Someone else\'s capture is running. Try again in a few minutes.', 409);
    const { rows: [recent] } = await q(`SELECT COUNT(*) AS n FROM dl_designs WHERE "userId" = $1 AND "sourceKind" = 'url' AND "createdAt" > NOW() - INTERVAL '1 hour'`, [userId]);
    if (Number(recent.n) >= CAPTURES_PER_HOUR) throw err(`At most ${CAPTURES_PER_HOUR} captures an hour. Try again later.`, 429);
    const { rows: [design] } = await q(
      `INSERT INTO dl_designs ("userId", name, "sourceKind", "sourceUrl", status, stage, progress) VALUES ($1, $2, 'url', $3, 'pending', 'Starting', 1) RETURNING id`,
      [userId, cleanName(name, `Inspired by ${new URL(url).hostname.replace(/^www\./, '')}`), url],
    );
    const list = [{ url, role: 'home' }, ...internal.map((u) => ({ url: u, role: 'internal' }))];
    setImmediate(() => run(userId, design.id, list).catch((e) => d.log({ err: { message: e.message } }, '[designLifter] run crashed')));
    return design.id;
  }

  async function run(userId, id, list) {
    let browser = null;
    const failures = [];
    let order = 0;
    try {
      await q(`UPDATE dl_designs SET status = 'capturing', "updatedAt" = NOW() WHERE id = $1`, [id]);
      browser = await d.launchBrowser();
      for (const [i, pg] of list.entries()) {
        const path = new URL(pg.url).pathname;
        await q(`UPDATE dl_designs SET stage = $2, progress = $3 WHERE id = $1`, [id, `Reading page ${i + 1} of ${list.length} (${path})`.slice(0, 200), Math.max(1, Math.round((100 * i) / list.length))]);
        let out;
        try {
          out = await d.capturePage(pg.url, { browser });
        } catch (e) {
          const message = String(e && e.message);
          // Playwright's own messages repeat the address and call log: only plain words are kept
          const plain = /^(Connection dropped|The site answered|The page redirected)/.test(message) ? message
            : /Timeout/i.test(message) ? 'The page took too long to load.' : 'The page could not be loaded.';
          failures.push({ role: pg.role, message: plain });
          await q(`INSERT INTO dl_captures ("designId", "userId", "pageUrl", "pageRole", error, "sortOrder") VALUES ($1, $2, $3, $4, $5, $6)`,
            [id, userId, pg.url, pg.role, plain, order++]);
          if (pg.role === 'home') break; // the same site will not let the other pages in either
          continue;
        }
        for (const shot of out.shots) {
          const { rows: [cap] } = await q(
            `INSERT INTO dl_captures ("designId", "userId", "pageUrl", "pageRole", width, height, cut, computed, error, "sortOrder")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
            [id, userId, out.finalUrl || pg.url, pg.role, shot.width, shot.height, shot.cut, JSON.stringify(shot.computed),
              out.blocked ? 'The site showed a robot check or block page instead of the real page.' : null, order++],
          );
          const att = await d.saveImage({ userId, designId: id, captureId: cap.id, buffer: shot.image, mime: 'image/jpeg', filename: `${pg.role}-${shot.width}.jpg` });
          await q(`UPDATE dl_captures SET "attachmentId" = $2 WHERE id = $1`, [cap.id, att.id]);
        }
        if (pg.role === 'home') {
          const s = out.shots[0].computed.samples || {};
          const samples = Object.entries(s).filter(([, t]) => t).map(([kind, text]) => ({ kind, text: String(text).slice(0, 160) }));
          await q(`UPDATE dl_designs SET "textSamples" = $2 WHERE id = $1`, [id, JSON.stringify(samples)]);
        }
      }
      const homeFailed = failures.find((f) => f.role === 'home');
      if (homeFailed) {
        await q(`UPDATE dl_designs SET status = 'failed', stage = NULL, progress = 100, "errorMessage" = $2, "updatedAt" = NOW() WHERE id = $1`,
          [id, `The homepage could not be read: ${homeFailed.message}`]);
      } else {
        await q(`UPDATE dl_designs SET status = 'ready', stage = NULL, progress = 100, "errorMessage" = $2, "updatedAt" = NOW() WHERE id = $1`,
          [id, failures.length ? `${failures.length} internal page${failures.length === 1 ? '' : 's'} could not be read.` : null]);
      }
    } catch (e) {
      const full = e && e.statusCode === 413;
      if (!full) d.log({ err: { message: e && e.message } }, '[designLifter] capture failed');
      await q(`UPDATE dl_designs SET status = 'failed', stage = NULL, progress = 100, "errorMessage" = $2, "updatedAt" = NOW() WHERE id = $1`, [id,
        full ? 'Your file storage is full (the screenshots count toward your attachment space). Delete old designs or other attachments, then capture again.'
          : 'The capture could not run: the browser did not start on the server.']);
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
  }

  /** A design from uploaded screenshots: files [{ buffer, originalname }]. Stored only; nothing is measured. */
  async function createFromScreenshots(userId, { name, files }) {
    const list = Array.isArray(files) ? files : [];
    if (!list.length) throw err('Add at least one screenshot.', 400);
    if (list.length > MAX_SCREENSHOTS) throw err(`At most ${MAX_SCREENSHOTS} screenshots.`, 400);
    const metas = [];
    for (const f of list) {
      if (f.buffer.length > MAX_SCREENSHOT_BYTES) throw err(`${f.originalname} is larger than 10 MB.`, 400);
      const meta = await d.imageMeta(f.buffer).catch(() => null);
      if (!meta || !SCREENSHOT_FORMATS[meta.format]) throw err(`${f.originalname} is not a PNG, JPEG or WebP picture.`, 400);
      metas.push(meta);
    }
    const { rows: [design] } = await q(
      `INSERT INTO dl_designs ("userId", name, "sourceKind", status, progress) VALUES ($1, $2, 'screenshots', 'ready', 100) RETURNING id`,
      [userId, cleanName(name, `Screenshots, ${new Date().toISOString().slice(0, 10)}`)],
    );
    try {
      for (const [i, f] of list.entries()) {
        const { rows: [cap] } = await q(
          `INSERT INTO dl_captures ("designId", "userId", "pageRole", width, height, "sortOrder") VALUES ($1, $2, 'screenshot', $3, $4, $5) RETURNING id`,
          [design.id, userId, metas[i].width, metas[i].height, i],
        );
        const ext = metas[i].format === 'jpeg' ? 'jpg' : metas[i].format;
        const att = await d.saveImage({ userId, designId: design.id, captureId: cap.id, buffer: f.buffer, mime: SCREENSHOT_FORMATS[metas[i].format], filename: `screenshot-${i + 1}.${ext}` });
        await q(`UPDATE dl_captures SET "attachmentId" = $2 WHERE id = $1`, [cap.id, att.id]);
      }
    } catch (e) {
      await removeFiles(userId, design.id);
      await q(`DELETE FROM dl_designs WHERE id = $1`, [design.id]);
      if (e.statusCode === 413) throw err('Your file storage is full. Delete old designs or other attachments, then try again.', 413);
      throw e;
    }
    return design.id;
  }

  async function removeFiles(userId, designId) {
    const { rows } = await q(`DELETE FROM attachments a USING dl_captures c WHERE c."designId" = $1 AND c."userId" = $2 AND a.id = c."attachmentId" RETURNING a."storedPath"`, [designId, userId]);
    for (const a of rows) { try { require('fs').unlinkSync(a.storedPath); } catch { /* already gone */ } }
  }

  /** The person's designs, newest first; `search` matches the name or address. */
  async function list(userId, { search = '' } = {}) {
    const s = String(search || '').trim().slice(0, 100);
    const { rows } = await q(
      `SELECT d.id, d.name, d."sourceKind", d."sourceUrl", d.status, d.stage, d.progress, d."errorMessage", d."createdAt", d."updatedAt",
              (SELECT c.id FROM dl_captures c WHERE c."designId" = d.id AND c."attachmentId" IS NOT NULL ORDER BY c."sortOrder" LIMIT 1) AS "thumbCaptureId",
              (SELECT COUNT(*) FROM dl_captures c WHERE c."designId" = d.id) AS "captureCount"
         FROM dl_designs d
        WHERE d."userId" = $1 AND ($2 = '' OR d.name ILIKE '%' || $2 || '%' OR d."sourceUrl" ILIKE '%' || $2 || '%')
        ORDER BY d."updatedAt" DESC LIMIT 100`, [userId, s]);
    return rows.map((r) => ({ ...r, captureCount: Number(r.captureCount) }));
  }

  /** One design with its captures (without the raw collector output). */
  async function get(userId, id) {
    const design = await own(userId, id);
    const { rows: captures } = await q(
      `SELECT id, "pageUrl", "pageRole", width, height, cut, error, "sortOrder", ("attachmentId" IS NOT NULL) AS "hasImage",
              (SELECT jsonb_agg(jsonb_build_object('kind', x->>'kind', 'box', x->'box')) FROM jsonb_array_elements(computed->'components') x) AS components
         FROM dl_captures WHERE "designId" = $1 AND "userId" = $2 ORDER BY "sortOrder", id`, [id, userId]);
    return { ...design, captures };
  }

  async function status(userId, id) {
    const { status: s, stage, progress, errorMessage } = await own(userId, id);
    return { status: s, stage, progress, errorMessage };
  }

  async function rename(userId, id, name) {
    const clean = String(name || '').trim().slice(0, 120);
    if (!clean) throw err('Give the design a name.', 400);
    const { rowCount } = await q(`UPDATE dl_designs SET name = $3, "updatedAt" = NOW() WHERE id = $1 AND "userId" = $2`, [id, userId, clean]);
    if (!rowCount) throw err('That design is no longer here.', 404);
    return { id, name: clean };
  }

  /** The stored picture of one capture (owner-checked): { path, mime } or 404. */
  async function imageOf(userId, captureId) {
    const { rows } = await q(`SELECT a."storedPath", a."mimeType" FROM dl_captures c JOIN attachments a ON a.id = c."attachmentId"
                                WHERE c.id = $1 AND c."userId" = $2 AND a."userId" = $2`, [captureId, userId]);
    if (!rows[0]) throw err('Picture not found.', 404);
    return { path: rows[0].storedPath, mime: rows[0].mimeType };
  }

  /** Delete: to the recycle bin with its captures, in one transaction. The pictures stay until the bin lets it go. */
  async function remove(userId, id, { moveToBin }) {
    const client = await db().connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(`SELECT * FROM dl_designs WHERE id = $1 AND "userId" = $2 FOR UPDATE`, [id, userId]);
      const design = rows[0];
      if (!design) throw err('That design is no longer here.', 404);
      if (['pending', 'capturing', 'measuring', 'analysing'].includes(design.status)) throw err('Wait for the capture to finish before deleting it.', 409);
      const { rows: captures } = await client.query(`SELECT * FROM dl_captures WHERE "designId" = $1 AND "userId" = $2 ORDER BY id`, [id, userId]);
      const binId = await moveToBin(client, {
        userId, type: 'design-lifter-design', id, title: design.name,
        detail: design.sourceUrl ? `${design.sourceUrl}, ${captures.length} captures` : `${captures.length} screenshots`, payload: { design, captures },
      });
      await client.query(`DELETE FROM dl_designs WHERE id = $1 AND "userId" = $2`, [id, userId]);
      await client.query('COMMIT');
      return binId;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  return { startFromUrl, createFromScreenshots, list, get, status, rename, imageOf, remove };
}

module.exports = { createDesignJobs, resolvePages, MAX_INTERNAL_PAGES, MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES, CAPTURES_PER_HOUR };
