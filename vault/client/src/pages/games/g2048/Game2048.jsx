import { useEffect, useRef, useState } from 'react';
import Tooltip from '../../../components/Tooltip';
import { GameShell } from '../GameShell';
import { load, save, getStats, recordResult } from '../gameStore';
import { ignoreKey } from '../gameKeys';
import { canMove, move, newBoard, spawn, syncIds } from './g2048Logic.mjs';
import './g2048.css';

const ID = '2048';

const fresh = () => ({ tiles: newBoard(), score: 0, prev: null, keepGoing: false, recorded: false });
const KEYS = {
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', a: 'left', d: 'right', w: 'up', s: 'down' };

export default function Game2048() {
  const [game, setGame] = useState(() => {
    const g = load(ID, 'game', null) ?? fresh();
    syncIds(g.tiles);
    return g;
  });
  const swipe = useRef(null);
  const update = (g) => { setGame(g); save(ID, 'game', g); };

  const top = Math.max(...game.tiles.map((t) => t.value));
  const over = !canMove(game.tiles);
  const showWin = top >= 2048 && !game.keepGoing;
  const best = Math.max(getStats(ID).best ?? 0, game.score);

  function go(dir) {
    if (over || showWin) return;
    const res = move(game.tiles, dir);
    if (!res.moved) return;
    const tiles = spawn(res.tiles);
    const g = { ...game, tiles, score: game.score + res.score, prev: { tiles: game.tiles, score: game.score } };
    if (!canMove(tiles) && !g.recorded) {
      recordResult(ID, Math.max(...tiles.map((t) => t.value)) >= 2048, g.score);
      g.recorded = true;
    }
    update(g);
  }

  function newGame() {
    if (!game.recorded && game.score > 0) recordResult(ID, top >= 2048, game.score);
    update(fresh());
  }

  useEffect(() => {
    const onKey = (e) => {
      const dir = KEYS[e.key] ?? KEYS[e.key.toLowerCase()];
      if (!dir || ignoreKey(e)) return;
      e.preventDefault();
      go(dir);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  function onUp(e) {
    if (!swipe.current) return;
    const dx = e.clientX - swipe.current.x, dy = e.clientY - swipe.current.y;
    swipe.current = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
    go(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up');
  }

  return (
    <GameShell gameId={ID} title="2048" onNew={newGame}
      howTo={<>
        <p>Slide the tiles to merge equal numbers. Reach the <b>2048</b> tile to win, then keep going if you like.</p>
        <ul>
          <li>Phone: swipe in any direction.</li>
          <li>Keyboard: arrow keys or W A S D.</li>
          <li>Every move adds a new 2 or 4. The game ends when no move is possible.</li>
          <li>Undo takes back your last move (one undo per move).</li>
        </ul>
      </>}>
      <div className="t-scores">
        <div><span>Score</span><strong>{game.score}</strong></div>
        <div><span>Best</span><strong>{best}</strong></div>
        <Tooltip text="Take back your last move. Once per move."><button type="button" className="gm-btn" disabled={!game.prev} onClick={() => game.prev && update({ ...game, ...game.prev, prev: null, recorded: false })}>Undo</button></Tooltip>
      </div>
      <div className="t-board" onPointerDown={(e) => (swipe.current = { x: e.clientX, y: e.clientY })} onPointerUp={onUp}
        onPointerCancel={() => (swipe.current = null)}>
        {Array.from({ length: 16 }, (_, i) => <div key={i} className="t-cell" />)}
        {[...game.tiles].sort((a, b) => Number(!!b.gone) - Number(!!a.gone)).map((t) => (
          <div key={t.id} className="t-tile" style={{ ['--r' ]: t.r, ['--c' ]: t.c }}>
            <span key={t.value} className={`t-inner v${Math.min(t.value, 4096)}${t.merged ? ' pop' : t.gone ? '' : ' appear'}`}
              style={{ fontSize: t.value >= 1024 ? '1.5em' : t.value >= 128 ? '1.9em' : undefined }}>{t.value}</span>
          </div>
        ))}
        {(over || showWin) && (
          <div className="t-overlay">
            <strong>{showWin ? 'You made 2048!' : 'No more moves'}</strong>
            <div className="gm-row">
              {showWin && <Tooltip text="Carry on past 2048 for a higher score."><button type="button" className="gm-btn" onClick={() => update({ ...game, keepGoing: true })}>Keep going</button></Tooltip>}
              {over && game.prev && <Tooltip text="Take back your last move."><button type="button" className="gm-btn" onClick={() => update({ ...game, ...game.prev, prev: null, recorded: false })}>Undo</button></Tooltip>}
              <Tooltip text="Start a new board."><button type="button" className="gm-btn primary" onClick={newGame}>New game</button></Tooltip>
            </div>
          </div>
        )}
      </div>
    </GameShell>
  );
}
