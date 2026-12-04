'use strict';

// node server/services/gamesTutor.test.js   No model is called.

const { checkGuide } = require('./guideTestKit');
const service = require('./gamesTutor');

checkGuide({
  name: 'gamesTutor',
  service,
  askName: 'askGamesTutor',
  feature: 'games_guide',
  toolsFile: 'games/gamesTools.mjs',
  menuExport: 'GAME_TOOLS',
  targetKey: 'tool',
  exampleToolId: 'groups',
  exampleStepId: '2048',
  facts: [
    ['home', 'notes', /phone carries on on the PC/, 'saves follow the person between devices'],
    ['home', 'notes', /last one to save wins/, 'two open devices are explained'],
    ['five-letters', 'does', /same word to everyone/, 'the daily word is shared'],
    ['five-letters', 'notes', /Only real words/, 'guesses must be words'],
    ['letter-grid', 'does', /3-minute timer/, 'the timer is stated'],
    ['letter-grid', 'does', /words you missed/, 'missed words are shown'],
    ['letter-grid', 'notes', /Qu is one tile/, 'the Qu tile is explained'],
    ['groups', 'does', /Four mistakes/, 'the mistake limit is stated'],
    ['groups', 'does', /One away/, 'one away is explained'],
    ['word-hive', 'does', /centre letter/, 'the centre letter rule is stated'],
    ['word-hive', 'does', /pangram/, 'pangrams are explained'],
    ['four-in-a-row', 'does', /Easy, Medium or Hard/, 'the three levels are named'],
    ['2048', 'does', /Undo/, 'undo is named'],
    ['2048', 'notes', /once per move/, 'the undo limit is stated'],
    ['dots-and-boxes', 'does', /another turn/, 'a closed box gives another turn'],
    ['dots-and-boxes', 'notes', /7×7 board the lines are small/, 'the small 7×7 targets are admitted'],
  ],
  gaps: [/online/, /Leaderboards/, /Hints/, /own Groups puzzles/, /earlier day/, /Resetting stats/],
  rules: [/no Save button/, /same device/, /Australian spelling/, /never play a move/],
  system: [/cannot see any game/, /never play for them/],
}).catch((e) => { console.error(e); process.exit(1); });
