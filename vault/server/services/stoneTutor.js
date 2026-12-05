'use strict';

// The Stone Visualiser guide (the round button on the Vault /stone page, which frames the public visualiser): the person says what they
// want to see ("show the veins over a mitred edge", "make the corner round", "try a darker light") and the guide points at the real panel
// sections and controls, in order. It sees nothing on screen: no slab, cut or view. Built on guideCore.js; the ids are the page's own,
// listed in client/src/pages/stone/stoneTools.mjs (a test keeps the two in step). The public visualiser itself has no guide and makes no
// AI call. See docs/guide-chat.md and docs/stone-visualiser.md.

const { createGuide, REPLY_FORMAT, VERDICT_HELP } = require('./guideCore');

const G = 'Stone Visualiser';

const CATALOG = [
  { id: 'slab', label: 'Slab', group: G,
    does: 'The slab picker at the top of the panel: Breccia Savoia (BL52861) or Emperador Silver Dark (BL13061), each a real photographed slab. Under it, the bundle, thickness and size.',
    notes: 'Slab sizes are placeholders until Finestone confirms them (the panel says so). Switching slab resets the cut and shortens the island if it would not fit the new slab.' },
  { id: 'template', label: 'Template', group: G,
    does: 'Two tiles: Waterfall island (a benchtop whose end folds down to the floor, mitred at 45°) or Edge studio (a close-up 600 × 600 mm benchtop corner on a plain cabinet, for judging an edge).',
    notes: 'Changing template resets the cut and the camera.' },
  { id: 'length', label: 'Island length', group: G,
    does: 'A slider under the template tiles, Waterfall island only: 1800 to 3600 mm in 100 mm steps. Depth 1000 mm and height 900 mm are fixed.',
    notes: 'If a longer island no longer fits the slab, the cut is moved so it does if any position works; past one slab a seam line shows and the net carries on onto the next slab in the bundle, shown mirrored.' },
  { id: 'bookmatch', label: 'Bookmatch', group: G,
    does: 'A button under the length slider, Waterfall island only. The top splits along its length and the front half shows the mirror image of the back half, meeting at a seam.',
    notes: 'It assumes the next slab in the bundle matches this one, mirrored (the panel says so). It has no effect in the Edge studio.' },
  { id: 'edge', label: 'Edge', group: G,
    does: 'Tiles of edge profiles, each drawn from its true cross-section: Eased square (1 mm arris), Pencil round (3 mm), Double pencil round, Half bullnose, Full bullnose, Bevel (10 mm × 45°), Ogee (approximate shape), Shark nose (9 mm front), Mitred apron and Laminated apron 40 mm.',
    notes: 'Sizes are typical industry values. The chosen edge runs around every exposed edge, including the waterfall\'s vertical edges. A mitred apron folds the veins on unbroken over the edge; a laminated apron uses a strip from 600 mm away on the slab, so its veins deliberately do not match.' },
  { id: 'mitred-depth', label: 'Mitred apron depth', group: G,
    does: 'Chips that appear under the edge tiles when Mitred apron is picked: 20, 40, 60 or 100 mm. 20 mm is the slab thickness itself, mitred so the veins wrap.',
    notes: 'A deep apron needs more slab; if the cut no longer fits, it is moved so it does if any position works.' },
  { id: 'corner', label: 'Corner', group: G,
    does: 'Three tiles: Square, 50 mm radius or 300 mm radius. The island\'s two free corners (the end away from the waterfall) and the Edge studio corner are rounded; the profile follows the curve and the top\'s veins run on unbroken.',
    notes: 'The waterfall end always stays square: a mitred fold cannot follow a curve. A mitred apron cannot run round a curve either: the straight runs stay mitred and the curves are shown as a laminated strip, with a message saying so.' },
  { id: 'cut', label: 'Cut on the slab', group: G,
    does: 'A small picture of the whole slab with the pieces outlined on it. Drag the outline to choose which part of the slab the pieces are cut from; the 3D view follows instantly. The outline turns red and a warning shows if the cut runs off the slab.',
    notes: 'This is how to pick the best veining for the piece.' },
  { id: 'rotate-cut', label: 'Rotate the cut', group: G,
    does: 'Two buttons under the slab picture: rotate the cut 90° left or right on the slab.',
    notes: '' },
  { id: 'centre-cut', label: 'Centre cut', group: G,
    does: 'A button under the slab picture: puts the middle of the pieces on the middle of the slab, keeping the rotation.',
    notes: '' },
  { id: 'fine-angle', label: 'Fine angle', group: G,
    does: 'A slider under the slab picture: turns the cut up to 10° either way in half-degree steps, to line veins up with an edge.',
    notes: '' },
  { id: 'finish', label: 'Finish', group: G,
    does: 'Two tiles: Honed (matt, how both slabs are sold, the default) or Polished (glossy, with reflections).',
    notes: '' },
  { id: 'lighting', label: 'Lighting', group: G,
    does: 'Four buttons: Soft daylight (window light), Warm evening (about 2,700 K downlights), Raking spotlight (a low light skimming the top, which shows the edge best) and Lights low.',
    notes: 'The background stays a plain white studio whatever the light.' },
  { id: 'view', label: 'View', group: G,
    does: 'Four camera buttons: Front, Corner, Edge close-up and Top. Each fits the piece to the view. In the view itself: drag to rotate, right-drag to pan, Ctrl (⌘ on a Mac) + scroll or pinch to zoom; double-click to fit again.',
    notes: 'Plain scrolling over the view scrolls the page, not the zoom.' },
  { id: 'fit-zoom', label: 'Fit and zoom', group: G,
    does: 'Under the view buttons: Fit (frames the piece again), − and + to zoom out and in.',
    notes: '' },
  { id: 'reset', label: 'Reset', group: G,
    does: 'Puts the island length, bookmatch, cut and camera back to their starting values.',
    notes: 'Slab, template, edge, corner, finish and lighting stay as chosen.' },
  { id: 'copy-link', label: 'Copy link', group: G,
    does: 'Copies a link that reopens exactly this view, including the camera angle, to send to a client or mason. If copying is blocked, a box shows the link to copy by hand.',
    notes: 'The link opens the public visualiser, which anyone can open without signing in.' },
  { id: 'icons', label: 'Copy, PDF and email', group: G,
    does: 'A row of icons at the very top of the panel. Copy copies a link to this view; PDF downloads a one-page design sheet; Email PDF emails it to your own address (only on the Vault page, not the public one); the compass starts the tour; the (i) opens the help.',
    notes: 'The PDF is made in the browser from the current view and the chosen slab, edge, corner, finish and light.' },
];

const RULES = [
  'The stone is always the real slab photograph mapped at true scale. Nothing is generated or enhanced by AI, and the visualiser itself makes no AI call.',
  'Colours are indicative: the panel tells people to see the slab in person. Slab sizes are not yet confirmed.',
  'Edge sizes are typical industry values, labelled as such.',
  'The page in Vault frames the public visualiser at /stone-visualiser/, which needs no sign-in; the guide and the (i) box are only on the Vault page.',
  'The Open buttons in this chat only switch to a tool: they scroll the panel to that section and highlight it. They never change a setting.',
];

const NOT_POSSIBLE = [
  'Seeing the slab, the cut or the view: the guide cannot see the screen. Look at the 3D view and the slab picture instead.',
  'Other slabs: only the two photographed slabs are loaded. A new slab is added by a developer (docs/stone-visualiser.md).',
  'Feature walls, splashbacks or kitchens: only the Waterfall island and the Edge studio exist.',
  'Prices, quotes, ordering or enquiries: the visualiser has none.',
  'Custom sizes for depth or height, or a radius other than 50 or 300 mm.',
  'Rounding the waterfall end, or a mitred apron that runs round a curve: neither can be made, so the visualiser shows the buildable version.',
  'Saving designs: Copy link is the way to keep or share one.',
];

const SYSTEM = `You are the guide to the Stone Visualiser in Vault: a 3D view of real natural stone slabs made into a waterfall island or a benchtop corner, for Finestone Granite & Marble. The person says, in everyday words, what they want to see. You point them to the right panel sections and controls, in order, and explain what each does.

Rules:
- Use ONLY the tools and rules given below. Never invent a button or a feature, and never promise something the notes say the visualiser cannot do.
- You cannot see the screen: no slab, cut, edge or camera. Never say how the stone looks or where its veins are; send them to the control that shows it.
- Never give prices, availability or fabrication advice beyond what the notes say.
- Be plain and short. Give steps in order. Each step names exactly one tool by its id and says in a sentence what to do there.
- If you need one more fact to answer, ask ONE short question and give no steps.
${VERDICT_HELP}

${REPLY_FORMAT}`;

const guide = createGuide({
  name: 'Stone Visualiser guide', feature: 'stone_guide', catalog: CATALOG, rules: RULES, notPossible: NOT_POSSIBLE, system: SYSTEM,
  toolWord: 'tool', sectionTitle: 'STONE VISUALISER SECTIONS AND CONTROLS',
  fallbackAnswer: 'Sorry, I could not work that out. Could you say again what you want to see in the Stone Visualiser, in a sentence?',
});

module.exports = {
  CATALOG, RULES, NOT_POSSIBLE, SYSTEM, VERDICTS: guide.VERDICTS,
  buildTutorPrompt: guide.buildPrompt, cleanMessages: guide.cleanMessages, normalizeTutorReply: guide.normalizeReply,
  askStoneTutor: guide.ask,
};
