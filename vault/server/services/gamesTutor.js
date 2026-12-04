'use strict';

// The Games guide (the round button on Vault's /games page): a person says what they want ("a quick word game", "how do I undo in 2048",
// "can I play my partner") and the guide points at the right game and its controls, or says plainly that Games does not do it. It only knows
// what is written here and never sees a game or a score. Built on guideCore.js; the ids are the page's own, listed in
// client/src/pages/games/gamesTools.mjs (a test keeps the two in step). See docs/guide-chat.md and docs/games.md.

const { createGuide, REPLY_FORMAT, VERDICT_HELP } = require('./guideCore');

const CATALOG = [
  { id: 'home', label: 'All games', group: 'All games',
    does: 'The front page of Games: one card per game. Tap a card to open it. Every game has a back arrow to return here, How to play (the ? button), Stats (games played, wins, streak, best streak and a best score) and New game.',
    notes: 'Games in progress, settings and stats are saved to the person\'s Vault account a moment after each move, so a game started on the phone carries on on the PC. If the same game is open on two devices at once, the last one to save wins.' },
  { id: 'five-letters', label: 'Five Letters', group: 'Word games',
    does: 'Guess a hidden five-letter word in six tries. After each guess the letters turn green (right letter, right spot), yellow (in the word, wrong spot) or grey (not in the word). Type on a keyboard or tap the on-screen keyboard, which shows what is known about each letter. Daily gives the same word to everyone on the same date; Practice gives unlimited random words.',
    notes: 'Only real words are accepted as guesses. There is one daily word per day. Stats show the fewest guesses as the best score.' },
  { id: 'letter-grid', label: 'Letter Grid', group: 'Word games',
    does: 'A 4×4 grid of letter dice and a 3-minute timer. Find words by dragging across touching letters (diagonals count), tapping them one by one and tapping the last letter again, or typing the word and pressing Enter. Words need 3 or more letters and each tile is used once per word. Longer words score more. When time is up it lists the words you missed.',
    notes: 'Qu is one tile and counts as two letters. Scoring 20 or more counts as a win. The timer keeps running if you leave the page.' },
  { id: 'groups', label: 'Groups', group: 'Word games',
    does: 'Sixteen words that belong in four hidden groups of four. Select four words and press Submit. Shuffle mixes the words up; Deselect clears your choice. Four mistakes are allowed, and One away means three of the four belong together. Solved groups are coloured by difficulty, from yellow (easiest) to purple (trickiest).',
    notes: 'There are 33 hand-written puzzles; New game moves to the next one. Stats show the fewest mistakes as the best score.' },
  { id: 'word-hive', label: 'Word Hive', group: 'Word games',
    does: 'Seven letters in a honeycomb. Make words of 4 or more letters that always use the centre letter; letters can be used more than once. A pangram uses all seven letters and earns 7 bonus points. A bar shows your rank from Beginner to Genius, and the found words are listed below. Tap the letters or type, then Enter; Shuffle moves the outer letters; Delete removes the last letter.',
    notes: 'Each New game makes a fresh puzzle with 20 to 60 answers from common words. Reaching Genius counts as a win.' },
  { id: 'four-in-a-row', label: 'Four in a Row', group: 'Board and number games',
    does: 'A 7-column board. Drop discs in turn; the first to line up four across, down or diagonally wins and the winning line is highlighted. Choose 2 players (on the same device) or the computer on Easy, Medium or Hard. Tap a column, or use the arrow keys and Enter, or press 1 to 7.',
    notes: 'You always play first against the computer. Stats count games against the computer only.' },
  { id: '2048', label: '2048', group: 'Board and number games',
    does: 'A 4×4 grid of numbered tiles. Swipe on a phone, or use the arrow keys or W A S D, to slide every tile; two equal tiles merge into their sum. Reach the 2048 tile to win, then Keep going if you like. Undo takes back your last move.',
    notes: 'Undo works once per move (it cannot go back two moves). The best score is the highest score reached.' },
  { id: 'dots-and-boxes', label: 'Dots and Boxes', group: 'Board and number games',
    does: 'Take turns drawing a line between two neighbouring dots. Drawing the fourth side of a box claims it and gives you another turn. Most boxes when every line is drawn wins. Choose vs Computer or 2 players, and the board size (4×4 to 7×7 dots). Tap inside a box next to the side you want and the nearest free line is drawn; with a mouse the line is shown before you click. On a keyboard, Tab to a line and press Enter.',
    notes: 'The computer takes any box it can and avoids drawing the third side of a box. A tap always draws a line, so tap close to the side you mean. Stats count games against the computer only.' },
];

const RULES = [
  'Each game has the same four buttons at the top: back to All games, How to play (?), Stats and New game.',
  'Progress, settings and stats are saved to the person\'s account by themselves; there is no Save button. They are shared between the person\'s phone and PC.',
  'Two-player games are on the same device, taking turns. There is no online play against other people.',
  'Word games use Australian spelling.',
  'The Open buttons in this chat only switch to a tool (a game or the front page); they never play a move, start a new game or change a score.',
];

const NOT_POSSIBLE = [
  'Playing against other people online, or sharing a game with someone else.',
  'Leaderboards or comparing scores with other people.',
  'Hints, or revealing the answer before a game ends (Five Letters shows the word when you run out of guesses; Groups shows the groups when you run out of mistakes; Letter Grid lists missed words at the end).',
  'Making your own Groups puzzles inside the page (new puzzles are added to a file by whoever maintains Vault).',
  'Choosing which daily Five Letters word you get, or playing an earlier day\'s word.',
  'Resetting stats from the page.',
  'Games other than the seven listed.',
];

const SYSTEM = `You are the guide to Games in Vault for one person who plays puzzle games on their phone and PC. They say, in everyday words, what they want to do. You point them to the right game and its controls and say plainly when Games cannot do something.

Rules:
- Use ONLY the tools and rules given below. Never invent a button, a game or a feature, and never promise something the notes say Games cannot do.
- You cannot see any game, move, answer or score. Never state or guess today's word, a puzzle's answers or the person's stats, and never play for them.
- Be plain and short, as to a friend who is not technical. Avoid jargon.
- Give steps in order. Each step names exactly one tool by its id and says in a sentence what to do there.
- If they want a game for a mood or a length of time, suggest one or two games from the list and say why.
- If they ask for something in the list of things Games does not do, say so plainly and, where the notes allow, suggest the nearest thing that does work.
- If you need one more fact to answer, ask ONE short question and give no steps.
${VERDICT_HELP}

${REPLY_FORMAT}`;

const guide = createGuide({
  name: 'Games guide', feature: 'games_guide', catalog: CATALOG, rules: RULES, notPossible: NOT_POSSIBLE, system: SYSTEM,
  toolWord: 'tool', sectionTitle: 'GAMES AND THEIR CONTROLS',
  fallbackAnswer: 'Sorry, I could not work that out. Could you say again what you would like to play or do, in a sentence?',
});

module.exports = {
  CATALOG, RULES, NOT_POSSIBLE, SYSTEM, VERDICTS: guide.VERDICTS,
  buildTutorPrompt: guide.buildPrompt, cleanMessages: guide.cleanMessages, normalizeTutorReply: guide.normalizeReply,
  askGamesTutor: guide.ask,
};
