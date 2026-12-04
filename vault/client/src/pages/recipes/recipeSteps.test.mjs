import assert from 'node:assert/strict';
import { stepText, guessAction, guessMinutes, guessHeat, guessUses, ingredientInStep, buildPlayerSteps, formatClock } from './recipeSteps.mjs';

assert.equal(stepText('Step 2: Chop the onion.'), 'Chop the onion.');
assert.equal(stepText('3. Boil water'), 'Boil water');
assert.equal(stepText('2 eggs, beaten, go in last'), '2 eggs, beaten, go in last', 'a leading quantity is not a step number');
assert.equal(stepText({ text: 'Stir' }), 'Stir');
assert.equal(stepText(null), '');

assert.equal(guessAction('Finely chop the onion and garlic.'), 'prep');
assert.equal(guessAction('Heat oil in a pan and fry the onion, then set aside.'), 'fry');
assert.equal(guessAction('Preheat the oven to 200°C.'), 'bake');
assert.equal(guessAction('Stir in the cream and simmer for 5 minutes.'), 'boil');
assert.equal(guessAction('Whisk the eggs with the milk.'), 'mix');
assert.equal(guessAction('Let it rest for 10 minutes.'), 'rest');
assert.equal(guessAction('Garnish with parsley and serve.'), 'serve');
assert.equal(guessAction('Enjoy.'), 'other');

assert.equal(guessMinutes('Simmer for 10-12 minutes'), 12);
assert.equal(guessMinutes('Cook 5 mins'), 5);
assert.equal(guessMinutes('Bake for 1.5 hours'), 90);
assert.equal(guessMinutes('Chop the onion'), null);

assert.equal(guessHeat('Sear over high heat', 'fry'), 'high');
assert.equal(guessHeat('Simmer gently', 'boil'), 'low');
assert.equal(guessHeat('Fry the onion', 'fry'), 'medium');
assert.equal(guessHeat('Chop', 'prep'), 'none');

const ingredients = [{ item: 'canned tuna' }, { item: 'mushrooms' }, { item: 'pasta' }, { item: 'milk' }];
assert.deepEqual(guessUses('Add the tuna and mushroom to the pan.', ingredients), ['canned tuna', 'mushrooms']);
assert.deepEqual(guessUses('Boil water.', ingredients), []);

assert.ok(ingredientInStep('canned tuna', ['tuna']));
assert.ok(ingredientInStep('tuna', ['canned tuna']));
assert.ok(!ingredientInStep('milk', ['tuna']));
assert.ok(!ingredientInStep('', ['tuna']));

// AI details win where valid; anything odd falls back to the guess from the words.
const built = buildPlayerSteps(
  ['Step 1: Chop the mushrooms.', 'Simmer the pasta for 10 minutes.', '  '],
  [{ action: 'prep', uses: ['mushrooms'], minutes: null, heat: 'none' }, { action: 'explode', minutes: 'soon', heat: 'volcanic' }],
  ingredients,
);
assert.equal(built.length, 2, 'blank steps are dropped');
assert.deepEqual(built[0], { text: 'Chop the mushrooms.', action: 'prep', minutes: null, heat: 'none', uses: ['mushrooms'] });
assert.deepEqual(built[1], { text: 'Simmer the pasta for 10 minutes.', action: 'boil', minutes: 10, heat: 'medium', uses: ['pasta'] });
assert.deepEqual(buildPlayerSteps(undefined, undefined), []);

assert.equal(formatClock(0), '0:00');
assert.equal(formatClock(65), '1:05');
assert.equal(formatClock(3725), '1:02:05');

console.log('recipeSteps tests passed');
