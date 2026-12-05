'use strict';

// node server/services/stoneTutor.test.js   (the Stone Visualiser guide). No model is called.

const { checkGuide } = require('./guideTestKit');
const service = require('./stoneTutor');

checkGuide({
  name: 'stoneTutor',
  service,
  askName: 'askStoneTutor',
  feature: 'stone_guide',
  toolsFile: 'stone/stoneTools.mjs',
  menuExport: 'STONE_TOOLS',
  targetKey: 'tool',
  exampleToolId: 'edge',
  exampleStepId: 'cut',
  facts: [
    ['corner', 'notes', /waterfall end always stays square/, 'the waterfall end is never rounded'],
    ['corner', 'notes', /laminated strip/, 'mitre on a curve falls back to laminated'],
    ['copy-link', 'notes', /without signing in/, 'shared links open the public page'],
    ['view', 'notes', /scrolls the page/, 'plain scroll does not zoom'],
  ],
  gaps: [/cannot see the screen/, /two photographed slabs/, /Prices/, /Copy link/],
  rules: [/makes no AI call/, /indicative/, /typical industry values/],
  system: [/cannot see the screen/, /Never give prices/],
}).catch((e) => { console.error(e); process.exit(1); });
