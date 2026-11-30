'use strict';

// The Plans guide (the round button on Vault's /plans page): points at the page's real views and controls for a job, or says one is missing /
// the job is beyond Plans. JSON only; it sees no plans. Mounted at /api/plans-tutor behind the AI rate limit.
const { makeGuideRouter } = require('./guideRouter');
const { pool } = require('../db');
const { askPlansTutor, askPlansTutorNoTemplates } = require('../services/plansTutor');
const { templatesOn } = require('../services/planTemplatesSetting');

// the admin's Plan templates switch decides whether the guide is told templates exist
const ask = async (...args) => ((await templatesOn(pool)) ? askPlansTutor : askPlansTutorNoTemplates)(...args);

module.exports = makeGuideRouter({ ask, source: 'plansTutor', productName: 'Plans', logTag: '[plans/tutor]' });
