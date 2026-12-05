'use strict';

// Every guide chat in Vault (the round "guide" button bottom right of a page: PDF, Graphics, Video Tools, Finance) is listed here.
// The chat itself is ONE shared component (client/src/components/tutor/TutorChat.jsx), so every guide gets the same behaviour,
// including the readable tooltip and "Email this conversation". A guide only has to say who it is:
//
//   - client: its config has `guideId` (the key below), the same `name` and the same `endpoint`;
//   - server: it is listed here, and its endpoint is mounted and classified in server/testing/routeManifest.json.
//
// `server/config/guides.test.js` (npm run test:guides) fails if a guide on the client is missing from this list, if the
// name/endpoint disagree, if its endpoint is not mounted, or if a required config key is missing. How to add one: docs/guide-chat.md.

const GUIDES = {
  pdf: { name: 'PDF guide', endpoint: '/api/pdf-tutor' },
  graphics: { name: 'Graphics guide', endpoint: '/api/graphics-tutor' },
  presentations: { name: 'Presentations guide', endpoint: '/api/presentations-tutor' },
  video: { name: 'Video Tools tutor', endpoint: '/api/videos/tutor' },
  music: { name: 'Music tutor', endpoint: '/api/music/tutor' },
  notes: { name: 'Notes guide', endpoint: '/api/notes-tutor' },
  chat: { name: 'Chat guide', endpoint: '/api/chat-tutor' },
  'chat-history': { name: 'Chat History guide', endpoint: '/api/chat-history-tutor' },
  'web-extractor': { name: 'Web Extractor guide', endpoint: '/api/web-extractor-tutor' },
  fonts: { name: 'Font Customizer guide', endpoint: '/api/fonts-tutor' },
  measurements: { name: 'Measurements guide', endpoint: '/api/measurements-tutor' },
  drawings: { name: 'Diagrams guide', endpoint: '/api/drawings-tutor' },
  sketchbook: { name: 'Sketchbook guide', endpoint: '/api/sketchbook-tutor' },
  games: { name: 'Games guide', endpoint: '/api/games-tutor' },
  plans: { name: 'Plans guide', endpoint: '/api/plans-tutor' },
  tickets: { name: 'Tickets guide', endpoint: '/api/tickets-tutor' },
  css: { name: 'Style editor guide', endpoint: '/api/restyle-tutor' },
  youtube: { name: 'YouTube guide', endpoint: '/api/youtube-tutor' },
  'device-preview': { name: 'Device preview guide', endpoint: '/api/device-preview-tutor' },
  finance: { name: 'Finance guide', endpoint: '/api/finance-tutor' },
  cellar: { name: 'Cellar Planner guide', endpoint: '/api/cellar-tutor' },
  route: { name: 'Route Tracer guide', endpoint: '/api/route-tutor' },
  'burner-mail': { name: 'Burner Mail guide', endpoint: '/api/burner-mail-tutor' },
  'dns-lookup': { name: 'DNS Lookup guide', endpoint: '/api/dns-lookup-tutor' },
  bip: { name: 'Business Profiler guide', endpoint: '/api/bip-tutor' },
  'live-tv': { name: 'Live TV guide', endpoint: '/api/live-tv-tutor' },
  guitar: { name: 'Guitar guide', endpoint: '/api/guitar-tutor' },
  'email-follow-up': { name: 'Email Follow-Up guide', endpoint: '/api/email-follow-up-tutor' },
  'topic-research': { name: 'Topic Research guide', endpoint: '/api/topic-research-tutor' },
  'password-vault': { name: 'Password Vault guide', endpoint: '/api/password-vault-tutor' },
  'pc-health': { name: 'PC Health guide', endpoint: '/api/pc-health-tutor' },
  crm: { name: 'CRM guide', endpoint: '/api/crm-tutor' },
  shares: { name: 'Shares guide', endpoint: '/api/shares-tutor' },
  settings: { name: 'Settings guide', endpoint: '/api/settings-tutor' },
  domains: { name: 'Domain guide', endpoint: '/api/domains-tutor' },
  usage: { name: 'Usage & Cost guide', endpoint: '/api/usage-tutor' },
  'serp-tracker': { name: 'SERP Tracker guide', endpoint: '/api/serp-tracker-tutor' },
  'doc-compare': { name: 'DocCompare guide', endpoint: '/api/doc-compare-tutor' },
  'html-content-check': { name: 'HTML Content Check guide', endpoint: '/api/html-content-check-tutor' },
  'contract-review': { name: 'Contract Review guide', endpoint: '/api/contract-review-tutor' },
  'code-map': { name: 'Code Map guide', endpoint: '/api/code-map-tutor' },
  stone: { name: 'Stone Visualiser guide', endpoint: '/api/stone-tutor' },
  'skill-scan': { name: 'Skill Scanner guide', endpoint: '/api/skill-scan-tutor' },
  'page-speed': { name: 'Page speed guide', endpoint: '/api/page-speed-tutor' },
  'ai-visibility': { name: 'AI Visibility guide', endpoint: '/api/ai-visibility-tutor' },
  translate: { name: 'Translate guide', endpoint: '/api/translate-tutor' },
};

module.exports = { GUIDES };
