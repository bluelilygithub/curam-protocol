'use strict';

// Graphics tools API, mounted at /api/graphics. This file is a thin index —
// each sidebar tool group lives in its own module under ./graphics/, grouped
// to match vault/docs/graphics-tools.md. Shared setup (comfy/fal/replicate
// generation core, upscale/background helpers, cross-cutting image utils
// like clampInt/parseHexColor/GRAVITY_MAP/SOCIAL_PRESETS, and the
// import-by-URL route) lives in ./graphics/shared.js.
//
// External behavior (URL paths, methods, request/response shapes) is
// unchanged from the previous single-file implementation.

const express = require('express');
const router = express.Router();

const shared = require('./graphics/shared');
const create = require('./graphics/create');
const optimise = require('./graphics/optimise');
const transform = require('./graphics/transform');
const enhance = require('./graphics/enhance');
const compose = require('./graphics/compose');
const retouch = require('./graphics/retouch');
const analyse = require('./graphics/analyse');
const plan = require('./graphics/plan');
const cost = require('./graphics/cost');
const recipes = require('./graphics/recipes');
const describe = require('./graphics/describe');
const article = require('./graphics/article');
const change = require('./graphics/change');
const printProfile = require('./graphics/printProfile');
const brandFromUrl = require('./graphics/brandFromUrl');
const brandKit = require('./graphics/brandKit');
const { capImagePixels, makePaidGuard } = require('../middleware/graphicsLimits');

// Safety nets for every route below: no oversized images, and a per-person limit on the paid AI tools.
// (See middleware/graphicsLimits.js for the settings.)
router.use(capImagePixels());
router.use(['/generate', '/refine', '/augment', '/upscale', '/inpaint', '/expand', '/background', '/subject-mask', '/icon-generate', '/icon-references', '/describe', '/article/plan', '/article/interview', '/article/briefs', '/article/edit-instruction', '/change'], makePaidGuard({ pool: shared.pool }));

router.use(shared.router);
router.use(create);
router.use(optimise);
router.use(transform);
router.use(enhance);
router.use(compose);
router.use(retouch);
router.use(analyse);
router.use(plan);
router.use(cost);
router.use(recipes);
router.use(describe);
router.use(article);
router.use(change);
router.use(printProfile);
router.use(brandFromUrl);
router.use(brandKit);

module.exports = router;
