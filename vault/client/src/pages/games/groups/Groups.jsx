import { useEffect, useState } from 'react';
import Tooltip from '../../../components/Tooltip';
import { GameShell } from '../GameShell';
import { load, save, recordResult } from '../gameStore';
import { shuffle } from '../rng.mjs';
import { checkGuess, MAX_MISTAKES, sameGuess } from './groupsLogic.mjs';
import allPuzzles from './puzzles.json';
import './groups.css';

const ID = 'groups';
const puzzles = allPuzzles ;

const start = (index) => ({
  index, order: shuffle(puzzles[index].groups.flatMap((g) => g.words)), solved: [], mistakes: 0, guesses: [], recorded: false });

export default function Groups() {
  const [game, setGame] = useState(() => {
    const g = load(ID, 'game', null);
    return g && puzzles[g.index] ? g : start(0);
  });
  const [selected, setSelected] = useState([]);
  const [message, setMessage] = useState('');
  const [shake, setShake] = useState(false);
  const update = (g) => { setGame(g); save(ID, 'game', g); };

  const puzzle = puzzles[game.index];
  const won = game.solved.length === 4;
  const lost = game.mistakes >= MAX_MISTAKES;
  const over = won || lost;
  // When the game is lost, show the groups that were not found as well.
  const shownGroups = over ? [...game.solved, ...puzzle.groups.map((_, i) => i).filter((i) => !game.solved.includes(i))] : game.solved;
  const solvedWords = shownGroups.flatMap((i) => puzzle.groups[i].words);
  const remaining = game.order.filter((w) => !solvedWords.includes(w));

  useEffect(() => setSelected([]), [game.index]);

  function toggle(w) {
    if (over) return;
    setMessage('');
    setSelected((s) => (s.includes(w) ? s.filter((x) => x !== w) : s.length < 4 ? [...s, w] : s));
  }

  function submit() {
    if (selected.length !== 4 || over) return;
    if (game.guesses.some((g) => sameGuess(g, selected))) return setMessage('Already guessed');
    const result = checkGuess(puzzle, selected);
    const g = { ...game, guesses: [...game.guesses, selected] };
    if ('group' in result) {
      g.solved = [...g.solved, result.group];
      setSelected([]);
      setMessage('');
    } else {
      g.mistakes += 1;
      setMessage(result.oneAway ? 'One away…' : 'Not a group');
      setShake(true);
      setTimeout(() => setShake(false), 450);
    }
    if ((g.solved.length === 4 || g.mistakes >= MAX_MISTAKES) && !g.recorded) {
      recordResult(ID, g.solved.length === 4, g.solved.length === 4 ? g.mistakes : undefined, 'low');
      g.recorded = true;
    }
    update(g);
  }

  const next = () => update(start((game.index + 1) % puzzles.length));
  const size = (w) => (w.length > 10 ? 'xs' : w.length > 7 ? 'sm' : '');

  return (
    <GameShell gameId={ID} title={`Groups #${puzzle.id}`} onNew={next} bestLabel="Fewest mistakes" newTip="Go on to the next puzzle."
      howTo={<>
        <p>Find four groups of four words that share something.</p>
        <ul>
          <li>Tap four words, then Submit.</li>
          <li>You can make {MAX_MISTAKES} mistakes. "One away" means three of your four belong together.</li>
          <li>Colours show difficulty: <span className="gr-dot l0" /> easiest, <span className="gr-dot l1" />, <span className="gr-dot l2" />, <span className="gr-dot l3" /> trickiest.</li>
          <li>Watch for words that seem to fit more than one group.</li>
          <li>New game moves on to the next puzzle. There are {puzzles.length} so far.</li>
        </ul>
      </>}>
      <div className="gr-board">
        {shownGroups.map((i) => {
          const g = puzzle.groups[i];
          return (
            <div key={g.name} className={`gr-solved l${g.level}${game.solved.includes(i) ? '' : ' missed'}`}>
              <strong>{g.name}</strong>
              <span>{g.words.join(', ')}</span>
            </div>
          );
        })}
        <div className="gr-grid">
          {remaining.map((w) => (
            <button key={w} className={`gr-word ${size(w)}${selected.includes(w) ? ' on' : ''}${shake && selected.includes(w) ? ' shake' : ''}`}
              onClick={() => toggle(w)} aria-pressed={selected.includes(w)}>{w}</button>
          ))}
        </div>
      </div>
      <p className="gm-status" role="status">{won ? (game.mistakes ? 'Solved!' : 'Perfect!') : lost ? 'Out of mistakes' : message}</p>
      {!over && (
        <div className="gr-mistakes" aria-label={`${MAX_MISTAKES - game.mistakes} mistakes left`}>
          Mistakes left: {Array.from({ length: MAX_MISTAKES }, (_, i) => <span key={i} className={i < MAX_MISTAKES - game.mistakes ? 'left' : ''} />)}
        </div>
      )}
      {over ? <Tooltip text="Go on to the next puzzle."><button type="button" className="gm-btn primary" onClick={next}>Next puzzle</button></Tooltip> : (
        <div className="gm-row">
          <Tooltip text="Mix up the words to see them in a new order."><button type="button" className="gm-btn" onClick={() => update({ ...game, order: shuffle(game.order) })}>Shuffle</button></Tooltip>
          <Tooltip text="Clear the words you have picked."><button type="button" className="gm-btn" onClick={() => setSelected([])} disabled={!selected.length}>Deselect</button></Tooltip>
          <Tooltip text="Check whether your four words are a group. A wrong guess costs a mistake."><button type="button" className="gm-btn primary" onClick={submit} disabled={selected.length !== 4}>Submit</button></Tooltip>
        </div>
      )}
    </GameShell>
  );
}
