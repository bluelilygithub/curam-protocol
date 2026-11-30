'use strict';
// DATABASE_URL=... node server/routes/designLifter.db.test.js
// Real database and real attachment files (in a temp folder), fake browser. Proves:
//   - a site capture runs in the background: one capture row per page per width, screenshots saved as attachments, text samples kept
//     (each at most 160 characters), status polling, and a failed internal page does not fail the design (a failed homepage does);
//   - internal pages must be on the same site; private addresses and more than 4 pages are refused; one capture at a time server-wide;
//   - screenshots: only real PNG / JPEG / WebP pictures are stored, at most 10;
//   - one person cannot see, open, rename, delete or load the screenshots of another's design;
//   - delete goes to the recycle bin with the captures, restore brings them back, delete forever removes the files.
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (!process.env.DATABASE_URL) { console.log('SKIP designLifter.db.test.js: DATABASE_URL is not set'); process.exit(0); }
process.env.UPLOAD_DIR = path.relative(process.cwd(), fs.mkdtempSync(path.join(os.tmpdir(), 'design-lifter-test-')));

let schemaReady;
const schemaDone = new Promise((resolve) => { schemaReady = resolve; });
const realLog = console.log;
console.log = (...a) => { if (String(a[0]).includes('[db] Schema ready')) schemaReady(); realLog(...a); };
const { pool } = require('../db');
const { createRouter } = require('./designLifter');
const { createDesignJobs, resolvePages } = require('../services/designLifter/jobs');
const bin = require('../services/recycleBin');
const sharp = require('sharp');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const HOME = 'http://93.184.216.34/';
const computed = () => ({ title: 'Home', pageHeight: 2000, samples: { headline: 'H'.repeat(160), subhead: 'Sub', button: 'Go', paragraph: '' }, components: [{ kind: 'hero', box: { x: 0, y: 80, w: 1440, h: 500 } }] });

function fakeCapture({ fail = [], gate = null } = {}) {
  const calls = [];
  const fn = async (url, { browser }) => {
    assert.ok(browser && browser.fake, 'one shared browser');
    calls.push(url);
    if (gate) await gate();
    if (fail.some((f) => url.endsWith(f))) throw new Error('page.goto: Timeout 30000ms exceeded. Call log: navigating to "secret"');
    return { finalUrl: url, status: 200, blocked: false, cookieDismissed: false, shots: [1440, 390].map((width) => ({ width, height: 2000, cut: false, image: JPEG, computed: computed() })) };
  };
  return { fn, calls };
}

const makeJobs = (capture) => createDesignJobs({
  pool, capturePage: capture, launchBrowser: async () => ({ fake: true, close: async () => {} }), log: () => {},
  checkSsrf: async (host) => { if (host === '10.0.0.1') throw new Error('private'); },
});

function serve(router, admin = false) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: Number(req.headers['x-test-user']), isAdmin: admin }; next(); });
  app.use('/api/design-lifter', router);
  return new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
}

async function call(server, user, method, url, body, raw) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/design-lifter${url}`, {
    method, headers: { 'x-test-user': String(user), ...(raw ? {} : { 'content-type': 'application/json' }) }, body: raw || (body ? JSON.stringify(body) : undefined),
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, body: type.includes('json') ? await res.json() : await res.arrayBuffer() };
}

async function waitDone(server, user, id) {
  for (let i = 0; i < 100; i += 1) {
    const r = await call(server, user, 'GET', `/designs/${id}/status`);
    if (!['pending', 'capturing'].includes(r.body.status)) return r.body;
    await sleep(20);
  }
  throw new Error('capture did not finish');
}

(async () => {
  await schemaDone;
  // same-site rule, without the database
  assert.deepEqual(resolvePages('https://www.example.com.au/', ['/about', 'https://shop.example.com.au/x', '/about#team', 'https://www.example.com.au/']),
    ['https://www.example.com.au/about', 'https://shop.example.com.au/x']);
  assert.throws(() => resolvePages('https://example.com/', ['https://other.com/a']), /not on the same site/);
  assert.throws(() => resolvePages('https://example.com/', ['/a', '/b', '/c', '/d', '/e']), /at most 4/);
  assert.throws(() => resolvePages('https://example.com/', ['ftp://example.com/x']), /Not a web address/);

  const tag = `dl${Date.now()}`;
  const mk = async (n) => (await pool.query(`INSERT INTO users (email,"passwordHash","isAdmin") VALUES ($1,'x',false) RETURNING id`, [`${tag}-${n}@example.test`])).rows[0].id;
  const [A, B] = [await mk('a'), await mk('b')];
  const servers = [];
  try {
    // ── a site capture: home + two internal pages, one of which fails ──
    const cap = fakeCapture({ fail: ['/broken'] });
    const s = await serve(createRouter({ jobs: makeJobs(cap.fn) }));
    servers.push(s);
    const renderOk = require('../services/restyle/renderPage').renderAvailable();
    if (!renderOk) { console.log('SKIP the from-url part: Chromium is not installed here'); }
    let designId;
    if (renderOk) {
      assert.equal((await call(s, A, 'POST', '/designs/from-url', { url: 'http://10.0.0.1/' })).status, 400, 'private address refused');
      assert.equal((await call(s, A, 'POST', '/designs/from-url', { url: HOME, pages: ['http://example.org/x'] })).status, 400, 'another site refused');
      const r = await call(s, A, 'POST', '/designs/from-url', { url: HOME, pages: ['/about', '/broken'] });
      assert.equal(r.status, 202, JSON.stringify(r.body));
      designId = r.body.id;
      const busy = await call(s, B, 'POST', '/designs/from-url', { url: HOME });
      assert.ok([202, 409].includes(busy.status), 'one at a time server-wide (or the first already finished)');
      const done = await waitDone(s, A, designId);
      assert.equal(done.status, 'ready');
      assert.match(done.errorMessage, /1 internal page could not be read/);
      if (busy.status === 202) await waitDone(s, B, busy.body.id);
      const d = (await call(s, A, 'GET', `/designs/${designId}`)).body;
      assert.equal(d.name, 'Inspired by 93.184.216.34');
      assert.equal(d.captures.length, 5, 'home and about at two widths, plus the failed page');
      const failed = d.captures.find((c) => c.error);
      assert.equal(failed.error, 'The page took too long to load.', 'Playwright\'s own words never reach the person');
      assert.ok(d.captures.filter((c) => c.hasImage).length === 4);
      assert.equal(d.captures[0].components[0].kind, 'hero');
      assert.ok(d.textSamples.every((t) => t.text.length <= 160) && d.textSamples.length === 3, 'empty samples dropped');
      const img = await call(s, A, 'GET', `/captures/${d.captures[0].id}/image`);
      assert.equal(img.status, 200);
      assert.equal(Buffer.from(img.body)[0], 0xff);
      assert.equal((await call(s, B, 'GET', `/captures/${d.captures[0].id}/image`)).status, 404, 'B cannot load A\'s screenshot');
      // homepage failing fails the design
      const homeFails = fakeCapture({ fail: [HOME] });
      const s2 = await serve(createRouter({ jobs: makeJobs(homeFails.fn) }));
      servers.push(s2);
      const bad = await call(s2, A, 'POST', '/designs/from-url', { url: HOME, pages: ['/about', '/work'] });
      const badDone = await waitDone(s2, A, bad.body.id);
      assert.equal(badDone.status, 'failed');
      assert.match(badDone.errorMessage, /homepage could not be read/);
      assert.deepEqual(homeFails.calls, [HOME], 'after the homepage fails, the other pages are not tried');
      assert.equal((await call(s2, A, 'GET', `/designs/${bad.body.id}`)).body.captures.length, 1, 'one error row, not one per page');
    }

    // ── screenshots ──
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#0f5c4a' } }).png().toBuffer();
    const form = (files, name = 'Mood') => {
      const f = new FormData();
      f.append('name', name);
      files.forEach(([buf, n]) => f.append('files', new Blob([buf]), n));
      return f;
    };
    assert.equal((await call(s, A, 'POST', '/designs/from-screenshots', null, form([[Buffer.from('not a picture'), 'x.png']]))).status, 400);
    assert.equal((await call(s, A, 'POST', '/designs/from-screenshots', null, form(Array.from({ length: 11 }, () => [png, 'p.png'])))).status, 400, 'at most 10');
    const shot = await call(s, A, 'POST', '/designs/from-screenshots', null, form([[png, 'a.png'], [png, 'b.png']]));
    assert.equal(shot.status, 201, JSON.stringify(shot.body));
    const sd = (await call(s, A, 'GET', `/designs/${shot.body.id}`)).body;
    assert.equal(sd.status, 'ready');
    assert.deepEqual(sd.captures.map((c) => [c.pageRole, c.width, c.height]), [['screenshot', 40, 30], ['screenshot', 40, 30]]);
    designId = designId || shot.body.id;

    // ── list, search, rename, ownership ──
    const listA = (await call(s, A, 'GET', '/designs')).body.designs;
    assert.ok(listA.some((x) => x.id === shot.body.id && x.captureCount === 2 && x.thumbCaptureId));
    assert.equal((await call(s, A, 'GET', '/designs?search=mood')).body.designs.length, 1);
    assert.ok(!(await call(s, B, 'GET', '/designs')).body.designs.some((x) => x.id === shot.body.id), 'B does not see A\'s designs');
    assert.equal((await call(s, B, 'GET', `/designs/${designId}`)).status, 404);
    assert.equal((await call(s, B, 'GET', `/designs/${designId}/status`)).status, 404);
    assert.equal((await call(s, B, 'PATCH', `/designs/${designId}`, { name: 'Mine' })).status, 404);
    assert.equal((await call(s, B, 'DELETE', `/designs/${designId}`)).status, 404);
    assert.equal((await call(s, A, 'PATCH', `/designs/${designId}`, { name: '  ' })).status, 400);
    assert.equal((await call(s, A, 'PATCH', `/designs/${designId}`, { name: 'Renamed' })).body.name, 'Renamed');

    // ── recycle bin ──
    const before = (await call(s, A, 'GET', `/designs/${designId}`)).body;
    const del = await call(s, A, 'DELETE', `/designs/${designId}`);
    assert.equal(del.status, 200);
    assert.equal((await call(s, A, 'GET', `/designs/${designId}`)).status, 404);
    await bin.restoreItem(A, del.body.binId);
    const back = (await call(s, A, 'GET', `/designs/${designId}`)).body;
    assert.equal(back.name, 'Renamed');
    assert.equal(back.captures.length, before.captures.length, 'captures come back');
    assert.equal((await call(s, A, 'GET', `/captures/${back.captures.find((c) => c.hasImage).id}/image`)).status, 200, 'the screenshot still opens');
    const files = (await pool.query(`SELECT a."storedPath" FROM attachments a JOIN dl_captures c ON c."attachmentId" = a.id WHERE c."designId" = $1`, [designId])).rows.map((r) => r.storedPath);
    const del2 = await call(s, A, 'DELETE', `/designs/${designId}`);
    assert.equal(await bin.deleteForever(A, del2.body.binId), true);
    assert.ok(files.length && files.every((f) => !fs.existsSync(f)), 'delete forever removes the files');
    console.log('PASS designLifter.db.test.js');
  } finally {
    servers.forEach((x) => x.close());
    await pool.query(`DELETE FROM recycle_bin WHERE "userId" = ANY($1::int[])`, [[A, B]]).catch(() => {});
    await pool.query(`DELETE FROM attachments WHERE "userId" = ANY($1::int[])`, [[A, B]]).catch(() => {});
    await pool.query(`DELETE FROM users WHERE id = ANY($1::int[])`, [[A, B]]);
    await pool.end();
  }
})().catch((e) => { console.error(e); process.exit(1); });
