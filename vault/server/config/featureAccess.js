'use strict';

const FEATURE_ACCESS_DEFAULTS = {
  clients: true,
  goals: true,
  habitsSidebar: true,
  memberModelSelection: false,
  finance: true,
  usage: true,
  mood: true,
  newsDigest: true,
  student: true,
  shares: true,
  youtube: true,
  graphics: true,
  videos: true,
  // Brief/document → editable slide decks (docs/presentations.md): off until the model and export pipeline have been run on Railway.
  presentations: false,
  drawings: false, // new and not yet run on Railway: off until an admin switches it on (admins can always open it)
  sketchbook: false, // new and not yet tried with the live image service: off until an admin switches it on (admins can always open it)
  plans: false, // new (docs/plans.md): off until an admin switches it on (admins can always open it)
  music: true,
  recipes: true,
  pdf: true,
  wellbeing: true,
  gmailIntel: true,
  domains: true,
  productScout: true,
  propertyScenario: true,
  documentRedaction: true,
  contractReview: true,
  googleAds: true,
  seo: true,
  html: true,
  // AI Visibility (docs/ai-visibility.md): new, costs search + model calls per run. Off
  // until an admin switches it on (admins can always open it).
  aiVisibility: false,
  searchConsole: true,
  // Translate and Guitar routes are not gated by requireFeature; the key lets the admin switch the menu entry off (client list parity)
  translate: true,
  guitar: true,
  games: true, // puzzle games (docs/games.md): no paid calls except the guide chat
  webExtractor: true,
  fonts: true,
  restyle: true,
  // Geo-check: Device preview's Countries view through a paid residential proxy (docs/geo-check.md), built milestone by milestone: off until an admin switches it on
  geoCheck: false,
  browserAgent: true,
  roomPlanner: true,
  gardenPlanner: true,
  routeTracer: true,
  // compares an original document with an AI-edited version, entirely in the browser (docs/doc-compare.md)
  docCompare: true,
  // checks a requested set of edits was made to a web page (docs/html-content-check.md); built milestone by milestone: off until an admin switches it on
  htmlContentCheck: false,
  // reads the design system of a site the owner likes and builds pages in that style (docs/design-lifter.md); built milestone by milestone: off until an admin switches it on
  designLifter: false,
  // a work in progress with unverified values: off until an admin switches it on (Settings -> Feature Access)
  cellarPlanner: false,
  // being built milestone by milestone (docs/topic-research.md): off until an admin switches it on
  topicResearch: false,
  // daily Google rankings tracker, built stage by stage (docs/serp-tracker.md): off until an admin switches it on
  serpTracker: false,
  // holds logins: off until an admin switches it on (Settings -> Feature Access)
  passwordVault: false,
  measurements: true,
  fitness: true,
  burnerMail: true,
  dnsLookup: true,
  // Business Profiler: public-source company profiles. Preview — new, not yet run against every live source (docs/bip.md).
  bip: false,
  // free TV channels listed by iptv-org, played by the browser (docs/live-tv.md): off until an admin switches it on (admins can always open it)
  liveTv: false,
  // reads attached Gmail threads into a commitments ledger and prepares cited follow-up text to copy (docs/email-follow-up.md): off until an admin switches it on
  emailFollowUp: false,
  // the Vault Shelf Windows app pushes clipboard items into Notes, Invoice Review, the CRM inbox and a redaction check: off until an admin switches it on
  shelf: false,
  // internal tickets (docs/tickets.md): new, off for members until an admin switches it on (admins can always open it)
  tickets: false,
  // optional structured visual cards in chat, rendered by Vault's own trusted React components
  chatVisualCards: false,
  // figures the chat model draws in its reply (docs/chat-figures.md): off for members until an admin switches it on
  chatFigures: false,
};

const FEATURE_ACCESS_KEYS = Object.keys(FEATURE_ACCESS_DEFAULTS);

// How finished each surface is, so "is this safe to rely on?" has one answer (docs/hardening.md):
//   ga      finished and in everyday use
//   preview built but not proven (unverified data, never run against the real service, or still being built milestone by milestone)
//   parked  kept, not being developed
// A flag missing from this list counts as ga. The Feature Access panel shows the status; it changes no behaviour.
const LIFECYCLE_VALUES = ['ga', 'preview', 'parked'];
const FEATURE_LIFECYCLE = {
  bip: 'preview',             // new: source coverage depends on optional API keys; ASIC is a manual-check stub
  cellarPlanner: 'preview',   // real-job validation and the rod fabricator's rack values are pending
  serpTracker: 'preview',     // built stage by stage; stage 1 only checks the DataForSEO balance, no rankings collected yet
  topicResearch: 'preview',   // built milestone by milestone; drafts, source check and suggestions not yet run against a real model
  aiVisibility: 'preview',    // new: search + model answers per run, not yet run on Railway
  emailFollowUp: 'preview',   // not run against a real model or mailbox
  tickets: 'preview',         // new: internal tickets; not yet used on Railway
  shelf: 'preview',           // Windows app: installer unsigned, no guide chat yet
  passwordVault: 'preview',   // new, holds logins: off until an admin switches it on
  drawings: 'preview',        // new: the Excalidraw editor in Vault; not yet run on Railway (fonts, memory, the font-subsetting helper blocked by the CSP)
  games: 'preview',           // new: seven puzzle games with saves in the account; not yet run on Railway
  sketchbook: 'preview',      // new: cartoon pictures from a description; paid image calls, not yet tried with the live image service
  plans: 'preview',           // new: plans with dates, dependencies and a Gantt; not yet used on Railway
  liveTv: 'preview',          // new: streams come and go, and most will not play in a browser; not yet run on Railway
  docCompare: 'preview',      // new: tested on generated documents only; not yet run on Railway or on real AI edits
  htmlContentCheck: 'preview', // built milestone by milestone (docs/html-content-check-brief.md); milestone 1 has jobs and request lines, no fetching yet
  presentations: 'preview',   // new: model generation + PPTX/PDF/PNG export not yet run on Railway
  geoCheck: 'preview',        // built milestone by milestone; not yet run against a real proxy
  designLifter: 'preview',    // built milestone by milestone; M1-M3: capture, tokens, AI description, design.md, homepage builder; no internal pages yet
  chatVisualCards: 'preview', // slice 1: task card + button only; no model-composed multi-step layouts
  chatFigures: 'preview',     // new: model-drawn SVG figures in chat replies; quality not yet judged across models
};
const lifecycleOf = (key) => FEATURE_LIFECYCLE[key] || 'ga';

function parseFlagValue(raw) {
  const v = String(raw || '').trim().toLowerCase();
  return v !== 'false' && v !== '0' && v !== 'off';
}

/** Merge workspace_settings rows. Until googleAds is saved, inherit the old seo flag. */
function flagsFromSettingRows(rows) {
  const flags = { ...FEATURE_ACCESS_DEFAULTS };
  const seen = new Set();
  for (const r of rows || []) {
    const featureKey = String(r.key || '').replace(/^feature_/, '');
    if (!FEATURE_ACCESS_KEYS.includes(featureKey)) continue;
    seen.add(featureKey);
    flags[featureKey] = parseFlagValue(r.value);
  }
  if (!seen.has('googleAds') && seen.has('seo')) {
    flags.googleAds = flags.seo;
  }
  return flags;
}

/**
 * Apply a per-user narrowing on top of workspace flags. An override can only turn a
 * feature OFF for that user — it can never grant one the workspace has disabled.
 */
function applyUserOverrides(workspaceFlags, overrides) {
  const flags = { ...workspaceFlags };
  if (!overrides || typeof overrides !== 'object') return flags;
  for (const key of FEATURE_ACCESS_KEYS) {
    if (overrides[key] === false) flags[key] = false;
  }
  return flags;
}

/**
 * Flags for an accountant login. An accountant is the owner's read-only reader, not a workspace member, so the workspace's
 * member switches do not apply: Finance is always on, Shares is on only when the owner ticked it for that accountant
 * (featureOverrides.shares === true), and everything else is off. (Before this, switching Finance off for members also
 * emptied the accountant's Finance.)
 */
function accountantFlags(overrides) {
  const flags = {};
  for (const key of FEATURE_ACCESS_KEYS) flags[key] = false;
  flags.finance = true;
  flags.shares = !!overrides && typeof overrides === 'object' && overrides.shares === true;
  return flags;
}

module.exports = {
  accountantFlags,
  FEATURE_ACCESS_DEFAULTS,
  FEATURE_ACCESS_KEYS,
  FEATURE_LIFECYCLE,
  LIFECYCLE_VALUES,
  lifecycleOf,
  flagsFromSettingRows,
  applyUserOverrides,
};
