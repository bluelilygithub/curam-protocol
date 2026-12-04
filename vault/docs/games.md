# Games

Seven puzzle games in Vault (`/games`, one game at `/games/:gameId`, flag `games`, lifecycle preview, on by default, Research & Utilities). Built 2026-12-04. The games run entirely in the browser; the server only stores each person's saves so they follow them between phone and PC.

| Game | id | Folder |
|---|---|---|
| Five Letters (guess a 5-letter word in 6; Daily and Practice) | `five-letters` | `pages/games/fiveLetters/` |
| Letter Grid (4×4 letter dice, 3-minute timer, missed words at the end) | `letter-grid` | `pages/games/letterGrid/` |
| Groups (16 words into 4 groups, 4 mistakes) | `groups` | `pages/games/groups/` |
| Word Hive (7 letters, centre letter required, pangram bonus, ranks) | `word-hive` | `pages/games/wordHive/` |
| Four in a Row (2 players, or the computer on Easy / Medium / Hard) | `four-in-a-row` | `pages/games/fourInARow/` |
| 2048 (swipe or arrow keys, one undo per move) | `2048` | `pages/games/g2048/` |
| Dots and Boxes (4×4 to 7×7 dots, 2 players or the computer) | `dots-and-boxes` | `pages/games/dotsAndBoxes/` |

## Pieces

- `client/src/pages/GamesPage.jsx`: the front page of cards, the (i) box (`vault_games_info_seen`), the tour button, the guide, and the open game (each game is a lazy chunk).
- `client/src/pages/games/gamesTools.mjs`: the one list of games, tips, blurbs, the (i) text and `GUIDE_TOOLS`. Shared by the page, the guide and the server's save checks.
- `GameShell.jsx`: the frame every game sits in (back, How to play, Stats, New game; `toolbar` for mode pickers; `side` for a column beside the board from `xl`). `Segmented` is the games' own 44px toggle (the shared `SegmentedToggle` is ~30px, too small to tap on a phone).
- `gameStore.js`: loads every save once (`GET /api/games`), keeps them in memory, and sends a game's save 0.8 s after the last change (`PUT /api/games/:game`), straight away when the page is hidden or left. One toast if a save fails; the next move retries.
- `gameKeys.js` `ignoreKey(e)`: games listen on the window, so keys typed into a text box (the guide chat, search), into an open dialog, or with Ctrl/Cmd/Alt are left alone. A key a game uses calls `preventDefault()`, or Enter would also press whichever button still has focus (it used to start a New game in Letter Grid).
- `games.css`: everything scoped under `.games-root`; the games' colour names map onto the theme variables. Tile colours (right / nearly / wrong), the Groups difficulty colours and the 2048 tiles are fixed game colours, like the status colours in `client/DESIGN.md`. Classes used inside a `Dialog` (How to play, Stats) are not scoped, because the dialog renders outside `.games-root`.
- Each game folder: `<Game>.jsx`, `<game>Logic.mjs` (rules only, no UI) and `<game>Logic.test.mjs`, plus its stylesheet.
- Server: table `game_saves` (`"userId"`, `game`, `state` JSONB, `stats` JSONB; primary key `("userId", game)`) in `server/db.js`; `server/routes/games.js`; checks in `server/services/games.js` (known game ids, objects only, known stat names with non-negative numbers, 64 KB per game).
- Guide: `server/services/gamesTutor.js` + `server/routes/gamesTutor.js` (`/api/games-tutor`, `aiLimiter`), wrapper `pages/games/GamesTutorChat.jsx`. Tour: `utils/tours/gamesTour.js`, also from Settings, Games Tour.

## Saves

`state` is whatever the game keeps (`{ game: … }`, Five Letters also `mode`, `daily`, `practice`); `stats` is `{ played, wins, streak, maxStreak, best }`. "Best" means fewest guesses (Five Letters), fewest mistakes (Groups), fewest moves (Four in a Row), most boxes (Dots and Boxes), or highest score. A "win" is: solving it (Five Letters, Groups), beating the computer (Four in a Row, Dots and Boxes; two-player games are not counted), 20+ points (Letter Grid), reaching Genius (Word Hive) or the 2048 tile.

- Until the saves have loaded no game runs, so a game started on a slow connection cannot overwrite the saved one. If loading fails the page says so with Try again.
- Coming back to the tab reloads the saves (unless a save is still waiting or on its way), so a game played on the phone meanwhile shows up on the PC. The open game is remounted to read them.
- **Two devices at once:** the last save wins, for that whole game (state and stats together). Acceptable for one person's games; not merged.
- No delete route: New game overwrites. Deleting the user deletes the rows (`ON DELETE CASCADE`).

## Word lists

`pages/games/wordLists/*.txt`, built from SCOWL (npm `wordlist-english`), Australian variant, by `wordLists/buildWords.mjs`. Vault does not install that package; to rebuild run `npm install --no-save wordlist-english && node client/src/pages/games/wordLists/buildWords.mjs` (`--no-save` keeps `package.json` unchanged, so the deploy stays fast). `blocklist.txt` removes offensive words (`*word` removes any word containing it).

| List | SCOWL sizes | Used for |
|---|---|---|
| `answers5.txt` (874) | 10–20, no plurals or past tenses | Five Letters answers (the daily word walks a fixed shuffled order by date, about 2.4 years before repeating) |
| `guesses5.txt` (6,348) | 10–70 | Five Letters accepted guesses |
| `common.txt` (39k) | 10–35 | Word Hive answers, Letter Grid "missed words" |
| `dict.txt` (76k, ~720 KB) | 10–60 | Letter Grid accepted words |

The lists load only when a word game opens (Vite `?raw` dynamic imports).

## Adding a Groups puzzle

Edit `pages/games/groups/puzzles.json` (one group per line): a unique `id`, four groups, each with `name`, `level` (0 easiest to 3 trickiest, each once) and four words; no word twice in a puzzle. Check that each word fits only its own group, or that a word fitting two groups is forced by the others (see puzzle 9: DARWIN is a scientist and a capital, but the scientists group already has four). `node client/src/pages/games/groups/groupsLogic.test.mjs` checks the file.

## Adding a game

A folder with `<Game>.jsx` (default export, rendered inside `<GameShell gameId=… >`), its logic and test; an entry in `GAME_TOOLS` (`gamesTools.mjs`) with tips and blurb; the id in `GAME_IDS` (`server/services/games.js`); the lazy import in `GamesPage.jsx`; a `CATALOG` entry in `gamesTutor.js`. The tests below fail if the lists drift.

## Tests (no package.json scripts, on purpose)

```
node client/src/pages/games/<folder>/<folder>Logic.test.mjs   # one per game: rules, adjacency, wins, merges, computer moves, word lists
node server/services/games.test.js                            # save checks; game ids match gamesTools.mjs
node server/services/gamesTutor.test.js                       # guide catalogue matches the page
npm run test:guides && npm run test:nav
```

## Known gaps

- The 7×7 Dots and Boxes board has small lines on a phone (about 30px); the other sizes are fine.
- Word Hive's common-word list includes a few odd inflections ("fierier").
- Tested locally in Chromium at phone and desktop sizes, in the warm-sand theme only; not yet on a real phone, on Railway or in the dark themes.
- Not built: online play, leaderboards, hints, resetting stats, Groups puzzles made in the page.
