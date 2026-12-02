'use strict';
// node server/services/imageWorkflow/imageWorkflow.test.js — Vault's image features following the genai-image-workflow skill
// (docs/image-workflow.md). The database and the model are stand-ins; nothing touches the network.

const assert = require('assert');
const path = require('path');

// a stand-in pool: skills rows for user 1 (the synced skill), none for user 2, a Brand Kit for user 3
const SKILL_FILES = {
  'SKILL.md': '---\nname: genai-image-workflow\ndescription: d\n---\nprocess',
  'default-house-style.md': '# Default house style\n\n## Medium and style\n\nclean editorial illustration\n\n## Palette\n\n| Primary | #112233 | |\n| Accent | [FILL IN #______] | |\n\n## Lighting\n\n[FILL IN: soft light]\n\n## Banned clichés\n\n- robots\n- handshakes\n- [FILL IN: add your own]\n',
  'review-checklist.md': '## 3. What needs fixing?\n\n- [ ] Subject wrong (wrong object)\n- [ ] Background distracting\n',
  'edit-templates.md': '## Background distracting\n\n"Replace the background with {new background}. Keep the subject, pose, lighting, composition and colour grade exactly the same."\n\n## Preserve clause (for any other edit)\n\nEnd every instruction with: "Keep everything else the same: subject, composition, lighting, colours."\n',
  'intakes/blog-banner.md': '# Intake: blog banner\n## 1. Takeaway\n"The core message is: {takeaway}"\n',
  'intakes/inline-article.md': '# Intake: inline\n## 1. Which section\n',
};
const pool = {
  async query(sql, params) {
    if (/FROM skills/.test(sql)) return { rows: params[0] === 1 ? Object.entries(SKILL_FILES).map(([k, content]) => ({ path: `skills/genai-image-workflow/${k}`, content })) : [] };
    if (/FROM users/.test(sql)) return { rows: [{ id: 99 }] };
    if (/FROM settings/.test(sql)) return { rows: params[0] === 3 ? [{ value: JSON.stringify({ colors: ['#AA0000', '#00aa00'] }) }] : [] };
    throw new Error(`unexpected query ${sql}`);
  },
};
require.cache[path.join(__dirname, '..', '..', 'db.js')] = { exports: { pool } };
const wf = require('./index');
const article = require('./article');

(async () => {
  // which copy of the skill is used
  let sk = await wf.loadSkill(1);
  assert.strictEqual(sk.source, 'synced');
  sk = await wf.loadSkill(2); // no own copy, the owner (99) has none either -> the copy shipped with Vault
  assert.strictEqual(sk.source, 'copy');
  assert.ok(sk.files['SKILL.md'] && sk.files['intakes/blog-banner.md'] && sk.files['edit-templates.md'], 'the shipped copy has the whole skill');

  // reading the skill
  const files = (await wf.loadSkill(1)).files;
  assert.deepStrictEqual(wf.bannedList(files['default-house-style.md']), ['robots', 'handshakes'], 'placeholders dropped');
  assert.deepStrictEqual(wf.paletteHex(files['default-house-style.md']), ['#112233']);
  assert.deepStrictEqual(wf.checklist(files), [{ item: 'Subject wrong', hint: 'wrong object' }, { item: 'Background distracting', hint: '' }]);
  assert.match(wf.template(files, 'Background distracting'), /Replace the background with \{new background\}/);
  assert.strictEqual(wf.preserveClause(files), 'Keep everything else the same: subject, composition, lighting, colours.');

  // style source: house style only (with what is still to fill in), or Brand Kit colours as the project style
  let st = await wf.resolveStyle(1);
  assert.match(st.sourceLabel, /house style/); assert.ok(st.placeholders >= 2);
  assert.match(st.words, /clean editorial illustration/); assert.match(st.words, /#112233/); assert.doesNotMatch(st.words, /FILL IN/);
  wf.clearCache();
  st = await wf.resolveStyle(3); // user 3 has a Brand Kit; its skill comes from the shipped copy
  assert.match(st.sourceLabel, /Brand Kit/); assert.deepStrictEqual(st.palette, ['#aa0000', '#00aa00']);
  assert.match(await wf.applyStyle(3, 'a cat'), /^a cat\. Style: .*#aa0000/);
  wf.clearCache();
  assert.strictEqual(await wf.applyStyle(2, 'a cat'), 'a cat', 'placeholders only and no Brand Kit: the prompt is left alone');

  // the interview: the skill's intakes go to the model; the reply is cleaned
  const ARTICLE = 'Composting at home turns kitchen scraps into soil. '.repeat(6);
  let seen = [];
  const deps = (replies) => ({
    getModelsForUser: async () => ({ light: 'light-model' }),
    callModel: async (model, prompt) => { seen.push(prompt); return { text: replies.shift(), model }; },
    logUsage: () => {},
  });
  const ivReply = JSON.stringify({ takeaway: 'Scraps become soil', groups: [
    { intake: 'blog-banner', title: 'Banner', questions: [{ id: 'takeaway', question: 'Core message?', options: [], suggested: ['Scraps become soil'] }, { id: 'mood', question: 'Mood?', options: ['calm', 'urgent'], multi: true, suggested: ['calm'] }] },
    { intake: 'made-up', title: 'x', questions: [{ id: 'a', question: 'b' }] },
  ] });
  const iv = await article.interview(1, { text: ARTICLE, wants: { featured: true, inline: 1 } }, deps([ivReply]));
  assert.match(seen[0], /<intake name="blog-banner" for="featured">/); assert.match(seen[0], /<intake name="inline-article"/);
  assert.match(seen[0], /all questions in one round/);
  assert.deepStrictEqual(iv.groups.map((g) => g.intake), ['blog-banner'], 'an intake that was not asked for is dropped');
  assert.strictEqual(iv.groups[0].questions[1].multi, true);
  assert.match(iv.skillSource, /synced/);
  await assert.rejects(article.interview(1, { text: 'short', wants: { featured: true } }, deps([ivReply])), (e) => e.status === 400);

  // the briefs: style, banned clichés and answers go in; a rewrite replaces the whole brief
  seen = [];
  const briefReply = JSON.stringify({ images: [{ kind: 'featured', brief: { subject: 'compost bin', concept: 'metaphor', textSpace: 'left third', avoid: 'robots' }, prompt: 'A wooden compost bin in a garden', alt: 'A compost bin', filename: 'compost bin', style: 'photo' }] });
  const answers = [{ intake: 'blog-banner', question: 'Mood?', answer: 'calm' }];
  const br = await article.writeBriefs(1, { text: ARTICLE, wants: { featured: true }, answers }, deps([briefReply]));
  assert.match(seen[0], /Banned clichés: robots; handshakes/); assert.match(seen[0], /Mood\? => calm/); assert.match(seen[0], /Do not list the avoid items/);
  assert.strictEqual(br.images[0].brief.textSpace, 'left third'); assert.strictEqual(br.images[0].description, 'A wooden compost bin in a garden');
  assert.strictEqual(br.images[0].filename, 'compost-bin');
  seen = [];
  await article.writeBriefs(1, { text: ARTICLE, wants: { featured: true }, answers, rewrite: { note: 'too literal', previous: 'a bin' } }, deps([briefReply]));
  assert.match(seen[0], /REJECTED the previous concept: "too literal"/); assert.match(seen[0], /do not patch/);
  await assert.rejects(article.writeBriefs(1, { text: ARTICLE, wants: { featured: true }, answers: [] }, deps([briefReply])), (e) => e.status === 400);

  // non-interactive mode: suggested answers used and returned as assumptions
  const ni = await article.planNonInteractive(1, { text: ARTICLE, wants: { featured: true } }, deps([ivReply, briefReply]));
  assert.ok(ni.assumptions.length >= 2 && ni.assumptions.every((a) => a.assumed));
  assert.strictEqual(ni.images.length, 1);

  // one change from the template, always ending with the preserve clause
  seen = [];
  let ed = await article.editInstruction(1, { item: 'Background distracting', detail: 'a plain sky' }, deps([JSON.stringify({ instruction: 'Replace the background with a plain blue sky. Keep the subject, pose, lighting, composition and colour grade exactly the same.' })]));
  assert.match(seen[0], /Replace the background with \{new background\}/); assert.match(ed.instruction, /plain blue sky/);
  ed = await article.editInstruction(1, { item: 'Background distracting', detail: 'sky' }, deps([JSON.stringify({ instruction: 'Make the sky plain' })]));
  assert.match(ed.instruction, /Keep everything else the same/, 'a reply that lost the preserve clause gets it back');
  ed = await article.editInstruction(1, { item: 'Something else', detail: 'make the cat orange' }, deps([]));
  assert.strictEqual(ed.instruction, 'make the cat orange. Keep everything else the same: subject, composition, lighting, colours.');
  await assert.rejects(article.editInstruction(1, { item: 'Something else', detail: '' }, deps([])), (e) => e.status === 400);

  // the change route's prompt: the skill's preserve clause, or the instruction as it is when already worded from a template
  const { buildEditPrompt } = require('../../routes/graphics/change');
  assert.match(buildEditPrompt('make it red', 'Keep X.'), /^Edit this picture: make it red\nKeep X\.\nNo captions/);
  assert.strictEqual(buildEditPrompt('Exact. Keep Y.', 'Keep X.', true), 'Exact. Keep Y.\nNo captions, no lettering, no watermark.');

  // see and edit the prompt: every AI answer returns the exact text sent; an edited prompt is sent exactly as written
  seen = [];
  const iv2 = await article.interview(1, { text: ARTICLE, wants: { featured: true } }, deps([ivReply]));
  assert.strictEqual(iv2.prompt, seen[0], 'the prompt shown is the prompt sent');
  assert.strictEqual(iv2.system, article.SYSTEM); assert.strictEqual(iv2.edited, false);
  seen = [];
  const mine = 'MY OWN PROMPT: ask about colour only. Reply as JSON {"groups":[...]}';
  const iv3 = await article.interview(1, { text: ARTICLE, wants: { featured: true }, prompt: mine }, deps([ivReply]));
  assert.strictEqual(seen[0], mine); assert.strictEqual(iv3.edited, true); assert.strictEqual(iv3.prompt, mine);
  await assert.rejects(article.interview(1, { text: ARTICLE, wants: { featured: true }, prompt: mine }, deps(['not json'])), (e) => e.status === 502 && /edited prompt/.test(e.message));
  seen = [];
  const br2 = await article.writeBriefs(1, { text: ARTICLE, wants: { featured: true }, answers, prompt: 'BRIEF PROMPT' }, deps([briefReply]));
  assert.strictEqual(seen[0], 'BRIEF PROMPT'); assert.strictEqual(br2.prompt, 'BRIEF PROMPT');
  seen = [];
  const ed2 = await article.editInstruction(1, { item: 'Background distracting', detail: 'sky', prompt: 'WORD IT MY WAY' }, deps([JSON.stringify({ instruction: 'Plain sky. Keep everything else the same.' })]));
  assert.strictEqual(seen[0], 'WORD IT MY WAY'); assert.strictEqual(ed2.prompt, 'WORD IT MY WAY');
  assert.strictEqual((await article.editInstruction(1, { item: 'Something else', detail: 'x' }, deps([]))).prompt, null, 'no AI call, no prompt');
  assert.strictEqual(article.chosenPrompt('built', '   '), 'built', 'a blank edit falls back to the built prompt');
  assert.strictEqual(article.chosenPrompt('built', 'x'.repeat(70000)).length, article.PROMPT_MAX);

  console.log('imageWorkflow.test.js: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
