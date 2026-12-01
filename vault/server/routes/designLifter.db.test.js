'use strict';
// DATABASE_URL=... node server/routes/designLifter.db.test.js
// Real database and real attachment files (in a temp folder), fake browser. Proves:
//   - a site capture runs in the background: one capture row per page per width, screenshots saved as attachments, text samples kept
//     (each at most 160 characters), status polling, and a failed internal page does not fail the design (a failed homepage does);
//   - internal pages must be on the same site; private addresses and more than 4 pages are refused; one capture at a time server-wide;
//   - screenshots: only real PNG / JPEG / WebP pictures are stored, at most 10;
//   - one person cannot see, open, rename, delete or load the screenshots of another's design;
//   - delete goes to the recycle bin with the captures, restore brings them back, delete forever removes the files;
//   - M2 (fake model): a capture goes on to tokens, design.md and tokens.css with its cost recorded; screenshots get estimated tokens;
//     a failed description keeps the tokens; Re-analyse runs again; the two downloads are the owner's only;
//   - M3 (fake page builder): projects and the one-homepage rule, a build and a change in the background, version numbering, restore,
//     a failed change keeps the current version, owner checks, and the recycle bin for a page, a project and a design with a project.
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

const { finishTokens } = require('../services/designLifter/tokens');
const ANALYSIS = { summary: 'Calm.', feel: ['calm'], colourUse: 'Sparingly.', typography: 'Big headings.', layout: 'Roomy.', components: [{ name: 'button', spec: 'Filled.', states: '' }],
  imagery: 'Photos.', motion: 'Fades.', voice: { description: 'Plain.' }, dos: ['Space'], donts: ['Clutter'] };
const ESTIMATE = { colors: { background: '#ffffff', text: '#111111', primary: '#0055ff' }, shadow: {},
  typography: { headingFamily: 'Fraunces', headingKind: 'serif', bodyFamily: 'Inter', bodyKind: 'sans', scale: { h1: 48, h2: 36, h3: 28, h4: 22, body: 17, small: 14 }, lineHeight: { heading: 1.1, body: 1.6 }, weights: { heading: 600, body: 400 } },
  spacingBase: 8, radius: { sm: 4, md: 8, lg: 16 }, layout: { container: 1200, columns: 12 } };
const USAGE = { model: 'claude-sonnet-5-5', inputTokens: 9000, outputTokens: 1500, calls: 1 };
const model = { analyseCalls: [], failAnalysis: false };
const makeJobs = (capture) => createDesignJobs({
  pool, capturePage: capture, launchBrowser: async () => ({ fake: true, close: async () => {} }), log: () => {},
  checkSsrf: async (host) => { if (host === '10.0.0.1') throw new Error('private'); },
  swapFonts: async (tokens) => ({ tokens, swaps: [] }),
  estimateTokens: async () => ({ tokens: finishTokens(ESTIMATE), usage: USAGE }),
  analyse: async (input) => {
    model.analyseCalls.push(input);
    if (model.failAnalysis) throw Object.assign(new Error('The AI\'s description did not pass the checks twice.'), { status: 502, expose: true, usage: USAGE });
    return { analysis: ANALYSIS, usage: USAGE };
  },
});
const RUNNING = ['pending', 'capturing', 'measuring', 'analysing'];
const { createProjects } = require('../services/designLifter/projects');
const builder = { calls: [] };
const fakeProjects = createProjects({
  pool, log: () => {},
  runPage: async (input) => {
    builder.calls.push(input);
    if (input.request === 'fail please') throw Object.assign(new Error('The AI did not return a web page. Try again.'), { status: 502, expose: true });
    const n = builder.calls.length;
    return { html: `<!doctype html><html><body><h1>Version ${n}</h1></body></html>`, warnings: n === 1 ? [{ kind: 'copy', phrases: ['a b c d e f'], text: 'reuses wording' }] : [], usage: USAGE };
  },
});
async function waitPage(server, user, id) {
  for (let i = 0; i < 100; i += 1) {
    const r = await call(server, user, 'GET', `/pages/${id}/status`);
    if (r.body.status !== 'building') return r.body;
    await sleep(20);
  }
  throw new Error('page build did not finish');
}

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
    if (!RUNNING.includes(r.body.status)) return r.body;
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
    const s = await serve(createRouter({ jobs: makeJobs(cap.fn), projects: fakeProjects }));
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
      // M2: worked out after capture
      assert.equal(d.tokens.method, 'measured');
      assert.ok(d.designMd.startsWith('---\n') && d.designMd.includes('## Colour use'), 'design.md has front matter and the prose');
      assert.ok(d.tokensCss.includes('--color-background:'));
      assert.equal(d.analysisUsage.calls, 1);
      assert.ok(d.analysisUsage.costUsd > 0, 'the cost is recorded');
      assert.equal(model.analyseCalls[0].images.length, 3, 'home at both widths and one internal page go to the model');
      const md = await call(s, A, 'GET', `/designs/${designId}/design.md`);
      assert.equal(md.status, 200);
      assert.ok(Buffer.from(md.body).toString().startsWith('---'));
      assert.equal((await call(s, A, 'GET', `/designs/${designId}/tokens.css`)).status, 200);
      assert.equal((await call(s, B, 'GET', `/designs/${designId}/design.md`)).status, 404, 'B cannot download A\'s design.md');
      assert.equal((await call(s, B, 'POST', `/designs/${designId}/reanalyse`)).status, 404, 'B cannot re-analyse A\'s design');
      // a failed description keeps the tokens; Re-analyse runs again
      model.failAnalysis = true;
      assert.equal((await call(s, A, 'POST', `/designs/${designId}/reanalyse`)).status, 202);
      assert.equal((await call(s, A, 'POST', `/designs/${designId}/reanalyse`)).status, 409, 'not twice at once');
      const failedRun = await waitDone(s, A, designId);
      assert.equal(failedRun.status, 'failed');
      assert.match(failedRun.errorMessage, /The tokens are ready, but the description failed/);
      const kept = (await call(s, A, 'GET', `/designs/${designId}`)).body;
      assert.ok(kept.tokens && kept.tokensCss && kept.designMd && kept.analysis === null, 'tokens and a tokens-only design.md are kept');
      model.failAnalysis = false;
      assert.equal((await call(s, A, 'POST', `/designs/${designId}/reanalyse`)).status, 202);
      assert.equal((await waitDone(s, A, designId)).status, 'ready');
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
    assert.equal((await waitDone(s, A, shot.body.id)).status, 'ready');
    const sd = (await call(s, A, 'GET', `/designs/${shot.body.id}`)).body;
    assert.equal(sd.tokens.method, 'estimated', 'screenshot designs get estimated tokens');
    assert.ok(sd.designMd.includes('estimated'));
    assert.deepEqual(sd.captures.map((c) => [c.pageRole, c.width, c.height]), [['screenshot', 40, 30], ['screenshot', 40, 30]]);
    designId = designId || shot.body.id;

    // ── M3: projects and pages ──
    const shotId = shot.body.id;
    assert.equal((await call(s, B, 'POST', '/projects', { designId: shotId, name: 'Theirs' })).status, 404, 'B cannot start a project on A\'s design');
    const pr = await call(s, A, 'POST', '/projects', { designId: shotId, brief: { businessName: 'Bright Pipes', offer: 'Plumbing', extra: 'dropped' } });
    assert.equal(pr.status, 201, JSON.stringify(pr.body));
    const projectId = pr.body.id;
    let proj = (await call(s, A, 'GET', `/projects/${projectId}`)).body;
    assert.equal(proj.name, 'Bright Pipes', 'named after the business when no name is given');
    assert.equal(proj.brief.extra, undefined, 'only the brief fields are kept');
    assert.equal((await call(s, A, 'PATCH', `/projects/${projectId}`, { brief: { businessName: 'Bright Pipes', audience: 'Homeowners' } })).body.brief.audience, 'Homeowners');
    assert.equal((await call(s, A, 'POST', `/projects/${projectId}/pages`, { pageType: 'about' })).status, 400, 'only the homepage in M3');
    const pg = await call(s, A, 'POST', `/projects/${projectId}/pages`, { pageType: 'home', prompt: 'Big phone number' });
    assert.equal(pg.status, 202, JSON.stringify(pg.body));
    const pageId = pg.body.id;
    assert.equal((await waitPage(s, A, pageId)).status, 'ready');
    assert.equal(builder.calls[0].prompt, 'Big phone number');
    assert.equal(builder.calls[0].brief.audience, 'Homeowners');
    assert.ok(builder.calls[0].design.designMd, 'the build gets the design.md');
    assert.equal((await call(s, A, 'POST', `/projects/${projectId}/pages`, { pageType: 'home' })).status, 409, 'one homepage per project');
    let page = (await call(s, A, 'GET', `/pages/${pageId}`)).body;
    assert.match(page.html, /Version 1/);
    assert.equal(page.versions.length, 1);
    assert.equal(page.versions[0].warnings[0].kind, 'copy');
    assert.ok(page.versions[0].costUsd > 0);
    assert.ok(page.tokensCss.includes('--color-'), 'the preview gets tokens.css');
    // a change makes version 2; restore copies version 1 as version 3
    assert.equal((await call(s, A, 'POST', `/pages/${pageId}/change`, { request: '' })).status, 400);
    assert.equal((await call(s, A, 'POST', `/pages/${pageId}/change`, { request: 'Shorter hero' })).status, 202);
    assert.equal((await waitPage(s, A, pageId)).status, 'ready');
    assert.equal(builder.calls[1].currentHtml.includes('Version 1'), true, 'the change gets the current page');
    page = (await call(s, A, 'GET', `/pages/${pageId}`)).body;
    assert.deepEqual(page.versions.map((v) => [v.versionNo, v.reason]), [[2, 'change'], [1, 'build']]);
    const v1 = page.versions[1].id;
    assert.match((await call(s, A, 'GET', `/pages/${pageId}/versions/${v1}`)).body.html, /Version 1/);
    assert.equal((await call(s, A, 'POST', `/pages/${pageId}/restore/${v1}`)).status, 200);
    page = (await call(s, A, 'GET', `/pages/${pageId}`)).body;
    assert.deepEqual(page.versions.map((v) => v.versionNo), [3, 2, 1]);
    assert.equal(page.versions[0].reason, 'restore');
    assert.match(page.html, /Version 1/);
    // a failed change keeps the current version
    await call(s, A, 'POST', `/pages/${pageId}/change`, { request: 'fail please' });
    const failedChange = await waitPage(s, A, pageId);
    assert.equal(failedChange.status, 'failed');
    assert.match(failedChange.errorMessage, /did not return a web page/);
    page = (await call(s, A, 'GET', `/pages/${pageId}`)).body;
    assert.equal(page.versions.length, 3);
    assert.match(page.html, /Version 1/, 'still the restored version');
    // owner checks
    for (const [m, u] of [['GET', `/projects/${projectId}`], ['PATCH', `/projects/${projectId}`], ['DELETE', `/projects/${projectId}`], ['GET', `/pages/${pageId}`],
      ['GET', `/pages/${pageId}/status`], ['POST', `/pages/${pageId}/change`], ['POST', `/pages/${pageId}/restore/${v1}`], ['GET', `/pages/${pageId}/versions/${v1}`], ['DELETE', `/pages/${pageId}`]]) {
      assert.equal((await call(s, B, m, u, m === 'GET' ? undefined : { request: 'x', name: 'x' })).status, 404, `B: ${m} ${u}`);
    }
    assert.ok(!(await call(s, B, 'GET', '/projects')).body.projects.some((x) => x.id === projectId));
    assert.equal((await call(s, A, 'GET', `/projects?designId=${shotId}`)).body.projects[0].pageCount, 1);
    // recycle bin: a page, a project, a design with its project
    const delPage = await call(s, A, 'DELETE', `/pages/${pageId}`);
    assert.equal(delPage.status, 200);
    assert.equal((await call(s, A, 'GET', `/pages/${pageId}`)).status, 404);
    await bin.restoreItem(A, delPage.body.binId);
    page = (await call(s, A, 'GET', `/pages/${pageId}`)).body;
    assert.equal(page.versions.length, 3, 'versions come back');
    assert.match(page.html, /Version 1/, 'and the current version');
    const delProj = await call(s, A, 'DELETE', `/projects/${projectId}`);
    assert.equal((await call(s, A, 'GET', `/projects/${projectId}`)).status, 404);
    await bin.restoreItem(A, delProj.body.binId);
    assert.equal((await call(s, A, 'GET', `/projects/${projectId}`)).body.pages.length, 1);
    assert.equal((await call(s, A, 'GET', '/designs')).body.designs.find((x) => x.id === shotId).projectCount, 1);
    const delDesign = await call(s, A, 'DELETE', `/designs/${shotId}`);
    assert.equal(delDesign.status, 200);
    assert.equal((await call(s, A, 'GET', `/projects/${projectId}`)).status, 404, 'the project goes with its design');
    await bin.restoreItem(A, delDesign.body.binId);
    proj = (await call(s, A, 'GET', `/projects/${projectId}`)).body;
    assert.equal(proj.pages.length, 1, 'and comes back with it');
    assert.match((await call(s, A, 'GET', `/pages/${proj.pages[0].id}`)).body.html, /Version 1/);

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
