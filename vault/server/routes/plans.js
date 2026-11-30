'use strict';

// Plans: a named set of steps with dates and "waits on" links, drawn as a Gantt. Mounted at /api/plans behind the `plans` flag. Every query is
// by the signed-in person; a plan that is not theirs is "not found". Delete goes into the shared recycle bin (30 days). See docs/plans.md.
//
//   GET    /api/plans?clientId=&clientProjectId=        list (counts, no steps), optionally for one client or client project
//   POST   /api/plans                                   { title?, description?, startDate?, targetEndDate?, workWeek?, clientId?, clientProjectId? }
//   GET    /api/plans/calendar?from=&to=               unfinished steps not yet in Tasks, on their last day, for the Tasks calendar { steps: [...] }
//   GET    /api/plans/by-source?kind=drawing&id=7       the person's plans made from that diagram { plans: [{ id, title }] }
//   POST   /api/plans/from-diagram/preview              { diagram, durations?, startDate?, targetEndDate?, workWeek?, includeNo? }  steps, what was left out, where they land (saves nothing)
//   POST   /api/plans/from-diagram/estimate             { diagram, includeNo?, title? }  AI: how many working days each step may take { estimates: { ref: { days, why } } } (saves nothing)
//   POST   /api/plans/from-note/preview                 { noteId, order?, durations?, startDate?, targetEndDate?, workWeek? }  steps from the note's lists, and where they land (saves nothing)
//   POST   /api/plans/from-note/estimate                { noteId, order?, title? }  AI: days for the steps that have none written in the note (saves nothing)
//   POST   /api/plans/from-note                         the same preview, plus { title? }: makes the plan and links it to the note
//   POST   /api/plans/from-diagram                      the same, plus { title?, drawingId? }: makes the plan and links it to the diagram
//   POST   /api/plans/:id/send-to-tasks                 { all: true } or { stepIds: [..] }  makes real tasks from steps (a one-way copy), links them back
//   GET    /api/plans/:id                               the plan, its steps, dependencies, links and where every step lands
//   PUT    /api/plans/:id                               { title?, description?, status?, startDate?, targetEndDate?, workWeek?, holidays? (none|qld|qld-ekka), shutdowns? [{from,to,label}], clientId?, clientProjectId? }
//   DELETE /api/plans/:id                               into the recycle bin
//   POST   /api/plans/:id/steps                         { title, parentStepId?, durationDays?, startDate?, isMilestone?, notes?, status?, waitsOn?: [stepId] }
//   PUT    /api/plans/:id/steps/:stepId                 any of the above
//   DELETE /api/plans/:id/steps/:stepId                 the step and its sub-steps (not recycle-binned; returns undoToken, see docs/plans.md)
//   POST   /api/plans/:id/steps/restore                 { undoToken } puts a just-deleted step back, or undoes a split or join (about 10 seconds)
//   Template routes below answer 404 (and ?templates=1 an empty list) while the admin's Plan templates switch is off (planTemplatesSetting.js).
//   GET    /api/plans?templates=1                       the templates instead of the plans
//   POST   /api/plans  { isTemplate: true, ... }        a new, empty template
//   POST   /api/plans/:id/save-as-template              { title?, keepNotes? }  a copy of the plan as a template (calendar rules, not dates)
//   POST   /api/plans/from-template/preview             { templateId, startDate?, targetEndDate? }  where it would land, the pins by day number (saves nothing)
//   POST   /api/plans/from-template                     { templateId, title?, startDate?, targetEndDate?, clientId?, clientProjectId? }
//   POST   /api/plans/drafts                            { title?, startDate?, targetEndDate?, holidays?, clientWork?, clientId?, clientProjectId?, templateId?, brief? }  a new draft
//   GET|PUT|DELETE /api/plans/drafts/:draftId           read, change (setup, brief, fileTicks, answers, proposal), delete with its files
//   POST   /api/plans/drafts/:draftId/files             multipart "file": a file for the brief; DELETE .../files/:attachmentId removes it
//   POST   /api/plans/drafts/:draftId/questions         AI: 0-6 questions (aiLimiter)
//   POST   /api/plans/drafts/:draftId/draft             AI: the steps; { note } redrafts with that change (aiLimiter)
//   POST   /api/plans/drafts/:draftId/preview           { steps, deps } where the kept steps land (saves nothing)
//   POST   /api/plans/drafts/:draftId/create            { title?, steps, deps, assumptions? } makes the plan and deletes the draft
//   POST   /api/plans/:id/steps/:stepId/move            { parentStepId?, index }  a new place (and group) for a step; dates do not change
//   POST   /api/plans/:id/steps/join                    { stepIds, title?, durationDays?, pin? }  several steps become one (returns undoToken)
//   POST   /api/plans/:id/steps/:stepId/split           { firstDays, secondDays?, firstTitle?, secondTitle?, secondNotes?, pin? }  one step becomes two
//   POST   /api/plans/:id/steps/:stepId/deps            { blockedByStepId, lagDays? }   this step waits on that one (plus lagDays working days; negative is a lead)
//   PUT    /api/plans/:id/steps/:stepId/deps/:blockedByStepId { lagDays }   change the lag on a link
//   DELETE /api/plans/:id/steps/:stepId/deps/:blockedByStepId

const express = require('express');
const { pool } = require('../db');
const { getLogger } = require('../middleware/requestContext');
const plans = require('../services/plans');
const planTasks = require('../services/planTasks');
const planEstimate = require('../services/planEstimate');
const { aiLimiter } = require('../middleware/aiRateLimit');
const planDraft = require('../services/planDraft');
const attachments = require('../utils/attachments');
const { templatesOn } = require('../services/planTemplatesSetting');

const router = express.Router();
const BIN_TYPE = 'plan';

function fail(res, err, where) {
  if (err instanceof plans.PlanError) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  getLogger().error({ err }, `[plans] ${where}`);
  return res.status(500).json({ error: 'Something went wrong with your plans. Try again.' });
}

// While the admin's Plan templates switch is off, every template route is "not found" and the page is told so.
const OFF = 'Plan templates are switched off.';
const needTemplates = async (req, res, next) => { try { if (await templatesOn(pool)) return next(); res.status(404).json({ error: OFF }); } catch (err) { fail(res, err, 'templatesOn'); } };

router.get('/', async (req, res) => {
  try {
    const templatesEnabled = await templatesOn(pool);
    const templates = req.query.templates === '1';
    const list = templates && !templatesEnabled ? [] : await plans.list(pool, req.user.id, { clientId: req.query.clientId, clientProjectId: req.query.clientProjectId, templates });
    res.json({ plans: list, max: templates ? plans.MAX_TEMPLATES_PER_USER : plans.MAX_PLANS_PER_USER, templatesEnabled });
  } catch (err) { fail(res, err, 'list'); }
});

// Named routes come before /:id.
router.get('/calendar', async (req, res) => {
  try { res.json({ steps: await plans.calendarSteps(pool, req.user.id, { from: req.query.from, to: req.query.to }) }); } catch (err) { fail(res, err, 'calendar'); }
});

router.get('/by-source', async (req, res) => {
  try { res.json({ plans: await plans.listBySource(pool, req.user.id, req.query.kind, req.query.id) }); } catch (err) { fail(res, err, 'bySource'); }
});

router.post('/from-diagram/preview', (req, res) => {
  try { res.json(plans.previewFromDiagram(req.body || {})); } catch (err) { fail(res, err, 'previewFromDiagram'); }
});

// "Estimate lengths with AI": one request on the standard model; it sees only the step names and the plan name (services/planEstimate.js).
router.post('/from-diagram/estimate', aiLimiter, async (req, res) => {
  try {
    const b = req.body || {};
    res.json(await planEstimate.askEstimate(req.user.id, { diagram: b.diagram, includeNo: b.includeNo === true, title: b.title }));
  } catch (err) {
    if (err instanceof plans.PlanError) return fail(res, err, 'estimate');
    getLogger().error({ err }, '[plans] estimate model');
    return res.status(502).json({ error: 'The AI could not be reached just now. Try again in a minute, or type the lengths yourself.' });
  }
});

// A plan from a note's headings and lists (docs/plans.md "From a note"). The note must be the caller's; the estimate sees only the step names.
// ---- Draft with AI (named, so before /:id). The AI only drafts: nothing reaches a plan until Create plan. See services/planDraft.js ----
const draftOut = (d) => ({ draft: { id: d.id, kind: d.kind, stage: d.stage, setup: d.setup, brief: d.brief, files: d.files, questions: d.questions, answers: d.answers, proposal: d.proposal, updatedAt: d.updatedAt, expiresAt: d.expiresAt } });
router.post('/drafts', async (req, res) => {
  try { res.status(201).json(draftOut(await planDraft.createDraft(pool, req.user.id, req.body || {}))); } catch (err) { fail(res, err, 'createDraft'); }
});
router.get('/drafts/:draftId', async (req, res) => {
  try { res.json(draftOut(await planDraft.ownedDraft(pool, req.user.id, req.params.draftId))); } catch (err) { fail(res, err, 'getDraft'); }
});
router.put('/drafts/:draftId', async (req, res) => {
  try { res.json(draftOut(await planDraft.updateDraft(pool, req.user.id, req.params.draftId, req.body || {}))); } catch (err) { fail(res, err, 'updateDraft'); }
});
router.delete('/drafts/:draftId', async (req, res) => {
  try { await planDraft.deleteDraft(pool, req.user.id, req.params.draftId); res.json({ ok: true }); } catch (err) { fail(res, err, 'deleteDraft'); }
});
// a file for the brief: the draft must be the caller's before anything is written; then the size, count, quota and type checks
const draftUpload = attachments.createAttachmentUpload((req) => `plan-drafts/${req.user.id}/${Number(req.params.draftId)}`);
router.post('/drafts/:draftId/files', async (req, res, next) => {
  try { req.planDraft = await planDraft.ownedDraft(pool, req.user.id, req.params.draftId); next(); } catch (err) { fail(res, err, 'draftFile'); }
}, (req, res, next) => draftUpload.single('file')(req, res, (err) => (err ? res.status(400).json({ error: err.message === 'File type not accepted' ? 'That kind of file cannot be added. PDF, Word, Excel, PowerPoint, text and pictures can.' : err.message }) : next())), async (req, res) => {
  const fs = require('fs');
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose a file.' });
    try {
      await planDraft.checkFileRoom(pool, req.user.id, req.planDraft, req.file.size);
      await attachments.assertWithinQuota(req.user.id, req.file.size);
      await attachments.rejectIfDisguisedExecutable(req.file.path);
    } catch (err) {
      try { if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); } catch (_) { /* already gone */ }
      if (err instanceof plans.PlanError) throw err;
      return res.status(err.statusCode || 400).json({ error: err.message });
    }
    const att = await attachments.insertAttachment({ userId: req.user.id, entityType: 'plan_draft', entityId: req.planDraft.id, file: req.file });
    const files = [...(req.planDraft.files || []), { attachmentId: att.id, filename: att.filename, sizeBytes: att.sizeBytes, mimeType: att.mimeType, sendToAi: true, status: 'Not read yet: it is read when the AI asks its questions.' }];
    const { rows } = await pool.query('UPDATE plan_drafts SET files = $3, "updatedAt" = NOW() WHERE id = $1 AND "userId" = $2 RETURNING *', [req.planDraft.id, req.user.id, JSON.stringify(files)]);
    res.status(201).json(draftOut(rows[0]));
  } catch (err) { fail(res, err, 'draftFile'); }
});
router.delete('/drafts/:draftId/files/:attachmentId', async (req, res) => {
  const fs = require('fs');
  try {
    const d = await planDraft.ownedDraft(pool, req.user.id, req.params.draftId);
    const aid = Number(req.params.attachmentId);
    const { rows } = await pool.query(`DELETE FROM attachments WHERE id = $1 AND "userId" = $2 AND "entityType" = 'plan_draft' AND "entityId" = $3 RETURNING "storedPath"`, [aid, req.user.id, d.id]);
    if (rows[0]) { try { if (fs.existsSync(rows[0].storedPath)) fs.unlinkSync(rows[0].storedPath); } catch (_) { /* gone */ } }
    const files = (d.files || []).filter((f) => Number(f.attachmentId) !== aid);
    const { rows: out } = await pool.query('UPDATE plan_drafts SET files = $3, "updatedAt" = NOW() WHERE id = $1 AND "userId" = $2 RETURNING *', [d.id, req.user.id, JSON.stringify(files)]);
    res.json(draftOut(out[0]));
  } catch (err) { fail(res, err, 'draftFileDelete'); }
});
router.post('/drafts/:draftId/questions', aiLimiter, async (req, res) => {
  try {
    const d = await planDraft.updateDraft(pool, req.user.id, req.params.draftId, req.body || {});
    res.json(draftOut(await planDraft.askQuestions(pool, req.user.id, d)));
  } catch (err) { fail(res, err, 'draftQuestions'); }
});
// draft the steps; with { note } it redrafts the last proposal with that change (one more AI call, the same rate limit)
router.post('/drafts/:draftId/draft', aiLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const d = await planDraft.updateDraft(pool, req.user.id, req.params.draftId, { answers: body.answers, setup: body.setup });
    res.json(draftOut(await planDraft.draftSteps(pool, req.user.id, d, { note: body.note || '' })));
  } catch (err) { fail(res, err, 'draftSteps'); }
});
router.post('/drafts/:draftId/preview', async (req, res) => {
  try { res.json(await planDraft.previewReviewed(pool, req.user.id, req.params.draftId, req.body || {})); } catch (err) { fail(res, err, 'draftPreview'); }
});
router.post('/drafts/:draftId/create', async (req, res) => {
  try { res.status(201).json(await planDraft.createFromDraft(pool, req.user.id, req.params.draftId, req.body || {})); } catch (err) { fail(res, err, 'draftCreate'); }
});

// Templates (named, so before /:id). See plans.previewFromTemplate / createFromTemplate.
const publicPreview = (p) => { const { _moved, _deps, ...out } = p; return out; }; // eslint-disable-line no-unused-vars
router.post('/from-template/preview', needTemplates, async (req, res) => {
  try { res.json(publicPreview(await plans.previewFromTemplate(pool, req.user.id, req.body || {}))); } catch (err) { fail(res, err, 'previewFromTemplate'); }
});
router.post('/from-template', needTemplates, async (req, res) => {
  try { res.status(201).json(await plans.createFromTemplate(pool, req.user.id, req.body || {})); } catch (err) { fail(res, err, 'createFromTemplate'); }
});

router.post('/from-note/preview', async (req, res) => {
  try { res.json(await plans.previewFromNote(pool, req.user.id, req.body || {})); } catch (err) { fail(res, err, 'previewFromNote'); }
});

router.post('/from-note/estimate', aiLimiter, async (req, res) => {
  try {
    const b = req.body || {};
    const note = await plans.ownedNote(pool, req.user.id, b.noteId);
    res.json(await planEstimate.askEstimateForNote(req.user.id, { note, order: b.order, title: b.title }));
  } catch (err) {
    if (err instanceof plans.PlanError) return fail(res, err, 'estimateFromNote');
    getLogger().error({ err }, '[plans] note estimate model');
    return res.status(502).json({ error: 'The AI could not be reached just now. Try again in a minute, or type the lengths yourself.' });
  }
});

router.post('/from-note', async (req, res) => {
  try { res.status(201).json(await plans.createFromNote(pool, req.user.id, req.body || {})); } catch (err) { fail(res, err, 'createFromNote'); }
});

router.post('/from-diagram', async (req, res) => {
  try { res.status(201).json(await plans.createFromDiagram(pool, req.user.id, req.body || {})); } catch (err) { fail(res, err, 'createFromDiagram'); }
});

router.post('/', async (req, res) => {
  try {
    if ((req.body || {}).isTemplate === true && !(await templatesOn(pool))) return res.status(404).json({ error: OFF });
    res.status(201).json(await plans.create(pool, req.user.id, req.body || {})); } catch (err) { fail(res, err, 'create'); }
});

router.get('/:id', async (req, res) => {
  try {
    const [out, templatesEnabled] = await Promise.all([plans.get(pool, req.user.id, req.params.id), templatesOn(pool)]);
    if (out.plan.isTemplate && !templatesEnabled) return res.status(404).json({ error: 'That plan was not found.' });
    res.json({ ...out, templatesEnabled });
  } catch (err) { fail(res, err, 'get'); }
});

router.put('/:id', async (req, res) => {
  try { res.json(await plans.update(pool, req.user.id, req.params.id, req.body || {})); } catch (err) { fail(res, err, 'update'); }
});

router.delete('/:id', async (req, res) => {
  const bin = require('../services/recycleBin');
  require('../services/recycleBin/adapters');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const plan = await plans.ownedPlan(db, req.user.id, req.params.id, { lock: true });
    const { steps, deps } = await plans.loadSteps(db, req.user.id, plan.id);
    const { rows: links } = await db.query('SELECT id, "stepId", kind, "refId", label FROM plan_links WHERE "planId" = $1 AND "userId" = $2', [plan.id, req.user.id]);
    const binId = await bin.moveToBin(db, {
      userId: req.user.id, type: BIN_TYPE, id: plan.id, title: plan.title,
      detail: `${steps.length} step${steps.length === 1 ? '' : 's'}`, payload: { plan, steps, deps, links },
    });
    await db.query('DELETE FROM plans WHERE id = $1 AND "userId" = $2', [plan.id, req.user.id]); // steps, dependencies and links go with it
    await db.query('COMMIT');
    await plans.syncProject(pool, req.user.id, plan.clientProjectId); // its project's dates no longer include it
    res.json({ ok: true, binId });
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    if (err && err.code === 'TOO_LARGE') return res.status(413).json({ error: 'This plan is too big to keep in the recycle bin, so it was not deleted.' });
    fail(res, err, 'delete');
  } finally { db.release(); }
});

router.post('/:id/send-to-tasks', async (req, res) => {
  try { res.status(201).json(await planTasks.sendToTasks(pool, req.user.id, req.params.id, req.body || {})); } catch (err) { fail(res, err, 'sendToTasks'); }
});

router.post('/:id/steps', async (req, res) => {
  try { res.status(201).json({ step: await plans.addStepWithDeps(pool, req.user.id, req.params.id, req.body || {}) }); } catch (err) { fail(res, err, 'addStep'); }
});

// Join steps into one (named, so before /:stepId). See plans.joinSteps.
router.post('/:id/steps/join', async (req, res) => {
  try { res.json(await plans.joinSteps(pool, req.user.id, req.params.id, req.body || {})); } catch (err) { fail(res, err, 'joinSteps'); }
});

router.post('/:id/save-as-template', needTemplates, async (req, res) => {
  try { res.status(201).json(await plans.saveAsTemplate(pool, req.user.id, req.params.id, req.body || {})); } catch (err) { fail(res, err, 'saveAsTemplate'); }
});

router.post('/:id/steps/:stepId/move', async (req, res) => {
  try { res.json(await plans.moveStep(pool, req.user.id, req.params.id, req.params.stepId, req.body || {})); } catch (err) { fail(res, err, 'moveStep'); }
});

router.post('/:id/steps/:stepId/split', async (req, res) => {
  try { res.json(await plans.splitStep(pool, req.user.id, req.params.id, req.params.stepId, req.body || {})); } catch (err) { fail(res, err, 'splitStep'); }
});

// Undo a step delete within a few seconds (the copy is kept in server memory, see plans.restoreStep). Named, so before /:stepId.
router.post('/:id/steps/restore', async (req, res) => {
  try { res.json(await plans.restoreStep(pool, req.user.id, req.params.id, (req.body || {}).undoToken)); } catch (err) { fail(res, err, 'restoreStep'); }
});

router.put('/:id/steps/:stepId', async (req, res) => {
  try { res.json({ step: await plans.updateStep(pool, req.user.id, req.params.id, req.params.stepId, req.body || {}) }); } catch (err) { fail(res, err, 'updateStep'); }
});

router.delete('/:id/steps/:stepId', async (req, res) => {
  try { const undoToken = await plans.deleteStep(pool, req.user.id, req.params.id, req.params.stepId); res.json({ ok: true, undoToken }); } catch (err) { fail(res, err, 'deleteStep'); }
});

router.post('/:id/steps/:stepId/deps', async (req, res) => {
  try {
    await plans.addDependency(pool, req.user.id, req.params.id, req.params.stepId, (req.body || {}).blockedByStepId, (req.body || {}).lagDays);
    res.status(201).json({ ok: true });
  } catch (err) { fail(res, err, 'addDependency'); }
});

router.put('/:id/steps/:stepId/deps/:blockedByStepId', async (req, res) => {
  try {
    await plans.setDependencyLag(pool, req.user.id, req.params.id, req.params.stepId, req.params.blockedByStepId, (req.body || {}).lagDays);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'setDependencyLag'); }
});

router.delete('/:id/steps/:stepId/deps/:blockedByStepId', async (req, res) => {
  try {
    await plans.removeDependency(pool, req.user.id, req.params.id, req.params.stepId, req.params.blockedByStepId);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'removeDependency'); }
});

module.exports = router;
