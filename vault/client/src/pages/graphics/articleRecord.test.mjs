// node client/src/pages/graphics/articleRecord.test.mjs — the Article images delivery record and the interview's answers.
import assert from 'assert';
import { recordMarkdown, answersFrom, initialPicks } from './articleRecord.mjs';

const groups = [{ intake: 'blog-banner', questions: [
  { id: 'takeaway', question: 'Core message?', options: [], suggested: ['Scraps become soil'] },
  { id: 'mood', question: 'Mood?', options: ['calm', 'urgent', 'playful'], multi: true, suggested: ['calm'] },
  { id: 'people', question: 'People?', options: ['None', 'Hands only'], suggested: ['nobody at all'] },
] }];

const picks = initialPicks(groups);
assert.deepStrictEqual(picks['blog-banner:mood'], { choices: ['calm'], other: '', touched: false });
assert.deepStrictEqual(picks['blog-banner:takeaway'], { choices: [], other: 'Scraps become soil', touched: false });
assert.deepStrictEqual(picks['blog-banner:people'], { choices: [], other: 'nobody at all', touched: false }, 'a suggestion outside the options goes in Other');

let answers = answersFrom(groups, picks);
assert.deepStrictEqual(answers.map((a) => a.answer), ['Scraps become soil', 'calm', 'nobody at all']);
picks['blog-banner:mood'] = { choices: ['calm', 'playful'], other: '', touched: true };
answers = answersFrom(groups, picks);
assert.strictEqual(answers[1].answer, 'calm + playful');
assert.strictEqual(answers[1].assumed, false);

const md = recordMarkdown({
  title: 'Composting', styleSource: 'house style', skillSource: 'your genai-image-workflow skill', answers: [{ question: 'Mood?', answer: 'calm', assumed: true }],
  image: {
    kind: 'featured', brief: { subject: 'compost bin', textSpace: 'left third' }, filename: 'compost-bin', alt: 'A compost bin', current: 1,
    locked: { prompt: 'A bin', seed: 42, model: 'fal-ai/flux/dev' }, result: { width: 1200, height: 675 },
    versions: [{ v: 1, from: 0, instruction: 'Replace the background | with sky', model: 'kontext', kept: true }, { v: 2, from: 1, instruction: 'x', kept: false }],
  },
  now: new Date('2026-12-02T03:04:05Z'),
});
assert.match(md, /^# Delivery record: Featured image for "Composting"/);
assert.match(md, /\*\*Style source:\*\* house style/);
assert.match(md, /Mood\? \*\*calm\*\* _\(assumed: nobody was asked\)_/);
assert.match(md, /\*\*Text space:\*\* left third/);
assert.match(md, /\*\*Seed:\*\* 42/);
assert.match(md, /\| v1 \| v0 \| Replace the background \/ with sky \| kontext \| yes \|/);
assert.match(md, /\| v2 \| v1 \| x \|  \| reverted \|/);
assert.match(md, /\*\*Version:\*\* v1/);
console.log('articleRecord.test.mjs: all passed');
