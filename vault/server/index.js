require('dotenv').config();
// Sentry must init before anything else is required so it can instrument
// them (http, express, pg, etc) automatically. No-op until SENTRY_DSN is set.
const Sentry = require('./lib/sentry');
const express = require('express');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');
const { runtimeConfig } = require('./config/runtime');
const logger = require('./lib/logger');

// Security check — warn if gmail token encryption key is absent
try {
  const { getKey } = require('./utils/encryption');
  if (!getKey()) {
    console.warn('[security] ENCRYPTION_KEY is not set — gmail_tokens will be stored unencrypted. Generate a key with: openssl rand -hex 32');
  }
} catch (e) {
  console.error('[security] Encryption key error:', e.message);
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 3001;

// Trust Railway's proxy — required for rate-limiter to work correctly
app.set('trust proxy', 1);

// Request-id correlation + one-line-per-request logging. Mounted before
// everything else so even a request helmet/a limiter rejects still gets an
// id and shows up in the log.
const { requestContext, getLogger } = require('./middleware/requestContext');
const { httpLogger } = require('./middleware/httpLogger');
app.use(requestContext);
app.use(httpLogger);

// Cellar Planner LITE (public, static, embeddable in the business's own website): own headers, so it is mounted before helmet and requireAuth.
// Files only, no login, no API, no database. See server/routes/cellarLiteRouter.js and docs/cellar-planner.md.
{
  const { createCellarLiteRouter, cellarLiteAvailable } = require('./routes/cellarLiteRouter');
  const liteDir = path.join(__dirname, '../dist/cellar-lite');
  if (cellarLiteAvailable(liteDir)) app.use('/cellar-lite', createCellarLiteRouter({ dir: liteDir, frameAncestors: process.env.CELLAR_LITE_FRAME_ANCESTORS, log: (m) => console.warn(m) }));
}

// Stone Visualiser (Finestone prototype): public static bundle, own headers, mounted before helmet and requireAuth. See docs/stone-visualiser.md.
{
  const { createStoneVisRouter, stoneVisAvailable } = require('./routes/stoneVisRouter');
  const svDir = path.join(__dirname, '../dist/stone-visualiser');
  if (stoneVisAvailable(svDir)) app.use('/stone-visualiser', createStoneVisRouter({ dir: svDir, frameAncestors: process.env.STONE_VIS_FRAME_ANCESTORS, log: (m) => logger.warn(m) }));
}

// Cellar Planner LITE settings (price formula, rack unit sizes, starting rooms): the public tool reads them with no login, from the business's own
// website, so this route is mounted before requireAuth. Read-only; unpublished prices are never sent. The admin side is mounted further down.
const cellarLiteConfig = require('./routes/cellarLiteConfigRouter').createCellarLiteConfigRouters({ pool: require('./db').pool });
app.use('/api/cellar-lite/config', cellarLiteConfig.publicRouter);
// the website's contact page copies a planner enquiry into the CRM here: public, before requireAuth (it parses its own body). See server/routes/cellarLeadsRouter.js.
const cellarLeads = require('./routes/cellarLeadsRouter').createCellarLeadsRouters({ pool: require('./db').pool, capture: require('./services/SuggestionService').capture, sendEmail: require('./utils/sendEmail') });
app.use('/api/cellar-lite/enquiry', cellarLeads.publicRouter);
// the help chat on the public website planner: public, off until the owner ticks it, boxed in by limits. See server/routes/cellarLiteGuideRouter.js.
app.use('/api/cellar-lite/guide', require('./routes/cellarLiteGuideRouter').createCellarLiteGuideRouter({ pool: require('./db').pool, ask: require('./services/cellarLiteTutor').askLiteGuide, tutorEmail: require('./routes/tutorEmail'), capture: require('./services/SuggestionService').capture }));

app.use(helmet({
  contentSecurityPolicy: process.env.NODE_ENV === 'production' ? {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      // 'wasm-unsafe-eval' is required for @react-pdf/renderer which uses
      // WebAssembly (harfbuzz font subsetting). Without it the PDF download
      // throws: "WebAssembly.instantiate() violates CSP script-src 'self'".
      // 'blob:' on script-src allows the Web Worker that react-pdf spawns.
      'script-src': ["'self'", "'wasm-unsafe-eval'", 'blob:'],
      // Garden Planner plant photos (server/services/plantImages.js): iNaturalist, Wikimedia Commons (upload. and thumb. hosts) and the Atlas of Living Australia.
      'img-src':    ["'self'", 'data:', 'blob:', 'https://i.ytimg.com',
                     'https://inaturalist-open-data.s3.amazonaws.com', 'https://static.inaturalist.org',
                     'https://upload.wikimedia.org', 'https://thumb.wikimedia.org', 'https://images.ala.org.au',
                     'https://api.maptiler.com'],
      'media-src':  ["'self'", 'blob:', 'data:'],
      // 'data:' is required for pdfjs-dist (Translate agent's client-side PDF preflight),
      // which loads its WASM module via a data: URI fetch, not a blob: URL. Without it the
      // browser blocks the fetch and the PDF preflight silently fails (nothing gets uploaded).
      // Route Tracer (MapLibre) loads style JSON, vector/raster tiles, sprites and glyphs straight from MapTiler with a referrer-restricted browser key
      // Diagrams: Excalidraw's shape library (Browse libraries -> Add) is fetched from libraries.excalidraw.com or the excalidraw-libraries repo on raw.githubusercontent.com (the only two hosts Excalidraw accepts) when the person comes back
      'connect-src':["'self'", 'blob:', 'data:', 'https://api.maptiler.com', 'https://libraries.excalidraw.com', 'https://raw.githubusercontent.com'],
      // 'blob:' is required for Finance's receipt/invoice preview, which loads a downloaded
      // file into an <iframe src="blob:..."> (see FinancePage.jsx openViewReceipt) — without
      // it the browser blocks the frame with a CSP violation even though the blob was created
      // client-side from the app's own authenticated fetch response.
      'frame-src':  ["'self'", 'blob:', 'https://www.youtube-nocookie.com', 'https://www.youtube.com'],
      'child-src':  ["'self'", 'blob:', 'https://www.youtube-nocookie.com', 'https://www.youtube.com'],
      'worker-src': ["'self'", 'blob:'],
    },
  } : false,
}));

// Vault Shelf (the Windows clipboard app): it has no login, it proves itself with an ingest-only key (see routes/quickIngestRouter.js), so this is
// mounted before requireAuth. It is also before the 30 MB body parser below on purpose: the router checks the key first and then reads its own,
// much smaller, body (2 MB of JSON or one 10 MB picture).
app.use('/api/quick-ingest', require('./routes/quickIngest').ingestRouter);
// Ponytail report: the Ponytail plugin in Claude Code posts one task row per turn with its own key (routes/ponytail.js). Same reasons: before
// requireAuth, and before the body parser so the key is checked before its 16 KB body is read.
app.use('/api/ponytail/ingest', require('./routes/ponytailRoutes').ingestRouter);

app.use(require('./lib/memoryLog').largeRequestLogger()); // notes any request with a body of 5 MB or more (path only), so an upload can be matched to a memory spike
app.use(express.json({ limit: '30mb' }));
app.use(express.urlencoded({ extended: true, limit: '30mb' }));

const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, '../uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Require db early — triggers connection + schema creation automatically
const { pool } = require('./db');


async function seedInitialUser() {
  const { SEED_EMAIL, SEED_PASSWORD } = process.env;
  if (!SEED_EMAIL || !SEED_PASSWORD) return;
  const { rows } = await pool.query('SELECT id FROM users LIMIT 1');
  if (rows[0]) return;
  const bcrypt = require('bcryptjs');
  const hash = await bcrypt.hash(SEED_PASSWORD, 12);
  await pool.query(
    'INSERT INTO users (email, "passwordHash", "isAdmin") VALUES ($1, $2, TRUE)',
    [SEED_EMAIL.toLowerCase(), hash]
  );
  console.log('Initial user created:', SEED_EMAIL);
}

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/shared/restyle', require('./routes/restyleShared')); // public read-only preview of a shared CSS-tool page (own CSP, no scripts)
app.use('/api/shared', require('./routes/sharedTasks'));
app.use('/api/gmail', require('./routes/gmail'));
app.use('/api/gsc', require('./routes/gsc'));
app.use('/api/calendar', require('./routes/calendar'));
// The stop-these-emails link in Fitness reminders: public (the person's own token is the proof), so before requireAuth.
app.use('/api/fitness/unsubscribe', require('./routes/fitnessUnsubscribe'));

// The PC Health helper on the admin's own PC has no login: it proves itself with its own token (see routes/pcHealth.js), so before requireAuth.
app.use('/api/pc-helper', require('./routes/pcHealth').helperRouter);
// PC Link: the program on the owner's PC has no login; it proves itself with its own key (routes/pcLink.js, docs/pc-link.md), so before requireAuth.
app.use('/api/pc-link-agent', require('./routes/pcLink').agentRouter);

// Burner Mail: the mail provider (a Cloudflare Email Worker) posts each raw email here; it proves itself with INBOUND_MAIL_SECRET, so before requireAuth.
app.use('/api/inbound-mail', require('./routes/burnerMail').inboundRouter);

// Live TV player page: a frame cannot send the login header, and the page holds no data (it only plays a stream address the Live TV page
// passes it), so before requireAuth. It sets its own security rules; see server/routes/liveTvPlayer.js and docs/live-tv.md.
app.use('/api/live-tv-player', require('./routes/liveTvPlayer'));

// Stone Visualiser guide on the public page (no sign-in): same catalogue as the admin guide, IP rate-limited, logged under the first admin.
app.use('/api/stone-tutor-public', require('./routes/stoneTutorPublic'));

const { requireAuth, requireAdmin, requireFeature, requireAnyFeature } = require('./middleware/auth');
app.use('/api', requireAuth);

// Per-user cap on AI-cost endpoints — chat streams and generation calls hit
// paid Anthropic/Gemini/Replicate/FAL/Rainforest APIs directly.
const { aiLimiter, aiLimiterExcept } = require('./middleware/aiRateLimit');

app.use('/api/user', requireAuth, require('./routes/user'));
app.use('/api/health', require('./routes/health'));
app.use('/api/projects', require('./routes/projects'));
app.use('/api/chat', aiLimiter, require('./routes/chat'));
app.use('/api/files', require('./routes/files'));
// Cross-entity attachment download/delete (touchpoints + tasks) — auth is
// per-attachment via its owning entity's chain, not a feature flag, since
// it spans both the clients and tasks surfaces. See server/routes/attachments.js.
app.use('/api/attachments', require('./routes/attachments'));
app.use('/api/pdf', require('./routes/pdf'));
app.use('/api/pdf-tutor', aiLimiter, require('./routes/pdfTutor'));
app.use('/api/tutor-email', require('./routes/tutorEmail')); // email a guide conversation to the person and/or the admin (the person chooses)
app.use('/api/search', require('./routes/search'));
app.use('/api/attention', require('./routes/attention')); // the "needs attention" list on Home and the mobile dashboard
app.use('/api/app-visits', require('./routes/appVisits')); // one count per section opened, so the admin can see which tools get used
app.use('/api/email', require('./routes/email'));
app.use('/api/export', require('./routes/export'));
app.use('/api/study-decks', require('./routes/studyDecks'));
app.use('/api/student-quizzes', require('./routes/studentQuizzes'));
app.use('/api/fetch-url', require('./routes/fetchUrl'));
app.use('/api/web-search', require('./routes/webSearch'));
app.use('/api/suggestions', require('./routes/suggestions'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/folders', require('./routes/folders'));
app.use('/api/pinned-urls', require('./routes/pinnedUrls'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/admin/cellar-lite/config', requireAdmin, cellarLiteConfig.adminRouter);
app.use('/api/admin', requireAdmin, require('./routes/admin'));
app.use('/api/local-audio', require('./routes/localAudio'));
app.use('/api/tasks', require('./routes/tasks'));
app.use('/api/task-templates', require('./routes/taskTemplates'));
app.use('/api/goals', requireFeature('goals'), require('./routes/goals'));
app.use('/api/mission', requireFeature('goals'), require('./routes/mission'));
app.use('/api/notes', require('./routes/notes'));
app.use('/api/recycle-bin', require('./routes/recycleBin')); // the shared 30-day bin: any tool can use it, see docs/recycle-bin.md
app.use('/api/notes-tutor', aiLimiter, require('./routes/notesTutor')); // the Notes guide chat (reads no notes)
app.use('/api/chat-tutor', aiLimiter, require('./routes/chatTutor')); // the Chat guide chat (sees no chats, files or notes)
app.use('/api/chat-history-tutor', aiLimiter, require('./routes/chatHistoryTutor')); // the Chat History guide chat (sees no chats)
app.use('/api/session-files', require('./routes/sessionFiles'));
app.use('/api/bookmarks', require('./routes/bookmarks'));
app.use('/api/backup', require('./routes/backup'));
// Finance Compliance Advisory (docs/finance-compliance.md): admin-only, before /api/finance. aiLimiter is inside, on POST only.
app.use('/api/finance/compliance', requireFeature('finance'), requireAdmin, require('./routes/financeCompliance'));
app.use('/api/finance', requireFeature('finance'), require('./routes/finance'));
app.use('/api/finance-tutor', requireFeature('finance'), aiLimiter, require('./routes/financeTutor'));
app.use('/api/expense-review', requireFeature('gmailIntel'), require('./routes/expenseReview'));
// Vault Shelf, signed-in side: make/revoke the app's keys (Settings) and file what it sent to the CRM with no client chosen (CRM page). docs/vault-shelf.md
app.use('/api/shelf-tokens', requireFeature('shelf'), require('./routes/quickIngest').tokensRouter);
app.use('/api/shelf-inbox', requireFeature('clients'), require('./routes/quickIngest').inboxRouter);
app.use('/api/usage-tutor', requireFeature('usage'), aiLimiter, require('./routes/usageTutor')); // the Usage & Cost guide chat (sees no spending, calls or settings)
app.use('/api/page-speed-tutor', requireFeature('html'), aiLimiter, require('./routes/pageSpeedTutor')); // the Page speed guide chat (sees no address, score or report)
app.use('/api/usage', requireFeature('usage'), require('./routes/usage'));
app.use('/api/mood', requireFeature('mood'), require('./routes/mood'));
// aiLimiter applies to the whole router — clients.js now has an AI-cost
// route (POST /:id/summary); CRUD on the same router shares the budget,
// which is generous enough (30/min) not to affect normal use.
app.use('/api/clients', requireFeature('clients'), aiLimiter, require('./routes/clients'));
app.use('/api/deals', requireFeature('clients'), require('./routes/deals'));
app.use('/api/cases', requireFeature('clients'), require('./routes/cases'));
app.use('/api/client-projects', requireFeature('clients'), require('./routes/clientProjects'));
app.use('/api/news-digest', requireFeature('newsDigest'), require('./routes/newsDigest'));
// /api/shares/news and /api/shares/statements must be registered before
// /api/shares to prevent prefix match interception
app.use('/api/shares/news', requireFeature('shares'), require('./routes/sharesNews'));
// aiLimiter applied inside sharesStatements.js to the upload route only —
// GET (list/detail) and approve/reject/revert are not AI calls and must not
// share that budget (found via a real 429 that crashed the list view, since
// it starved plain page-loads whenever the AI budget was used up elsewhere).
app.use('/api/shares/statements', requireFeature('shares'), require('./routes/sharesStatements'));
app.use('/api/shares/documents', requireFeature('shares'), require('./routes/sharesDocuments'));
app.use('/api/shares/pack', requireFeature('shares'), require('./routes/sharesPack'));
app.use('/api/shares/thesis', requireFeature('shares'), require('./routes/sharesThesis')); // aiLimiter inside, on the check route only
app.use('/api/shares/watchlist', requireFeature('shares'), require('./routes/sharesWatchlist')); // aiLimiter inside, on the research route only
// Shares Compliance Advisory (docs/shares-compliance.md): admin-only, before /api/shares. aiLimiter is inside, on POST only.
app.use('/api/shares/compliance', requireFeature('shares'), requireAdmin, require('./routes/sharesCompliance'));
app.use('/api/shares', requireFeature('shares'), require('./routes/shares'));
app.use('/api/metals', requireFeature('shares'), require('./routes/metals'));
app.use('/api/youtube-tutor', requireFeature('youtube'), aiLimiter, require('./routes/youtubeTutor')); // the YouTube guide chat (sees no searches, videos or notes)
app.use('/api/youtube', requireFeature('youtube'), require('./routes/youtube'));
app.use('/api/graphics', requireFeature('graphics'), aiLimiter, require('./routes/graphics'));
app.use('/api/graphics-tutor', requireFeature('graphics'), aiLimiter, require('./routes/graphicsTutor'));
app.use('/api/fonts', requireFeature('fonts'), require('./routes/fonts'));
app.use('/api/fonts-tutor', requireFeature('fonts'), aiLimiter, require('./routes/fontsTutor')); // the Font Customizer guide chat (sees no fonts)
app.use('/api/restyle', requireFeature('restyle'), require('./routes/restyle'));
app.use('/api/geo-check', requireFeature('restyle'), requireFeature('geoCheck'), require('./routes/geoCheck')); // Geo-check (docs/geo-check.md): milestone 1 has only the admin try route
app.use('/api/device-preview-tutor', requireFeature('restyle'), aiLimiter, require('./routes/devicePreviewTutor')); // the Device preview guide chat (sees no addresses or pages); same switch as the Style editor
app.use('/api/restyle-tutor', requireFeature('restyle'), aiLimiter, require('./routes/restyleTutor')); // the CSS guide chat (sees no pages)
app.use('/api/room-projects', requireFeature('roomPlanner'), require('./routes/roomProjects'));
app.use('/api/garden-projects', requireFeature('gardenPlanner'), require('./routes/gardenProjects'));
app.use('/api/cellar-projects', requireFeature('cellarPlanner'), require('./routes/cellarProjects'));
app.use('/api/cellar-planner/catalogue', requireFeature('cellarPlanner'), cellarLiteConfig.staffRouter);
app.use('/api/cellar-planner/leads', requireFeature('cellarPlanner'), cellarLeads.staffRouter);
app.use('/api/cellar-tutor', requireFeature('cellarPlanner'), aiLimiter, require('./routes/cellarTutor')); // the staff planner's guide chat (the public website tool has its own, below the public routes)
app.use('/api/geocode', requireAnyFeature('gardenPlanner', 'routeTracer'), require('./routes/geocode'));
app.use('/api/route-tracks', requireFeature('routeTracer'), require('./routes/routeTracks'));
app.use('/api/route-tutor', requireFeature('routeTracer'), aiLimiter, require('./routes/routeTutor')); // the Route Tracer guide chat
app.use('/api/contract-review-tutor', requireFeature('contractReview'), aiLimiter, require('./routes/contractReviewTutor')); // the Contract Review guide chat (sees no contract or review)
app.use('/api/doc-compare-tutor', requireFeature('docCompare'), aiLimiter, require('./routes/docCompareTutor')); // the DocCompare guide chat (the app itself runs in the browser and calls no API)
app.use('/api/doc-compare/fetch', requireFeature('docCompare'), require('./routes/docCompareFetch')); // "Fetch a web page": returns one public page's HTML (SSRF-guarded); Vault's page calls it for the app, never with a file
app.use('/api/html-content-check-tutor', requireFeature('htmlContentCheck'), aiLimiter, require('./routes/htmlContentCheckTutor')); // the HTML Content Check guide chat (sees no job, page or result); before /api/html-content-check
app.use('/api/html-content-check', requireFeature('htmlContentCheck'), require('./routes/htmlContentCheck')); // was a change request made to a web page? (docs/html-content-check.md); aiLimiter sits on its one model route inside the file
const designLifterRead = (req) => req.method === 'GET';
app.use('/api/design-lifter', requireFeature('designLifter'), aiLimiterExcept(designLifterRead), require('./routes/designLifter')); // reads a site's design system and builds pages in that style (docs/design-lifter.md); M2: tokens, AI description, design.md
app.use('/api/map-tiles', requireFeature('gardenPlanner'), require('./routes/mapTiles'));
app.use('/api/plant-images', requireFeature('gardenPlanner'), require('./routes/plantImages'));
require('./services/fontGoogleCatalog').warmCatalog(); // background build — first real request shouldn't pay this cost
app.use('/api/videos', requireFeature('videos'), aiLimiter, require('./routes/videos'));
app.use('/api/presentations-tutor', requireFeature('presentations'), aiLimiter, require('./routes/presentationsTutor')); // guide chat: sees no decks or documents
app.use('/api/presentations', requireFeature('presentations'), aiLimiter, require('./routes/presentations')); // docs/presentations.md
app.use('/api/drawings-tutor', requireFeature('drawings'), aiLimiter, require('./routes/drawingsTutor')); // the Drawings guide chat (sees no drawings); before /api/drawings so the longer path is matched first
app.use('/api/drawings', requireFeature('drawings'), require('./routes/drawings')); // saved Excalidraw drawings (docs/drawings.md)
app.use('/api/sketchbook-tutor', requireFeature('sketchbook'), aiLimiter, require('./routes/sketchbookTutor')); // the Sketchbook guide chat (sees no sketches)
app.use('/api/sketchbook', requireFeature('sketchbook'), require('./routes/sketchbook')); // cartoon pictures drawn from a description (docs/sketchbook.md); paid: the Graphics image limits apply
app.use('/api/plans-tutor', requireFeature('plans'), aiLimiter, require('./routes/plansTutor')); // the Plans guide chat (sees no plans); before /api/plans
app.use('/api/plans', requireFeature('plans'), require('./routes/plans')); // plans with dated steps, dependencies and a Gantt (docs/plans.md)
app.use('/api/tickets-tutor', requireFeature('tickets'), aiLimiter, require('./routes/ticketsTutor')); // the Tickets guide chat (sees no tickets); before /api/tickets
app.use('/api/cards', requireFeature('chatVisualCards'), require('./routes/cards')); // visual cards from any tool: one action route (docs/cards.md)
app.use('/api/tickets', requireFeature('tickets'), require('./routes/tickets')); // internal tickets shared by everyone with the feature (docs/tickets.md); AI draft hits aiLimiter in the route file
// aiLimiter is applied inside music.js to POST /jobs only — the client polls GET /jobs/:id every 2s,
// which alone would exhaust the 30/min per-user limit.
app.use('/api/music', requireFeature('music'), require('./routes/music'));
app.use('/api/recipes', requireFeature('recipes'), require('./routes/recipes'));
app.use('/api/domains', requireFeature('domains'), require('./routes/domains'));
app.use('/api/product-scout', requireFeature('productScout'), aiLimiter, require('./routes/productScout'));
app.use('/api/property-scenario', requireFeature('propertyScenario'), aiLimiter, require('./routes/propertyScenario'));
app.use('/api/document-redaction', requireFeature('documentRedaction'), aiLimiter, require('./routes/documentRedaction'));
app.use('/api/contract-review', requireFeature('contractReview'), aiLimiter, require('./routes/contractReview'));
app.use('/api/google-ads', requireFeature('googleAds'), aiLimiter, require('./routes/seo'));
app.use('/api/seo', requireFeature('seo'), aiLimiter, require('./routes/seoAudit'));
app.use('/api/html', requireFeature('html'), require('./routes/htmlAudit'));
// AI Visibility (docs/ai-visibility.md). Only the run itself costs model/search money,
// so aiLimiter sits on the POST inside the route rather than on the whole router.
app.use('/api/ai-visibility-tutor', requireFeature('aiVisibility'), aiLimiter, require('./routes/aiVisibilityTutor')); // the AI Visibility guide chat (sees no address, score or report)
app.use('/api/ai-visibility', requireFeature('aiVisibility'), require('./routes/aiVisibility'));
app.use('/api/fitness', requireFeature('fitness'), require('./routes/fitness'));
app.use('/api/measurements-tutor', requireFeature('measurements'), aiLimiter, require('./routes/measurementsTutor')); // the Measurements guide chat (sees no values or documents)
app.use('/api/changelog', requireAdmin, aiLimiter, require('./routes/changelog')); // admin changelog: what each commit did; POST /ask calls the standard model
app.use('/api/ponytail', requireAdmin, require('./routes/ponytailRoutes').adminRouter); // Ponytail report: keys, tasks, summary, CSV backfill (no model calls, so no aiLimiter)
app.use('/api/code-map-tutor', requireAdmin, aiLimiter, require('./routes/codeMapTutor')); // the Code Map guide chat (sees no code, run or finding)
app.use('/api/stone/email-pdf', requireAdmin, require('./routes/stoneEmail')); // email a Stone Visualiser design PDF to yourself
app.use('/api/stone-tutor', requireAdmin, aiLimiter, require('./routes/stoneTutor')); // the Stone Visualiser guide chat (sees nothing on screen)
app.use('/api/skill-scan-tutor', requireAdmin, aiLimiter, require('./routes/skillScanTutor')); // the Skill Scanner guide chat (sees no link, zip or scan)
app.use('/api/skill-scan', requireAdmin, require('./routes/skillScan')); // Skill Scanner: NVIDIA SkillSpector scans of agent skills (docs/skill-scan.md); deep scans hit aiLimiter in the route file
app.use('/api/code-map', requireAdmin, require('./routes/codeMap')); // Code Map: analysis of Vault's own source (admin only; the analysis makes no model calls, so no aiLimiter on the mount; POST /findings/explain has it in the route file)
app.use('/api/skills', requireAdmin, require('./routes/skills')); // Skills: Claude Code SKILL.md files kept in Vault, read and saved on the PC through PC Link (docs/skills.md)
app.use('/api/pc-link', requireAdmin, require('./routes/pcLink')); // PC Link: the owner's page for the one connection between Vault and their PC (docs/pc-link.md)
app.use('/api/pc-health', requireAdmin, require('./routes/pcHealth')); // PC Health agent (admin only, read-only report on the admin's own PC)
app.use('/api/pc-health-tutor', requireAdmin, aiLimiter, require('./routes/pcHealthTutor')); // the PC Health guide chat (sees no scan data)
app.use('/api/burner-mail', requireFeature('burnerMail'), require('./routes/burnerMail'));
app.use('/api/burner-mail-tutor', requireFeature('burnerMail'), aiLimiter, require('./routes/burnerMailTutor')); // the Burner Mail guide chat (sees no addresses or emails)
app.use('/api/password-vault', requireFeature('passwordVault'), require('./routes/passwordVault')); // zero-knowledge password manager: stores ciphertext only
app.use('/api/password-vault-tutor', requireFeature('passwordVault'), aiLimiter, require('./routes/passwordVaultTutor')); // the Password Vault guide chat (sees no passwords or names)
app.use('/api/bip-tutor', requireFeature('bip'), aiLimiter, require('./routes/bipTutor')); // the Business Profiler guide chat (sees no domain, profile or result); before /api/bip
app.use('/api/bip', requireFeature('bip'), require('./routes/bip')); // saved public-source company profiles (docs/bip.md); heavy lookups run as background jobs
app.use('/api/dns-lookup', requireFeature('dnsLookup'), require('./routes/dnsLookup'));
app.use('/api/email-follow-up-tutor', requireFeature('emailFollowUp'), aiLimiter, require('./routes/emailFollowUpTutor')); // the Email Follow-Up guide chat (sees no cases, emails or drafts)
app.use('/api/email-follow-up', requireFeature('emailFollowUp'), require('./routes/emailFollowUp')); // commitments ledger over attached Gmail threads; read-only Gmail, nothing is sent
app.use('/api/crm-tutor', requireFeature('clients'), aiLimiter, require('./routes/crmTutor')); // the CRM guide chat (sees no clients, deals or notes)
app.use('/api/shares-tutor', requireFeature('shares'), aiLimiter, require('./routes/sharesTutor')); // the Shares guide chat (sees no holdings or figures)
app.use('/api/settings-tutor', aiLimiter, require('./routes/settingsTutor')); // the Settings and Admin guide chat (sees no settings, keys or users)
app.use('/api/domains-tutor', requireFeature('domains'), aiLimiter, require('./routes/domainsTutor')); // the Domain guide chat (sees no descriptions, names or results)
app.use('/api/dns-lookup-tutor',requireFeature('dnsLookup'), aiLimiter, require('./routes/dnsLookupTutor')); // the DNS Lookup guide chat (sees no names or answers)
app.use('/api/live-tv', requireFeature('liveTv'), require('./routes/liveTv')); // free channels listed by iptv-org; the browser plays them, Vault relays no video (docs/live-tv.md)
app.use('/api/live-tv-tutor', requireFeature('liveTv'), aiLimiter, require('./routes/liveTvTutor')); // the Live TV guide chat (sees no channels or history)
app.use('/api/topic-research-tutor', requireFeature('topicResearch'), aiLimiter, require('./routes/topicResearchTutor')); // the Topic Research guide chat (sees no topics or articles)
app.use('/api/topic-research', requireFeature('topicResearch'), require('./routes/topicResearch'));
app.use('/api/serp-tracker-tutor', requireFeature('serpTracker'), aiLimiter, require('./routes/serpTrackerTutor')); // the SERP Tracker guide chat (sees no site, searches, results or costs)
app.use('/api/serp-tracker', requireFeature('serpTracker'), require('./routes/serpTracker')); // daily Google rankings + Search Console history (docs/serp-tracker.md)
app.use('/api/web-extractor', requireFeature('webExtractor'), require('./routes/webExtractor'));
app.use('/api/web-extractor-tutor', requireFeature('webExtractor'), aiLimiter, require('./routes/webExtractorTutor')); // the Web Extractor guide chat (reads no pages)
app.use('/api/browser-agent', requireFeature('browserAgent'), require('./routes/browserAgent'));
app.use('/api/wellbeing', requireFeature('wellbeing'), require('./routes/wellbeing'));
app.use('/api/translate-tutor', requireFeature('translate'), aiLimiter, require('./routes/translateTutor')); // the Translate guide chat (sees no documents or translations)
// Reading in Translate (the lists, a job's status every 2 seconds while it runs, the downloads) only reads the caller's own rows
// and calls no paid service, so it does not count against the AI limit. Everything that is not a GET still does: starting a
// translation, the estimate, saving, deleting, emailing. A GET route added to routes/translate.js must stay free of AI calls.
const translateRead = (req) => req.method === 'GET';
app.use('/api/translate', requireFeature('translate'), aiLimiterExcept(translateRead), require('./routes/translate'));
app.use('/api/guitar-play', requireFeature('guitar'), require('./routes/guitarPlay')); // set lists for gig mode, ear training
app.use('/api/guitar-coach', requireFeature('guitar'), aiLimiter, require('./routes/guitarCoach')); // the Guitar coach: weekly review, session builder, explain a song
app.use('/api/guitar-tutor', requireFeature('guitar'), aiLimiter, require('./routes/guitarTutor')); // the Guitar guide chat (sees no songs, chords or scores)
app.use('/api/guitar',    requireFeature('guitar'),    require('./routes/guitar'));
app.use('/api/games-tutor', requireFeature('games'), aiLimiter, require('./routes/gamesTutor')); // the Games guide chat (sees no games or scores)
app.use('/api/games', requireFeature('games'), require('./routes/games')); // saved progress and stats for the puzzle games (docs/games.md)

if (process.env.NODE_ENV === 'production') {
  const distPath = path.join(__dirname, '../dist');
  // Hashed assets never change; index.html must always be re-fetched so a deploy is picked up.
  app.use(express.static(distPath, {
    setHeaders(res, file) {
      res.set('Cache-Control', path.basename(file) === 'index.html' ? 'no-cache' : 'public, max-age=31536000, immutable');
    },
  }));
  // A chunk from an older build is gone after a deploy: answer 404, not index.html served as text/html.
  app.use('/assets', (req, res) => res.status(404).end());
  app.get('*', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

// Sentry's own error handler must sit after all routes but before the
// final error-handling middleware below, per its Express integration
// contract. No-op until SENTRY_DSN is set.
Sentry.setupExpressErrorHandler(app);

app.use((err, req, res, next) => {
  getLogger().error({ err, requestId: req.requestId }, 'unhandled route error');
  Sentry.captureException(err, { requestId: req.requestId, userId: req.user?.id });
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
  });
});

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled rejection');
  Sentry.captureException(reason);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  Sentry.captureException(err);
  // Give the Sentry transport a moment to actually send before the process
  // dies — captureException only enqueues, it doesn't flush.
  Sentry.flush(2000).finally(() => process.exit(1));
});

// Start cron jobs
const { startNewsDigestCron } = require('./cron/newsDigestCron');
const { startSharesCron } = require('./cron/sharesCron');
const { startSharesComplianceCron } = require('./cron/sharesComplianceCron');
const { startFinanceComplianceCron } = require('./cron/financeComplianceCron');
const { startFinanceRemindersCron } = require('./cron/financeRemindersCron');
const { startRecurringCron }        = require('./cron/recurringCron');
const { startExpenseReviewCron }    = require('./cron/expenseReviewCron');
const { startWeeklyDigestCron }     = require('./cron/weeklyDigestCron');
const { startFitnessCron, startFitnessTasksSync } = require('./cron/fitnessCron');
const { startRecycleBinPurge } = require('./cron/recycleBinCron');
const { startPlanDraftsPurge } = require('./cron/planDraftsCron');
const { startStaleDealsCron } = require('./cron/staleDealsCron');
const { startClientEmailSyncCron } = require('./cron/clientEmailSyncCron');
const { startAttachmentExpiry } = require('./cron/attachmentExpiryCron');
const { startBurnerMailPurge } = require('./cron/burnerMailCron');
const { startYoutubeFollows } = require('./cron/youtubeFollowsCron');
const { startNoteRemindersCron } = require('./cron/noteRemindersCron');
const { startTopicResearchCron, startTopicResearchPurge } = require('./cron/topicResearchCron');
const { startSerpTrackerCron, startSerpTrackerPurge, startGscDailySync } = require('./cron/serpTrackerCron');

// Poll until schema is ready, then seed and start listening
async function start() {
  for (let i = 0; i < 10; i++) {
    try {
      await pool.query('SELECT 1 FROM users LIMIT 1');
      break;
    } catch (err) {
      if (i === 9) throw new Error('Schema not ready after 10 attempts: ' + err.message);
      await new Promise(r => setTimeout(r, 1000));
    }
  }

  await seedInitialUser().catch(err => console.error('Seed error:', err));
  const { ensureShoppingSearchModelInVault } = require('./services/modelResolver');
  await ensureShoppingSearchModelInVault().catch((err) => console.warn('[boot] shopping model backfill:', err.message));
  const { runStartupChecks } = require('./services/SuggestionService');
  runStartupChecks().catch(err => console.warn('[startup] suggestion checks:', err.message));
  require('./services/loginChallenge').checkAuthKeyAtBoot();

  startFitnessTasksSync(); // sends nothing, so it runs on staging too
  startRecycleBinPurge(); // removes bin items older than 30 days; sends nothing, so it runs everywhere
  startPlanDraftsPurge(); // removes Plans drafts unused for 30 days, with their files; sends nothing, so it runs everywhere
  startStaleDealsCron(); // daily: Suggestions card for each open deal quiet for 21+ days; sends nothing, so it runs everywhere
  startAttachmentExpiry(); // removes kept voice-note audio past its time; sends nothing, so it runs everywhere
  startYoutubeFollows(); // looks for new videos from followed YouTube channels/searches (cron-locked, quota-counted, sends no email)
  startBurnerMailPurge(); // removes burner addresses a day after they expire; sends nothing, so it runs everywhere
  require('./cron/authCleanupCron').startAuthCleanup(); // old sign-in challenges and expired remembered devices; sends nothing, so it runs everywhere
  startTopicResearchPurge(); // clears Topic Research page text kept over 30 days; sends nothing, so it runs everywhere
  startSerpTrackerPurge(); // empties SERP Tracker raw answers kept over 90 days; sends nothing, so it runs everywhere
  require('./cron/codeMapCron').startCodeMapCron(); // Code Map analysis Sunday 03:17 Brisbane as the first admin; reads Vault's own files only, so it runs everywhere
  require('./cron/liveTvGuideCron').startLiveTvGuideCron(); // Live TV guide every 6 hours from free public files; sends nothing, so it runs everywhere
  // Memory log: a line every 5 minutes and extra detail on any jump of 300 MB (container total, what Railway bills, plus the biggest processes). See server/lib/memoryLog.js.
  require('./lib/memoryLog').startMemoryLog({ extra: () => ({ ocr: require('./services/translateOcrPool').status() }) });

  if (runtimeConfig.disableExternalCron) {
    console.log('[runtime] External cron jobs disabled by DISABLE_EXTERNAL_CRON');
  } else {
    startNewsDigestCron();
    startSharesCron();
    startSharesComplianceCron(); // monthly ATO update note for admins; one report per admin, no email
    startFinanceComplianceCron(); // monthly ATO update note for Finance admins; separate history, no email
    startFinanceRemindersCron();
    startRecurringCron();
    startExpenseReviewCron();
    startWeeklyDigestCron();
    startFitnessCron();
    startNoteRemindersCron(); // emails note reminders that have fallen due
    require('./cron/ticketDigestCron').startTicketDigestCron().catch((err) => console.error('[tickets-digest] not scheduled:', err.message)); // 07:00 email of overdue, due today and newly assigned tickets
    startTopicResearchCron(); // searches watched Topic Research topics that are due (calls feeds and search services)
    startSerpTrackerCron(); // SERP Tracker daily run at 20:00 UTC (calls DataForSEO, a paid service)
    startClientEmailSyncCron(); // daily: logs email with each client into its Activity (reads Gmail, so it is off where external cron is off)
    startGscDailySync(); // SERP Tracker Keywords: Search Console history update at 21:00 UTC = 7:00 am Brisbane (free, reads Google only)
  }

  // API key presence checks — visible in Railway logs
  const apiKeyChecks = ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'FINNHUB_API_KEY', 'DOMSCAN_API_KEY', 'FAL_API_KEY', 'SERPER_SEARCH_API_KEY', 'SEARCH_API_KEY', 'PAGESPEED_API_KEY'];
  apiKeyChecks.forEach(k => {
    const v = process.env[k];
    console.log(`[env] ${k}: ${v ? `set (${v.slice(0,4)}…)` : 'NOT SET'}`);
  });

  // HTML Content Check's bundled page reader (scripts/buildHtmlContentCheckLib.js): a missing or broken bundle raises a Suggestions-inbox
  // alert for the admin instead of failing quietly the first time someone fetches a page.
  require('./services/htmlContentCheck/lib').bootCheck().catch((err) => console.error('[html-content-check] boot check:', err.message));

  // Contract Review enum sync — contracts.contractType / contract_parties.role's
  // CHECK constraint values (server/db.js) must exactly match
  // server/services/contractReview/playbooks.js's keys. Surfaced loudly on
  // drift (docs/contract-review-spec.md, Round 4 item 7) rather than let a
  // missing/renamed playbook key silently ship.
  {
    const { CONTRACT_TYPE_KEYS } = require('./db');
    const { getPlaybookKeys } = require('./services/contractReview/playbooks');
    const { contractTypes } = getPlaybookKeys();
    const missing = CONTRACT_TYPE_KEYS.filter((t) => !contractTypes.includes(t));
    const extra = contractTypes.filter((t) => !CONTRACT_TYPE_KEYS.includes(t));
    if (missing.length || extra.length) {
      const detail = [
        missing.length ? `DB has no playbook for: ${missing.join(', ')}` : '',
        extra.length ? `playbooks.js has unknown type(s): ${extra.join(', ')}` : '',
      ].filter(Boolean).join(' | ');
      console.error('[contract-review] contractType enum/playbook mismatch:', detail);
      // This used to process.exit(1) — a Contract-Review-only drift between
      // two JS-level lists (not a real DB/migration failure) taking down the
      // ENTIRE Vault app on every feature, not just this one. Scoped to a
      // Suggestions-inbox alert instead so it's visible to the admin without
      // an app-wide outage; the affected contract type(s) will just fail
      // risk scoring until fixed.
      const { capture, makeFingerprint, getPrimaryAdminUserId } = require('./services/SuggestionService');
      getPrimaryAdminUserId().then((adminId) => {
        if (!adminId) return;
        return capture({
          userId: adminId,
          source: 'contract-review-boot-check',
          category: 'alert',
          fingerprint: makeFingerprint('contract-review-boot-check', detail),
          title: 'Contract Review contractType enum drift',
          body: `contracts.contractType (server/db.js) and playbooks.js keys no longer match: ${detail}`,
          context: 'server boot / contract-review enum sync check',
        });
      }).catch((err) => console.warn('[contract-review] boot-check suggestion capture failed:', err.message));
    } else {
      console.log('[contract-review] contractType enum matches playbooks.js keys');
    }
  }

  const http = require('http');
  const server = http.createServer(app);
  const { attachBrowserAgentWs } = require('./services/browserAgent/browserAgentWs');
  attachBrowserAgentWs(server);

  server.listen(PORT, () => {
    console.log('Vault server running on port ' + PORT);
  });
}

start().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

module.exports = app;