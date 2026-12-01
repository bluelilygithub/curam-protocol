// node client/src/pages/aiVisibility/compareRuns.test.mjs
import assert from 'node:assert/strict';
import { compareRuns, urlKey } from './compareRuns.mjs';

assert.equal(urlKey('https://www.Example.com/shop/'), urlKey('http://example.com/shop'));
assert.notEqual(urlKey('https://example.com/a'), urlKey('https://example.com/b'));

const areas = [{ key: 'technical', label: 'Technical' }, { key: 'accuracy', label: 'Facts' }, { key: 'schema', label: 'Schema' }];
const before = {
  id: 1, score: 60,
  report: {
    scores: { technical: 70, accuracy: null, schema: 40 },
    queries: [
      { query: 'Best wine fridge?', rank: 5, search: {}, assistants: [{ id: 'claude', label: 'Claude', score: 0, named: false, cited: false }, { id: 'gemini', label: 'Gemini', score: null, error: 'timeout' }] },
      { query: 'Old question', rank: 0, search: {}, assistants: [] },
    ],
    suggestions: [{ title: 'Add a meta description' }, { title: 'Add Product schema' }],
  },
};
const after = {
  id: 2, score: 72,
  report: {
    scores: { technical: 90, accuracy: null, schema: 40 },
    queries: [
      { query: 'best wine fridge? ', rank: 2, search: {}, assistants: [{ id: 'claude', label: 'Claude', score: 100, named: true, cited: true }, { id: 'gemini', label: 'Gemini', score: 50, named: true, cited: false }] },
      { query: 'New question', search: { error: 'quota' }, assistants: [] },
    ],
    suggestions: [{ title: 'Add Product schema' }, { title: 'Unblock GPTBot' }],
  },
};

const c = compareRuns(before, after, areas);
assert.equal(c.scoreDelta, 12);
assert.deepEqual(c.areas.map((a) => a.key), ['technical', 'schema'], 'an area unmeasured in both runs is left out');
assert.equal(c.questions[0].inBefore, true, 'questions match ignoring case and spaces');
assert.equal(c.questions[0].rankBefore, 5);
assert.equal(c.questions[0].rankAfter, 2);
assert.deepEqual(c.questions[0].assistants[0], { id: 'claude', label: 'Claude', before: { named: false, cited: false }, after: { named: true, cited: true } });
assert.equal(c.questions[0].assistants[1].before, null, 'an errored answer has no verdict');
assert.equal(c.questions[1].inBefore, false);
assert.equal(c.questions[1].rankAfter, null, 'a failed search is unmeasured, not "not found"');
assert.deepEqual(c.droppedQuestions, ['Old question']);
assert.deepEqual(c.fixed.map((s) => s.title), ['Add a meta description']);
assert.deepEqual(c.added.map((s) => s.title), ['Unblock GPTBot']);

console.log('compareRuns: ok');
