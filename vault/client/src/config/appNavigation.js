/** Central nav catalog for the Apps launcher, the top-bar quick links, the sidebar workspace links, the mobile menu labels and the header trail. */
import { isPathActive, trailFor } from '../utils/navTrail.mjs';

export const APP_NAV_GROUPS = [
  {
    id: 'workspace',
    label: 'Everyday',
    items: [
      // Notes leads the workspace: where things are written down first, then filed, searched, and worked on in Chat.
      { id: 'notes', label: 'Notes', path: '/notes', icon: 'pen-line', featureKey: null },
      { id: 'chat', label: 'Chat', path: '/chat', icon: 'chat', featureKey: null, aliases: 'quick chat ai assistant ask claude conversation message' },
      { id: 'history', label: 'Chat History', path: '/history', icon: 'clock', featureKey: null, aliases: 'old chats past conversations bookmarks deleted restore find chat' },
      { id: 'plans', label: 'Plans', path: '/plans', icon: 'gantt-chart', featureKey: 'plans', matchPrefix: true, aliases: 'plan project gantt schedule timeline steps milestones dependencies' },
      { id: 'talk', label: 'Talk', path: '/talk', icon: 'mic', featureKey: null },
      { id: 'guide', label: 'User Guide', path: '/guide', icon: 'help-circle', featureKey: null },
      { id: 'showcase', label: 'Client Showcase', path: 'https://claude.ai/artifact/STxyMcZUUHCVBZniFbxhtP', icon: 'external-link', featureKey: null, external: true },
    ],
  },
  {
    // Things waiting for your attention/review — deliberately separate from Business, since
    // these are triage inboxes (agent findings, flagged emails, extracted invoices pending
    // approval), not the underlying business records themselves.
    id: 'inbox',
    label: 'Inbox',
    items: [
      { id: 'suggestions', label: 'Suggestions', path: '/suggestions', icon: 'inbox', featureKey: null, badgeKey: 'suggestions' },
      { id: 'gmailIntel', label: 'Inbox Intel', path: '/gmail-intel', icon: 'inbox', featureKey: 'gmailIntel' },
      { id: 'expenseReview', label: 'Invoice Review', path: '/expense-review', icon: 'receipt', featureKey: 'gmailIntel' },
    ],
  },
  {
    // Business operations — CRM (Pipeline is a view inside it: /clients?view=pipeline; /pipeline redirects) (previously stranded under "Admin") and
    // Finance/Shares (previously under a "Money & data" grab-bag with Usage/News, neither of
    // which is actually money) now sit together as the coherent "running the business" set.
    // Dashboard folded in here too rather than being a 1-item "Admin" group on its own — it
    // stays admin-only via adminOnly, unrelated to which group it's filed under.
    id: 'business',
    label: 'Business',
    items: [
      { id: 'clients', label: 'CRM', path: '/clients', icon: 'briefcase', featureKey: 'clients', matchPrefix: true },
      { id: 'clientProjects', label: 'Client work', path: '/client-projects', icon: 'briefcase', featureKey: 'clients', matchPrefix: true },
      { id: 'tickets', label: 'Tickets', path: '/tickets', icon: 'ticket', featureKey: 'tickets', matchPrefix: true, badgeKey: 'tickets', aliases: 'ticket issue bug request helpdesk backlog idea admin internal work queue' },
      { id: 'finance', label: 'Finance', path: '/finance', icon: 'finance', featureKey: 'finance' },
      { id: 'shares', label: 'Shares', path: '/shares', icon: 'shares', featureKey: 'shares' },
      { id: 'admin', label: 'Dashboard', path: '/admin', icon: 'bar-chart', featureKey: null, adminOnly: true },
      { id: 'pcHealth', label: 'PC Health', path: '/pc-health', icon: 'cpu', featureKey: null, adminOnly: true },
      { id: 'changelog', label: 'Changelog', path: '/changelog', icon: 'history', featureKey: null, adminOnly: true },
      { id: 'ponytail', label: 'Ponytail costs', path: '/ponytail', icon: 'gauge', featureKey: null, adminOnly: true, aliases: 'ponytail claude code cost tokens reuse webhook report' },
      { id: 'codeMap', label: 'Code Map', path: '/code-map', icon: 'code-map', featureKey: null, adminOnly: true, aliases: 'code map source analysis conventions rules dependencies cycles tools audit' },
      { id: 'skillScan', label: 'Skill Scanner', path: '/skill-scan', icon: 'shield-check', featureKey: null, adminOnly: true, aliases: 'skillspector nvidia agent skill plugin security scan claude code mcp prompt injection malware' },
      { id: 'skills', label: 'Skills', path: '/skills', icon: 'wand', featureKey: null, adminOnly: true, aliases: 'skills skill.md claude code edit plugin local' },
      { id: 'pcLink', label: 'PC Link', path: '/pc-link', icon: 'monitor', featureKey: null, adminOnly: true, aliases: 'pc link local computer connect agent bridge helper my pc files' },
      // a shortcut to one Code Map tab; Code Map's analysis skips it (tools.js skipTools) so it is not a second tool
      { id: 'knowledgeGraph', label: 'Knowledge Graph', path: '/code-map?view=knowledge-graph', icon: 'share-2', featureKey: null, adminOnly: true, aliases: 'knowledge graph understand anything codebase tour summaries layers' },
      // the Finestone prototype: a static bundle served by stoneVisRouter, not a page in this app (docs/stone-visualiser.md)
      { id: 'stoneVisualiser', label: 'Stone Visualiser', path: '/stone-visualiser/', icon: 'external-link', featureKey: null, adminOnly: true, external: true, aliases: 'stone visualiser finestone slab benchtop granite marble 3d prototype' },
    ],
  },
  {
    id: 'ai-tools',
    label: 'AI tools',
    items: [
      { id: 'documentRedaction', label: 'Redaction', path: '/document-redaction', icon: 'file-pen', featureKey: 'documentRedaction', matchPrefix: true },
      { id: 'contractReview', label: 'Contract Review', path: '/contract-review', icon: 'clipboard-list', featureKey: 'contractReview', matchPrefix: true },
      { id: 'docCompare', label: 'DocCompare', path: '/doc-compare', icon: 'compare', featureKey: 'docCompare', aliases: 'compare diff difference document llm edit changes missing redline word pdf' },
    ],
  },
  {
    // Trimmed to genuine make/edit-a-document-or-media tools — Translate/Guitar/Recipes/
    // YouTube moved out to Research & Utilities, where they're honestly labeled as a catch-all
    // instead of pretending to be content-creation tools.
    id: 'content-creation',
    label: 'Content Creation',
    items: [
      { id: 'pdf', label: 'PDF Tools', path: '/pdf', icon: 'file-text', featureKey: 'pdf' },
      { id: 'fonts', label: 'Font Customizer', path: '/fonts', icon: 'type', featureKey: 'fonts' },
      { id: 'restyle', label: 'Style editor', path: '/restyle', icon: 'brush', featureKey: 'restyle', aliases: 'css restyle' },
      { id: 'graphics', label: 'Graphics', path: '/graphics', icon: 'palette', featureKey: 'graphics', aliases: 'image picture photo qr code qrcode' },
      { id: 'videos', label: 'Video Tools', path: '/videos', icon: 'film', featureKey: 'videos' },
      { id: 'presentations', label: 'Presentations', path: '/presentations', icon: 'monitor', featureKey: 'presentations', aliases: 'slides slide deck pptx powerpoint presentation deck builder' },
      { id: 'drawings', label: 'Diagrams', path: '/drawings', icon: 'pen-tool', featureKey: 'drawings', aliases: 'drawing drawings sketch whiteboard flowchart flow chart excalidraw' },
      { id: 'sketchbook', label: 'Sketchbook', path: '/sketchbook', icon: 'pencil-line', featureKey: 'sketchbook', aliases: 'cartoon cartoons illustrate illustration sketch pencil scene storyboard draw picture' },
      { id: 'music', label: 'Music', path: '/music', icon: 'music', featureKey: 'music' },
      { id: 'roomPlanner', label: 'Room Planner', path: '/room-planner', icon: 'armchair', featureKey: 'roomPlanner' },
      { id: 'gardenPlanner', label: 'Garden Planner', path: '/garden-planner', icon: 'sprout', featureKey: 'gardenPlanner' },
      { id: 'routeTracer', label: 'Route Tracer', path: '/route-tracer', icon: 'route', featureKey: 'routeTracer' },
      { id: 'cellarPlanner', label: 'Cellar Planner', path: '/cellar-planner', icon: 'wine', featureKey: 'cellarPlanner' },
    ],
  },
  {
    id: 'website',
    label: 'Web & SEO',
    items: [
      { id: 'seo', label: 'SEO', path: '/seo', icon: 'scan-search', featureKey: 'seo', matchPrefix: true },
      { id: 'searchConsole', label: 'Search Console', path: '/search-console', icon: 'line-chart', featureKey: 'searchConsole', aliases: 'gsc google search queries' },
      { id: 'serpTracker', label: 'SERP Tracker', path: '/serp-tracker', icon: 'line-chart', featureKey: 'serpTracker', aliases: 'rankings rank tracker google positions dataforseo' },
      { id: 'googleAds', label: 'Google Ads', path: '/google-ads', icon: 'megaphone', featureKey: 'googleAds', matchPrefix: true, aliases: 'adwords keywords rsa' },
      { id: 'domains', label: 'Domain', path: '/domains', icon: 'globe', featureKey: 'domains' },
      { id: 'bip', label: 'Business Profiler', path: '/bip', icon: 'briefcase', featureKey: 'bip', matchPrefix: true, aliases: 'company business profile whois abn registry enrichment' },
      { id: 'devicePreview', label: 'Device preview', path: '/device-preview', icon: 'smartphone', featureKey: 'restyle', aliases: 'responsive mobile phone tablet screen size ipad iphone' },
      { id: 'html', label: 'Page speed', path: '/html', icon: 'gauge', featureKey: 'html', matchPrefix: true, aliases: 'lighthouse pagespeed audit' },
      { id: 'aiVisibility', label: 'AI Visibility', path: '/ai-visibility', icon: 'radar', featureKey: 'aiVisibility', matchPrefix: true, aliases: 'llm chatgpt gemini ai search aeo geo answer engine citation robots' },
      { id: 'htmlContentCheck', label: 'HTML Content Check', path: '/html-content-check', icon: 'list-checks', featureKey: 'htmlContentCheck', aliases: 'content check change request edits web page copy client approval developer published wording' },
      { id: 'designLifter', label: 'Design Lifter', path: '/design-lifter', icon: 'designLifter', featureKey: 'designLifter', aliases: 'design system tokens colours fonts typography inspiration style guide design.md lift copy look' },
      { id: 'webExtractor', label: 'Web Extractor', path: '/web-extractor', icon: 'scissors', featureKey: 'webExtractor' },
      { id: 'browserAgent', label: 'Browser Agent', path: '/browser-agent', icon: 'mouse-pointer', featureKey: 'browserAgent' },
    ],
  },
  {
    // Honest catch-all — these never fit "content creation" or "business," so name the
    // category for what it actually is instead of hiding them in a mismatched group.
    id: 'research-utilities',
    label: 'Research & Utilities',
    items: [
      { id: 'translate', label: 'Translate', path: '/translate', icon: 'languages', featureKey: 'translate' },
      { id: 'guitar',    label: 'Guitar',    path: '/guitar',    icon: 'guitar',    featureKey: 'guitar'    },
      { id: 'recipes', label: 'Recipes', path: '/recipes', icon: 'utensils', featureKey: 'recipes' },
      { id: 'games', label: 'Games', path: '/games', icon: 'gamepad', featureKey: 'games', matchPrefix: true, aliases: 'game games puzzle puzzles play word five letters letter grid four in a row groups word hive 2048 dots boxes' },
      { id: 'measurements', label: 'Measurements', path: '/measurements', icon: 'ruler', featureKey: 'measurements' },
      { id: 'fitness', label: 'Fitness', path: '/fitness', icon: 'dumbbell', featureKey: 'fitness' },
      { id: 'burnerMail', label: 'Burner Mail', path: '/burner-mail', icon: 'mail', featureKey: 'burnerMail', matchPrefix: true, aliases: 'burn burns temp email throwaway sign-up verification code' },
      { id: 'dnsLookup', label: 'DNS Lookup', path: '/dns-lookup', icon: 'globe', featureKey: 'dnsLookup' },
      { id: 'emailFollowUp', label: 'Email Follow-Up', path: '/email-follow-up', icon: 'list-checks', featureKey: 'emailFollowUp' },
      { id: 'passwordVault', label: 'Password Vault', path: '/password-vault', icon: 'key-round', featureKey: 'passwordVault' },
      { id: 'topicResearch', label: 'Topic Research', path: '/topic-research', icon: 'trending-up', featureKey: 'topicResearch' },
      { id: 'youtube', label: 'YouTube', path: '/youtube', icon: 'youtube', featureKey: 'youtube' },
      { id: 'productScout', label: 'Amazon Search', path: '/product-scout', icon: 'productScout', featureKey: 'productScout' },
    ],
  },
  {
    // Genuinely personal only now — Inbox Intel/Invoice Review moved to Inbox (work triage,
    // not personal wellbeing), News Digest and Property moved in from the old "Money & data"
    // (News is reading, not finance; Property here is personal mortgage/property planning,
    // not a business asset — confirm this stays true if that ever changes).
    id: 'personal',
    label: 'Personal',
    items: [
      { id: 'mood', label: 'Mood', path: '/mood', icon: 'mood', featureKey: 'mood' },
      { id: 'wellbeing', label: 'Wellbeing Check', path: '/wellbeing', icon: 'heart-pulse', featureKey: 'wellbeing' },
      { id: 'newsDigest', label: 'News Digest', path: '/news-digest', icon: 'news', featureKey: 'newsDigest' },
      { id: 'liveTv', label: 'Live TV', path: '/live-tv', icon: 'tv', featureKey: 'liveTv' },
      { id: 'propertyScenario', label: 'Property', path: '/property-scenario', icon: 'home', featureKey: 'propertyScenario' },
    ],
  },
  {
    // Usage & Cost moved here from "Money & data" — it's app-cost monitoring, not personal
    // finance.
    id: 'productivity',
    label: 'Productivity',
    items: [
      { id: 'goals', label: 'Goals', path: '/goals', icon: 'target', featureKey: 'goals', badgeKey: 'missionReminder' },
      { id: 'student', label: 'Student', path: '/student/quiz', icon: 'graduation-cap', featureKey: 'student', matchPrefix: true, activeUnder: '/student' },
      { id: 'usage', label: 'Usage & Cost', path: '/usage', icon: 'usage', featureKey: 'usage' },
    ],
  },
];

/** Is this link's section the page being shown? By whole path segments, so detail pages (/clients/12) keep their section lit. */
export function isNavItemActive(item, pathname, search = '') {
  if (item.path.includes('?')) {
    const [path, query] = item.path.split('?');
    return pathname === path && String(search).includes(query);
  }
  return isPathActive(item.activeUnder || item.path, pathname);
}

export function filterNavGroups({ groups = APP_NAV_GROUPS, canUseFeature, isAdmin = false }) {
  return groups
    .map(g => ({
      ...g,
      items: g.items.filter(item => {
        if (item.adminOnly && !isAdmin) return false;
        if (!item.featureKey) return true;
        return canUseFeature(item.featureKey);
      }),
    }))
    .filter(g => g.items.length > 0);
}

export const SIDEBAR_WORKSPACE_LINKS = [
  { id: 'notes', label: 'Notes', path: '/notes', icon: 'pen-line' },
  { id: 'tasks', label: 'Tasks', path: '/tasks', icon: 'list-checks' },
  { id: 'goals', label: 'Goals', path: '/goals', icon: 'target', featureKey: 'goals' },
  { id: 'clients', label: 'CRM', path: '/clients', icon: 'briefcase', featureKey: 'clients', matchPrefix: true },
  { id: 'clientProjects', label: 'Client work', path: '/client-projects', icon: 'list-checks', featureKey: 'clients', matchPrefix: true },
];

/** 7 Habits shortcuts — shown in Apps launcher when habitsSidebar + goals are enabled. */
export const HABITS_NAV_GROUP = {
  id: 'seven-habits',
  label: '7 Habits',
  items: [
    { id: 'habits-mission', label: 'Mission Statement', path: '/goals?section=mission', icon: 'compass', featureKey: 'goals' },
    { id: 'habits-matrix', label: 'Priority Matrix', path: '/tasks?view=matrix', icon: 'layout-grid', featureKey: null },
    { id: 'habits-renewal', label: 'Renewal Balance', path: '/goals?section=renewal', icon: 'heart-pulse', featureKey: 'goals' },
  ],
};

export function shouldShowHabitsNav(canUseFeature) {
  return canUseFeature('goals') && canUseFeature('habitsSidebar');
}

export function getAppsNavGroups({ canUseFeature, isAdmin = false }) {
  const groups = filterNavGroups({ canUseFeature, isAdmin });
  if (!shouldShowHabitsNav(canUseFeature)) return groups;
  const habitsItems = HABITS_NAV_GROUP.items.filter((item) => !item.featureKey || canUseFeature(item.featureKey));
  if (habitsItems.length === 0) return groups;
  return [{ ...HABITS_NAV_GROUP, items: habitsItems }, ...groups];
}

/** Flat catalog of every nav item (id → item + its default group), for the
 * admin nav-layout editor — the editor works from the full catalog, not from
 * what's currently visible to the logged-in admin, so nothing is hidden while
 * arranging it. Includes the 7 Habits shortcuts too (getAppsNavGroups prepends
 * them at runtime, so applyNavLayout sees them and — if the editor didn't also
 * expose them here — they'd only ever land in the auto "Unsorted" group with
 * no way to place them). */
export function getNavItemCatalog() {
  const byId = {};
  for (const group of [...APP_NAV_GROUPS, HABITS_NAV_GROUP]) {
    for (const item of group.items) {
      byId[item.id] = { ...item, defaultGroupId: group.id, defaultGroupLabel: group.label };
    }
  }
  return byId;
}

const UNSORTED_GROUP_ID = '__unsorted';

/**
 * Splits the (already feature/admin-filtered) flat groups from getAppsNavGroups
 * into the admin's nav_layout (two to five sets), when one is configured. Any visible item
 * the layout doesn't mention (new feature shipped since the layout was last
 * saved, or never placed) lands in an auto "Unsorted" group in set 1 — it's
 * never silently dropped from the nav.
 *
 * Returns null when no layout is configured, so callers fall back to rendering
 * `groups` as a single dropdown exactly as before.
 */
export function applyNavLayout(navLayout, groups) {
  if (!navLayout || !Array.isArray(navLayout.sets) || navLayout.sets.length < 2 || navLayout.sets.length > 5) return null;

  const itemsById = {};
  for (const group of groups) for (const item of group.items) itemsById[item.id] = item;
  const placedIds = new Set();

  const sets = navLayout.sets.map((set) => ({
    id: set.id,
    label: set.label || 'Apps',
    groups: (set.groups || [])
      .map((g) => ({
        id: g.id,
        label: g.label || 'Group',
        items: (g.itemIds || [])
          .map((id) => itemsById[id])
          .filter(Boolean),
      }))
      .filter((g) => g.items.length > 0),
  }));

  sets.forEach((set) => set.groups.forEach((g) => g.items.forEach((item) => placedIds.add(item.id))));

  const unsorted = groups.flatMap((g) => g.items).filter((item) => !placedIds.has(item.id));
  if (unsorted.length > 0) {
    sets[0].groups.push({ id: UNSORTED_GROUP_ID, label: 'Unsorted', items: unsorted });
  }

  // A set with nothing in it (for example the third one, left empty) gets no dropdown button.
  const shown = sets.filter((set) => set.groups.length > 0);
  return shown.length > 0 ? shown : null;
}

/** The quick links in the top bar. They come from here (not typed into Layout) so the bar, the Apps menu and the sidebar share one set of names, paths and icons. */
export const TOP_BAR_LINKS = [
  { id: 'tasks', label: 'Tasks', path: '/tasks', icon: 'list-checks', placement: 'before-apps' },
  { id: 'chat', label: 'Chat', path: '/chat', icon: 'chat', placement: 'before-apps' },
  { id: 'history', label: 'Chat History', path: '/history', icon: 'clock', placement: 'before-apps', badgeKey: 'bookmarks' },
  { id: 'notes', label: 'Notes', path: '/notes', icon: 'pen-line', placement: 'before-apps' },
  { id: 'settings', label: 'Settings', path: '/settings', icon: 'settings', placement: 'after-apps' },
];

// Pages that are in the top bar or sidebar but not in an Apps group still get a trail.
const EXTRA_TRAIL_ENTRIES = [
  { id: 'tasks', path: '/tasks', label: 'Tasks', group: 'Everyday' },
  { id: 'settings', path: '/settings', label: 'Settings', group: '' },
];

/** Every page section the header trail knows about: the Apps groups, the 7 Habits group, the sidebar links and the extras above. */
export function getTrailEntries() {
  const entries = [];
  for (const g of [...APP_NAV_GROUPS, HABITS_NAV_GROUP]) {
    for (const it of g.items) {
      if (!it.external && it.path) entries.push({ id: it.id, path: it.path, label: it.label, group: g.label, activeUnder: it.activeUnder });
    }
  }
  for (const l of SIDEBAR_WORKSPACE_LINKS) entries.push({ id: l.id, path: l.path, label: l.label, group: 'Everyday' });
  return [...entries, ...EXTRA_TRAIL_ENTRIES];
}

/** `{ group, label, to, deeper }` for the header, or null. See utils/navTrail.mjs. */
export function trailForPath(pathname) {
  return trailFor(pathname, getTrailEntries());
}
