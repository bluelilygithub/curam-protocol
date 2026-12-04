// What the Games page shows: the front page of game cards and the seven games, their hover text, the words in the (i) box, and everything
// the guide (the round button) can point at. The ids are the guide's catalogue (server/services/gamesTutor.js) and the game ids the server
// accepts saves for (server/services/games.js); `node server/services/gamesTutor.test.js` and `node server/services/games.test.js` fail if
// they drift apart. `tool` is the screen the guide's Open button shows. Docs: docs/games.md.

export const GAME_TOOLS = [
  { id: 'home', label: 'All games', group: 'All games', icon: 'gamepad' },
  { id: 'five-letters', label: 'Five Letters', group: 'Word games', mark: 'W', tone: 1 },
  { id: 'letter-grid', label: 'Letter Grid', group: 'Word games', mark: 'Qu', tone: 2 },
  { id: 'groups', label: 'Groups', group: 'Word games', mark: '▦', tone: 3 },
  { id: 'word-hive', label: 'Word Hive', group: 'Word games', mark: '⬢', tone: 4 },
  { id: 'four-in-a-row', label: 'Four in a Row', group: 'Board and number games', mark: '●', tone: 2 },
  { id: '2048', label: '2048', group: 'Board and number games', mark: '2048', tone: 4 },
  { id: 'dots-and-boxes', label: 'Dots and Boxes', group: 'Board and number games', mark: '⊡', tone: 1 },
];

/** The seven games (everything but the front page). */
export const GAMES = GAME_TOOLS.filter((t) => t.id !== 'home');

export const GROUPS = ['All games', 'Word games', 'Board and number games'];

export const GROUP_TIPS = {
  'All games': 'The front page: a card for each game. Tap one to play.',
  'Word games': 'Games played with English words (Australian spelling).',
  'Board and number games': 'Games against the computer or a friend on the same device, and a number puzzle.' };

export const TOOL_TIPS = {
  home: 'Every game, one card each. Your games are saved to your account, so you can carry on from your phone or PC.',
  'five-letters': 'Guess the hidden five-letter word in six tries. A daily word that is the same for everyone, or unlimited practice.',
  'letter-grid': 'Find as many words as you can in a 4×4 grid of letters before the 3-minute timer runs out.',
  groups: 'Sort 16 words into 4 hidden groups of 4. Four mistakes allowed.',
  'word-hive': 'Make words from seven letters, always using the centre one. Using all seven earns a bonus.',
  'four-in-a-row': 'Drop discs to line up four before the other player. Play a friend or the computer (Easy, Medium, Hard).',
  2048: 'Slide numbered tiles to merge them and reach 2048.',
  'dots-and-boxes': 'Take turns drawing lines; close a box to claim it and go again. Play a friend or the computer.' };

// One short line under the page title for the open screen.
export const TOOL_BLURBS = {
  home: 'Seven puzzle games. Your progress and stats follow you between phone and PC.',
  'five-letters': 'Guess the word in 6 tries',
  'letter-grid': 'Find words in 3 minutes',
  groups: 'Sort 16 words into 4 groups',
  'word-hive': 'Make words from 7 letters',
  'four-in-a-row': 'Line up four discs',
  2048: 'Slide and merge the tiles',
  'dots-and-boxes': 'Close the most boxes' };

// The longer text for the (i) "How Games works" box.
export const HOW_IT_WORKS = [
  ['Pick a game', 'Tap a card. Each game has a back arrow, How to play (the ? button), Stats and New game at the top.'],
  ['Saved to your account', 'Games in progress, settings (such as difficulty) and stats are saved to your Vault account a moment after each move, so you can start on your phone and carry on on your PC. If the same game is open on two devices at once, the last one to save wins.'],
  ['Stats', 'Each game counts games played, wins, your current and best streak, and a best score (fewest guesses, most points and so on, depending on the game).'],
  ['Phone and keyboard', 'Everything works by tapping, and on a PC by keyboard as well: type words, use the arrow keys, or press Enter. Each game\'s How to play lists its keys.'],
  ['Words', 'Word games use open-source English word lists (SCOWL) with Australian spelling, and offensive words removed. The daily Five Letters word is the same for everyone on the same date.'],
  ['Not included', 'Playing against other people online, leaderboards, hints, and making your own puzzles inside the page (Groups puzzles are added by editing a file, see the docs).'],
];

// Everything the guide can point at: the front page and each game.
export const GUIDE_TOOLS = GAME_TOOLS.map((t) => ({ id: t.id, label: t.label, tool: t.id }));
