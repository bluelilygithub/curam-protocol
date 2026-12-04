import { useEffect, useRef, useState } from 'react';
import Skeleton from '../../../components/Skeleton';
import Tooltip from '../../../components/Tooltip';
import { GameShell } from '../GameShell';
import { load, save, recordResult } from '../gameStore';
import { ignoreKey } from '../gameKeys';
import { loadCommon, loadDict } from '../words';
import { useAsync } from '../useAsync';
import { findPath, GAME_SECONDS, isAdjacent, rollGrid, scoreWord, SIZE, solve, wordFromPath } from './letterGridLogic.mjs';
import './letter-grid.css';

const ID = 'letter-grid';
const WIN_SCORE = 20;

export default function LetterGrid() {
  const lists = useAsync(async () => {
    const [dict, common] = await Promise.all([loadDict(), loadCommon()]);
    return { dict: new Set(dict), common };
  });
  const [game, setGame] = useState(() => load(ID, 'game', null));
  const [now, setNow] = useState(Date.now());
  const [path, setPath] = useState([]);
  const [typed, setTyped] = useState('');
  const [flash, setFlash] = useState(null);
  const drag = useRef({ active: false, moved: false, submitOnUp: false });
  const gridRef = useRef(null);

  const update = (g) => { setGame(g); save(ID, 'game', g); };
  const score = game ? game.found.reduce((s, w) => s + scoreWord(w), 0) : 0;
  const left = game && !game.over ? Math.max(0, Math.ceil((game.endsAt - now) / 1000)) : 0;

  // Clock: ticks while a game is running and ends it at zero (also after a reload).
  useEffect(() => {
    if (!game || game.over) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [game]);
  useEffect(() => {
    if (game && !game.over && lists && now >= game.endsAt) finish(game);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  function finish(g) {
    const all = solve(g.grid, lists.common);
    const missed = [...all].filter((w) => !g.found.includes(w)).sort((a, b) => b.length - a.length || a.localeCompare(b));
    const total = g.found.reduce((s, w) => s + scoreWord(w), 0);
    recordResult(ID, total >= WIN_SCORE, total);
    update({ ...g, over: true, missed });
    setPath([]);
    setTyped('');
  }

  function start() {
    if (!lists) return;
    let grid = rollGrid();
    // Re-roll the rare grids that hold almost no common words.
    for (let i = 0; i < 20 && solve(grid, lists.common).size < 30; i++) grid = rollGrid();
    update({ grid, found: [], endsAt: Date.now() + GAME_SECONDS * 1000, over: false, missed: [] });
    setNow(Date.now());
    setPath([]);
    setTyped('');
    setFlash(null);
  }

  function submit(word) {
    if (!game || game.over || !lists) return;
    setPath([]);
    setTyped('');
    if (word.length < 3) return;
    const say = (text, ok) => { setFlash({ text, ok }); setTimeout(() => setFlash(null), 1200); };
    if (game.found.includes(word)) return say(`${word} already found`, false);
    if (!lists.dict.has(word)) return say(`${word} is not in the word list`, false);
    update({ ...game, found: [word, ...game.found] });
    say(`${word} +${scoreWord(word)}`, true);
  }

  // Physical keyboard: type a word, Enter to submit, Backspace to delete, Esc to clear.
  useEffect(() => {
    const onKey = (e) => {
      if (!game || game.over || ignoreKey(e)) return;
      const k = e.key.toLowerCase();
      if (k === 'enter' || k === 'escape' || k === 'backspace' || /^[a-z]$/.test(k)) e.preventDefault(); // Enter must not also press a focused button
      if (k === 'enter') submit(typed || (path.length ? wordFromPath(game.grid, path) : ''));
      else if (k === 'escape') { setTyped(''); setPath([]); }
      else if (k === 'backspace') setTyped((t) => t.slice(0, -1));
      else if (/^[a-z]$/.test(k)) setTyped((t) => t + k);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  // Tile under the pointer. While dragging, only the middle of a tile counts so diagonals are easy.
  function tileAt(e, strict) {
    const r = gridRef.current.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * SIZE, fy = ((e.clientY - r.top) / r.height) * SIZE;
    const c = Math.floor(fx), row = Math.floor(fy);
    if (c < 0 || row < 0 || c >= SIZE || row >= SIZE) return -1;
    if (strict && Math.hypot(fx - c - 0.5, fy - row - 0.5) > 0.4) return -1;
    return row * SIZE + c;
  }

  function onDown(e) {
    if (!game || game.over) return;
    const i = tileAt(e, false);
    if (i < 0) return;
    (e.target ).releasePointerCapture?.(e.pointerId);
    setTyped('');
    drag.current = { active: true, moved: false, submitOnUp: false };
    const last = path.at(-1);
    if (last === i) drag.current.submitOnUp = true; // tapping the last tile again submits
    else if (last != null && isAdjacent(last, i) && !path.includes(i)) setPath([...path, i]);
    else setPath([i]);
  }

  function onMove(e) {
    if (!drag.current.active) return;
    const i = tileAt(e, true);
    if (i < 0 || i === path.at(-1)) return;
    if (i === path.at(-2)) setPath(path.slice(0, -1)); // slide back to undo a tile
    else if (isAdjacent(path.at(-1), i) && !path.includes(i)) setPath([...path, i]);
    else return;
    drag.current.moved = true;
  }

  function onUp() {
    if (!drag.current.active || !game) return;
    const { moved, submitOnUp } = drag.current;
    drag.current.active = false;
    if (moved || submitOnUp) submit(wordFromPath(game.grid, path));
  }

  const shown = game && typed ? findPath(game.grid, typed) ?? [] : path;
  const current = typed || (game ? wordFromPath(game.grid, path) : '');
  // Found and missed words: beside the grid on a wide screen, under it on a phone.
  const side = game && (
    <div className="lg-lists">
      <section>
        <h3>Found ({game.found.length})</h3>
        {game.found.length ? <ul className="lg-words">{game.found.map((w) => <li key={w}>{w}<small>{scoreWord(w)}</small></li>)}</ul>
          : <p className="lg-none">Words you find appear here, with their points.</p>}
      </section>
      {game.over && (
        <section>
          <h3>Missed ({game.missed.length})</h3>
          <ul className="lg-words missed">{game.missed.map((w) => <li key={w}>{w}<small>{scoreWord(w)}</small></li>)}</ul>
        </section>
      )}
    </div>
  );

  return (
    <GameShell gameId={ID} title="Letter Grid" onNew={start} side={side} newTip="Roll a new grid and start the 3-minute timer."
      howTo={<>
        <p>Find as many words as you can in 3 minutes.</p>
        <ul>
          <li>Drag across touching letters (diagonals count), or tap them one by one and tap the last letter again to submit.</li>
          <li>On a keyboard, just type the word and press Enter.</li>
          <li>Words need 3 or more letters. Each tile can be used once per word. <b>Qu</b> is one tile.</li>
          <li>Points: 3–4 letters 1, 5 letters 2, 6 letters 3, 7 letters 5, 8+ letters 11.</li>
          <li>Score {WIN_SCORE} or more to count as a win.</li>
        </ul>
      </>}>
      {!lists ? <div className="w-full max-w-md pt-6"><Skeleton lines={4} label="Loading words…" /></div> : !game ? (
        <div className="lg-start">
          <p>Find words in a 4×4 grid of letters. You have 3 minutes.</p>
          <Tooltip text="Roll the letters and start the 3-minute timer."><button type="button" className="gm-btn primary" onClick={start}>Start</button></Tooltip>
        </div>
      ) : <>
        <div className="lg-bar">
          <span className={`lg-time${left <= 15 && !game.over ? ' low' : ''}`}>
            {game.over ? 'Time up' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}
          </span>
          <span><b>{score}</b> points · {game.found.length} words</span>
        </div>
        <p className={`gm-status lg-word${flash ? (flash.ok ? ' ok' : ' bad') : ''}`} role="status">
          {flash ? flash.text : current.toUpperCase()}
        </p>
        <div className={`lg-grid${game.over ? ' over' : ''}`} ref={gridRef}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          {game.grid.map((f, i) => (
            <div key={i} className={`lg-tile${shown.includes(i) ? ' on' : ''}`}>{f === 'qu' ? 'Qu' : f.toUpperCase()}</div>
          ))}
          <svg className="lg-lines" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden>
            <polyline points={shown.map((i) => `${(i % SIZE) + 0.5},${Math.floor(i / SIZE) + 0.5}`).join(' ')} />
          </svg>
        </div>
        {!game.over && (
          <div className="gm-row">
            <Tooltip text="Clear the letters you have picked (Esc on a keyboard).">
              <button type="button" className="gm-btn" onClick={() => { setPath([]); setTyped(''); }} disabled={!current}>Clear</button>
            </Tooltip>
            <Tooltip text="Check the word (Enter on a keyboard, or tap the last letter again).">
              <button type="button" className="gm-btn primary" onClick={() => submit(current)} disabled={current.length < 3}>Submit</button>
            </Tooltip>
          </div>
        )}
        {game.over && <Tooltip text="Roll a new grid and start again."><button type="button" className="gm-btn primary" onClick={start}>Play again</button></Tooltip>}
      </>}
    </GameShell>
  );
}
