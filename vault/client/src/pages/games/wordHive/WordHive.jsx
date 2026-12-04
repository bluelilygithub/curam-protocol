import { useEffect, useState } from 'react';
import Skeleton from '../../../components/Skeleton';
import Tooltip from '../../../components/Tooltip';
import { GameShell } from '../GameShell';
import { load, save, recordResult } from '../gameStore';
import { ignoreKey } from '../gameKeys';
import { shuffle } from '../rng.mjs';
import { loadCommon } from '../words';
import { useAsync } from '../useAsync';
import { checkWord, generatePuzzle, isPangram, maxScore, rank, RANKS, scoreWord } from './wordHiveLogic.mjs';
import './word-hive.css';

const ID = 'word-hive';

// Outer hex centres as % offsets (flat-topped hexes): top, upper right, lower right, bottom, lower left, upper left.
const SPOTS = [[0, -33.3], [30, -16.67], [30, 16.67], [0, 33.3], [-30, 16.67], [-30, -16.67]];

export default function WordHive() {
  const common = useAsync(loadCommon);
  const [game, setGame] = useState(() => load(ID, 'game', null));
  const [input, setInput] = useState('');
  const [flash, setFlash] = useState(null);
  const update = (g) => { setGame(g); save(ID, 'game', g); };

  function newGame() {
    if (!common) return;
    if (game && !game.recorded && game.found.length) recordResult(ID, false, score);
    const puzzle = generatePuzzle(common);
    update({ puzzle, outer: shuffle(puzzle.letters), found: [], recorded: false });
    setInput('');
  }
  useEffect(() => { if (common && !game) newGame(); }, [common]); // eslint-disable-line react-hooks/exhaustive-deps

  const p = game?.puzzle;
  const max = p ? maxScore(p) : 1;
  const score = p && game ? game.found.reduce((s, w) => s + scoreWord(w, p), 0) : 0;
  const r = rank(score, max);

  function say(text, ok) { setFlash({ text, ok }); setTimeout(() => setFlash(null), 1300); }

  function submit() {
    if (!game || !p || !input) return;
    const word = input;
    setInput('');
    const err = checkWord(word, p, game.found);
    if (err) return say(err, false);
    const found = [...game.found, word];
    const g = { ...game, found };
    const newScore = score + scoreWord(word, p);
    // Reaching Genius counts as a win.
    if (!g.recorded && rank(newScore, max).name === 'Genius') { recordResult(ID, true, newScore); g.recorded = true; }
    update(g);
    say(isPangram(word, p) ? `Pangram! +${scoreWord(word, p)}` : `+${scoreWord(word, p)}`, true);
  }

  useEffect(() => {
    const onKey = (e) => {
      if (!p || ignoreKey(e)) return;
      const k = e.key.toLowerCase();
      if (k === 'enter' || k === 'backspace' || /^[a-z]$/.test(k)) e.preventDefault(); // Enter must not also press a focused button
      if (k === 'enter') submit();
      else if (k === 'backspace') setInput((s) => s.slice(0, -1));
      else if (k === ' ') { e.preventDefault(); update({ ...game, outer: shuffle(game.outer) }); }
      else if (/^[a-z]$/.test(k)) setInput((s) => (s.length < 19 ? s + k : s));
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  return (
    <GameShell gameId={ID} title="Word Hive" onNew={newGame} newTip="Make a fresh puzzle with new letters."
      side={game && p && (
        <section className="wh-found">
          <h3>You have found {game.found.length} of {p.answers.length} words</h3>
          {game.found.length ? <ul>{[...game.found].sort().map((w) => <li key={w} className={isPangram(w, p) ? 'pangram' : ''}>{w}</li>)}</ul>
            : <p className="wh-none">Words you find appear here. Pangrams are in bold.</p>}
        </section>
      )}
      howTo={<>
        <p>Make words using the letters in the hive.</p>
        <ul>
          <li>Words need 4 or more letters and must use the <b>centre letter</b>. Letters can be used more than once.</li>
          <li>4-letter words score 1 point. Longer words score 1 point per letter.</li>
          <li>A <b>pangram</b> uses all 7 letters and earns 7 bonus points. Every puzzle has at least one.</li>
          <li>Reach <b>Genius</b> to count as a win.</li>
          <li>Keyboard: type, Enter to submit, Space to shuffle.</li>
        </ul>
      </>}>
      {!game || !p ? <div className="w-full max-w-md pt-6"><Skeleton lines={4} label="Making a puzzle…" /></div> : <>
        <div className="wh-rank">
          <strong>{r.name}</strong>
          <div className="wh-track" aria-label={`${score} points`}>
            {RANKS.map(([name], i) => <span key={name} className={i <= r.index ? 'on' : ''} />)}
          </div>
          <span className="wh-score">{score}</span>
        </div>
        <p className="wh-next">{r.next != null ? `${r.next - score} point${r.next - score === 1 ? '' : 's'} to ${RANKS[r.index + 1][0]}` : 'Top rank reached!'}</p>
        <p className={`wh-input${flash ? (flash.ok ? ' ok' : ' bad') : ''}`} role="status">
          {flash ? flash.text : input ? [...input].map((ch, i) => (
            <span key={i} className={ch === p.centre ? 'c' : [...p.letters].includes(ch) ? '' : 'x'}>{ch}</span>
          )) : <span className="ph">Type or tap</span>}
        </p>
        <div className="wh-hive">
          <button className="wh-hex centre" style={{ left: '50%', top: '50%' }} onClick={() => setInput((s) => s + p.centre)}>{p.centre}</button>
          {game.outer.map((l, i) => (
            <button key={l} className="wh-hex" style={{ left: `${50 + SPOTS[i][0]}%`, top: `${50 + SPOTS[i][1]}%` }}
              onClick={() => setInput((s) => s + l)}>{l}</button>
          ))}
        </div>
        <div className="gm-row">
          <Tooltip text="Remove the last letter (Backspace on a keyboard)."><button type="button" className="gm-btn" onClick={() => setInput((s) => s.slice(0, -1))}>Delete</button></Tooltip>
          <Tooltip text="Move the outer letters around to spot new words (Space on a keyboard)."><button type="button" className="gm-btn" onClick={() => update({ ...game, outer: shuffle(game.outer) })} aria-label="Shuffle letters">Shuffle</button></Tooltip>
          <Tooltip text="Check the word (Enter on a keyboard)."><button type="button" className="gm-btn primary" onClick={submit}>Enter</button></Tooltip>
        </div>
      </>}
    </GameShell>
  );
}
