// Turns a recipe's steps into what the step player shows: the step's words, the kind of action (which scene to draw), the
// ingredients it uses, its minutes and heat. New recipes carry `stepDetails` from the AI; older saved ones only have text,
// so everything is also worked out from the words, and anything odd the AI sends is replaced by that guess.

export const STEP_ACTIONS = ['prep', 'mix', 'boil', 'fry', 'bake', 'rest', 'serve', 'other'];

export const ACTION_LABELS = {
  prep: 'Prep',
  mix: 'Mix',
  boil: 'Boil / simmer',
  fry: 'Pan',
  bake: 'Oven',
  rest: 'Rest',
  serve: 'Serve',
  other: 'Cook',
};

const HEATS = ['none', 'low', 'medium', 'high'];

// Checked in this order, so "fry the onion, then set aside" is a pan step, not a rest step.
const ACTION_WORDS = [
  ['bake', /\b(bake|baking|roast|oven|grill|broil)/i],
  ['fry', /\b(fry|fried|frying|saut[eé]|sear|brown|pan|wok|toast)/i],
  ['boil', /\b(boil|simmer|blanch|poach|steam|cook the (?:pasta|rice|noodles))/i],
  ['serve', /\b(serve|plate|garnish)/i],
  ['rest', /\b(rest|cool|chill|marinate|refrigerat|set aside|stand for)/i],
  ['mix', /\b(mix|stir|whisk|combine|toss|fold|beat|blend|season)/i],
  ['prep', /\b(chop|slice|dice|mince|cut|peel|grate|trim|rinse|drain|wash|crush|pat dry)/i],
];

// Words that say nothing about which ingredient a step uses.
const VAGUE_WORDS = new Set([
  'fresh', 'freshly', 'chopped', 'sliced', 'diced', 'minced', 'large', 'small', 'medium', 'canned', 'tinned', 'dried', 'ground',
  'cooked', 'leftover', 'leftovers', 'whole', 'finely', 'roughly', 'about', 'extra', 'virgin', 'optional', 'taste', 'plus',
  'cups', 'tablespoons', 'teaspoons', 'grams', 'pinch', 'handful', 'bunch', 'cloves', 'clove', 'pieces', 'sauce', 'juice',
]);

export function stepText(step) {
  const raw = typeof step === 'string' ? step : step?.text;
  return String(raw || '').replace(/^\s*(?:step\s*)?\d+\s*[.):-]\s*/i, '').trim();
}

export function guessAction(text) {
  const hit = ACTION_WORDS.find(([, re]) => re.test(text));
  return hit ? hit[0] : 'other';
}

export function guessMinutes(text) {
  const hours = text.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)?\s*(\d+(?:\.\d+)?)?\s*(?:hours?|hrs?)\b/i);
  if (hours) return Math.round(Number(hours[2] || hours[1]) * 60);
  const mins = text.match(/(\d+)\s*(?:-|–|to)?\s*(\d+)?\s*(?:minutes?|mins?)\b/i);
  return mins ? Number(mins[2] || mins[1]) : null;
}

export function guessHeat(text, action) {
  if (/\b(high heat|medium-high|on high|hot pan|smoking)/i.test(text)) return 'high';
  if (/\b(low heat|gentle|gently|medium-low|on low)/i.test(text)) return 'low';
  if (/\bmedium\b/i.test(text)) return 'medium';
  return action === 'fry' || action === 'boil' ? 'medium' : 'none';
}

function ingredientWords(item) {
  return String(item || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !VAGUE_WORDS.has(w));
}

export function guessUses(text, ingredients = []) {
  const lower = text.toLowerCase();
  return ingredients
    .map((ing) => String(ing?.item || '').trim())
    .filter((item) => item && ingredientWords(item).some((w) => lower.includes(w.replace(/(es|s)$/, ''))));
}

/** Does this ingredient line belong to a step's `uses` list? Either name may be the longer one ("tuna" vs "canned tuna"). */
export function ingredientInStep(item, uses = []) {
  const a = String(item || '').toLowerCase().trim();
  if (!a) return false;
  return uses.some((u) => {
    const b = String(u || '').toLowerCase().trim();
    return b && (a.includes(b) || b.includes(a));
  });
}

export function buildPlayerSteps(steps, stepDetails, ingredients = []) {
  const details = Array.isArray(stepDetails) ? stepDetails : [];
  return (Array.isArray(steps) ? steps : [])
    .map((step, i) => {
      const text = stepText(step);
      const d = details[i] && typeof details[i] === 'object' ? details[i] : {};
      const action = STEP_ACTIONS.includes(d.action) ? d.action : guessAction(text);
      const mins = Number(d.minutes);
      const uses = Array.isArray(d.uses) ? d.uses.map((u) => String(u).trim()).filter(Boolean).slice(0, 8) : [];
      return {
        text,
        action,
        minutes: mins > 0 && mins <= 600 ? Math.round(mins) : guessMinutes(text),
        heat: HEATS.includes(d.heat) ? d.heat : guessHeat(text, action),
        uses: uses.length ? uses : guessUses(text, ingredients),
      };
    })
    .filter((s) => s.text);
}

export function formatClock(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
