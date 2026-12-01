'use strict';

// Design Lifter font swaps (docs/design-lifter.md, "Font swaps"). The heading and body families are kept when they are in the Google Fonts
// catalogue (Font Customizer's OFL-filtered list, fontGoogleCatalog.js). Any other family (paid, self-hosted, a system font) is swapped:
// a `light` model call names 3 close Google Fonts per family, code keeps only those really in the catalogue and takes the first; when none
// survive, a plain default for the font's kind is used. Each swap is recorded { role, from, to, alternatives, reason }.
// The brief also sent a crop of rendered text; v1 sends the family name and its kind only (paid fonts are well known by name).
// When the catalogue cannot be built (no Python, as on some local machines), a short built-in list of common Google families stands in.
// Test: node server/services/designLifter/fontSwap.test.js

const BUILTIN = {
  'Sans Serif': ['Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Source Sans 3', 'Nunito', 'Nunito Sans', 'Raleway', 'Work Sans', 'DM Sans',
    'Manrope', 'Outfit', 'Plus Jakarta Sans', 'IBM Plex Sans', 'Noto Sans', 'Mulish', 'Rubik', 'Karla', 'Figtree', 'Archivo', 'Space Grotesk', 'Public Sans',
    'Barlow', 'Hanken Grotesk', 'Inter Tight', 'Albert Sans', 'Schibsted Grotesk', 'Instrument Sans', 'Onest', 'Geologica', 'Urbanist', 'Sora', 'Lexend'],
  Serif: ['Source Serif 4', 'Merriweather', 'Playfair Display', 'Lora', 'Fraunces', 'Libre Baskerville', 'EB Garamond', 'Cormorant Garamond', 'Crimson Pro',
    'Newsreader', 'Literata', 'Spectral', 'PT Serif', 'IBM Plex Serif', 'Noto Serif', 'DM Serif Display', 'Instrument Serif', 'Young Serif', 'Gelasio', 'Bitter',
    'Roboto Slab', 'Zilla Slab', 'Arvo'],
  Monospace: ['JetBrains Mono', 'IBM Plex Mono', 'Fira Code', 'Source Code Pro', 'Space Mono', 'Roboto Mono', 'DM Mono', 'Inconsolata'],
  Display: ['Bebas Neue', 'Oswald', 'Abril Fatface', 'Anton', 'Archivo Black', 'Syne', 'Unbounded', 'Big Shoulders Display'],
};
const DEFAULTS = { sans: 'Inter', serif: 'Source Serif 4', slab: 'Roboto Slab', mono: 'JetBrains Mono', display: 'Bebas Neue' };
const SYSTEM = /^(system-ui|-apple-system|blinkmacsystemfont|segoe ui|helvetica( neue)?|arial|sans-serif|serif|monospace|ui-sans-serif|ui-serif|ui-monospace|georgia|times( new roman)?|verdana|tahoma)$/i;

/** A self-hosted face name tidied for the catalogue check: "SourceSansProRegular" -> "Source Sans Pro", "Montserrat-Bold" -> "Montserrat". */
function cleanFamily(name) {
  let s = String(name || '').trim().replace(/_+/g, ' ');
  for (let i = 0; i < 3; i += 1) s = s.replace(/[\s-]*(regular|bold|medium|light|book|roman|italic|web(font)?|variable|vf|w0\d|\d{3})$/i, '');
  if (!/\s/.test(s)) s = s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2'); // "DMSans" -> "DM Sans"
  return s.replace(/-/g, ' ').replace(/\s+/g, ' ').trim() || String(name || '');
}

/** Catalogue -> Map(lowercase family -> proper name). Falls back to the built-in list. */
async function loadCatalogue(getCatalog) {
  try {
    const { families } = await getCatalog();
    if (Array.isArray(families) && families.length > 100) return { names: new Map(families.map((f) => [String(f.family).toLowerCase(), f.family])), full: true };
  } catch { /* falls back below */ }
  return { names: new Map(Object.values(BUILTIN).flat().map((f) => [f.toLowerCase(), f])), full: false };
}

function parseCandidates(text) {
  const s = String(text || '').replace(/^```(?:json)?/i, '').replace(/```$/, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return {};
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return {}; }
}

/**
 * @param {object} tokens  from tokens.js (not changed; a copy is returned)
 * @param {{ userId:number }} ctx
 * @param {object} [deps]  getCatalog, callModel, getModelsForUser, logUsage (tests replace them)
 * @returns {Promise<{ tokens, swaps: Array<{role, from, to, alternatives, reason}>, catalogue: 'google'|'builtin' }>}
 */
async function swapFonts(tokens, { userId }, deps = {}) {
  const getCatalog = deps.getCatalog || require('../fontGoogleCatalog').getCatalog;
  const out = JSON.parse(JSON.stringify(tokens));
  const cat = await loadCatalogue(getCatalog);
  const swaps = [];
  const need = [];
  for (const role of ['heading', 'body']) {
    const f = out.typography.fonts[role];
    const known = cat.names.get(String(f.family).toLowerCase()) || cat.names.get(cleanFamily(f.family).toLowerCase());
    if (known) { f.family = known; continue; }
    if (SYSTEM.test(f.family)) {
      const to = DEFAULTS[f.kind] || DEFAULTS.sans;
      swaps.push({ role, from: f.family, to, alternatives: [], reason: `${f.family} is a system font that looks different on each device; ${to} is a free Google Font of the same kind.` });
      f.swappedFrom = f.family; f.family = to;
      continue;
    }
    need.push(role);
  }

  if (need.length) {
    const fonts = out.typography.fonts;
    let answer = {};
    try {
      const callModel = deps.callModel || require('../callModel').callModel;
      const getModelsForUser = deps.getModelsForUser || require('../modelResolver').getModelsForUser;
      const logUsage = deps.logUsage || require('../../utils/logUsage').logUsage;
      const models = await getModelsForUser(userId);
      const modelId = models.light || models.standard;
      if (modelId) {
        const list = need.map((r) => `- ${r}: "${cleanFamily(fonts[r].family).replace(/"/g, '')}" (a ${fonts[r].kind} font)`).join('\n');
        const res = await callModel(modelId, `These fonts are used on a website but are not free Google Fonts:\n${list}\n\nFor each, name the 3 closest fonts that ARE on Google Fonts (exact Google Fonts family names), closest first, and one short sentence on why the first is close.\nReply with ONLY minified JSON: {${need.map((r) => `"${r}":{"candidates":["","",""],"reason":""}`).join(',')}}`,
          { maxTokens: 400, system: 'You are a typographer who knows commercial and free fonts. Reply with only the JSON asked for.', returnUsage: true });
        logUsage({ userId, model: res.model || modelId, inputTokens: res.inputTokens, outputTokens: res.outputTokens, latencyMs: res.latencyMs, feature: 'design_lifter_fonts' });
        answer = parseCandidates(typeof res === 'string' ? res : res.text);
      }
    } catch { answer = {}; } // a failed call still gets the plain default below
    for (const role of need) {
      const f = fonts[role];
      const a = answer[role] || {};
      const real = (Array.isArray(a.candidates) ? a.candidates : []).map((c) => cat.names.get(String(c).toLowerCase())).filter(Boolean);
      const unique = [...new Set(real)];
      const to = unique[0] || DEFAULTS[f.kind] || DEFAULTS.sans;
      const reason = unique[0] && a.reason ? String(a.reason).replace(/\s+/g, ' ').slice(0, 240) : `No close Google Font was confirmed, so the plain ${f.kind} default ${to} is used.`;
      swaps.push({ role, from: f.family, to, alternatives: unique.slice(1, 3), reason });
      f.swappedFrom = f.family; f.family = to;
    }
  }
  // the same family for both roles is one swap, said once
  if (swaps.length === 2 && swaps[0].from === swaps[1].from) {
    out.typography.fonts.body.family = swaps[0].to;
    swaps.splice(1, 1, { ...swaps[1], to: swaps[0].to, alternatives: swaps[0].alternatives, reason: 'Same family as the headings.' });
  }
  return { tokens: out, swaps, catalogue: cat.full ? 'google' : 'builtin' };
}

module.exports = { swapFonts, loadCatalogue, cleanFamily, BUILTIN, DEFAULTS };
