import { useEffect, useState } from 'react';
import Tooltip from '../../../components/Tooltip';
import { GameShell, Segmented } from '../GameShell';
import { load, save, recordResult } from '../gameStore';
import { ignoreKey } from '../gameKeys';
import { COLS, ROWS, computerMove, drop, emptyBoard, isFull, landingRow, winningLine } from './fourInARowLogic.mjs';
import './four-in-a-row.css';

const ID = 'four-in-a-row';

const fresh = (mode) => ({ board: emptyBoard(), turn: 1, mode, last: -1, moves: 0, recorded: false });

export default function FourInARow() {
  const [game, setGame] = useState(() => load(ID, 'game', fresh('medium')));
  const [hover, setHover] = useState(3);
  const update = (g) => { setGame(g); save(ID, 'game', g); };

  const line = winningLine(game.board);
  const winner = line ? game.board[line[0]] : 0;
  const over = !!line || isFull(game.board);
  const vsComputer = game.mode !== 'pvp';
  const computerTurn = vsComputer && game.turn === 2 && !over;

  function play(col) {
    if (over || landingRow(game.board, col) < 0) return;
    const board = drop(game.board, col, game.turn);
    const g = { ...game, board, turn: game.turn === 1 ? 2 : 1, last: landingRow(game.board, col) * COLS + col, moves: game.moves + 1 };
    const w = winningLine(board);
    if ((w || isFull(board)) && vsComputer && !g.recorded) {
      const won = !!w && board[w[0]] === 1;
      recordResult(ID, won, won ? Math.ceil(g.moves / 2) : undefined, 'low');
      g.recorded = true;
    }
    update(g);
  }

  // Computer move: wait for the drop animation, then search (Hard can take a moment).
  useEffect(() => {
    if (!computerTurn) return;
    const t = setTimeout(() => play(computerMove(game.board, 2, game.mode )), 550);
    return () => clearTimeout(t);
  }, [game]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard: arrows move the marker, Enter/Space/↓ drops, 1-7 drop straight into a column.
  useEffect(() => {
    const onKey = (e) => {
      if (computerTurn || ignoreKey(e)) return;
      if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, h - 1));
      else if (e.key === 'ArrowRight') setHover((h) => Math.min(COLS - 1, h + 1));
      else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); play(hover); }
      else if (/^[1-7]$/.test(e.key)) play(Number(e.key) - 1);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const name = (p) => (vsComputer ? (p === 1 ? 'You' : 'Computer') : p === 1 ? 'Red' : 'Yellow');
  const status = winner ? (vsComputer ? (winner === 1 ? 'You win!' : 'Computer wins') : `${name(winner)} wins!`)
    : over ? "It's a draw" : computerTurn ? 'Computer is thinking…' : vsComputer ? 'Your turn' : `${name(game.turn)}'s turn`;

  return (
    <GameShell gameId={ID} title="Four in a Row" onNew={() => update(fresh(game.mode))} bestLabel="Fewest moves"
      toolbar={<Segmented label="Opponent" value={game.mode} onChange={(m) => update(fresh(m))}
        options={[
          { value: 'pvp', label: '2 players', tip: 'Two people take turns on this device. Starts a new game.' },
          { value: 'easy', label: 'Easy', tip: 'The computer looks 2 moves ahead and sometimes plays at random. Starts a new game.' },
          { value: 'medium', label: 'Medium', tip: 'The computer looks 4 moves ahead. Starts a new game.' },
          { value: 'hard', label: 'Hard', tip: 'The computer looks 8 moves ahead. Starts a new game.' },
        ]} />}
      howTo={<>
        <p>Take turns dropping discs into the columns. The first to line up four in a row (across, down or diagonally) wins.</p>
        <ul>
          <li>Tap a column to drop a disc.</li>
          <li>Keyboard: ← → to choose a column, Enter or Space to drop, or press 1–7.</li>
          <li>Play a friend on the same device, or the computer on Easy, Medium or Hard.</li>
          <li>Stats count games against the computer.</li>
        </ul>
      </>}>
      <p className={`gm-status c4-status p${winner || game.turn}`} role="status">{status}</p>
      <div className="c4-board" style={{ ['--rows' ]: ROWS }}>
        {Array.from({ length: COLS }, (_, c) => (
          <button key={c} className={`c4-col${hover === c && !over ? ' hover' : ''}`} aria-label={`Column ${c + 1}`}
            disabled={over || computerTurn || landingRow(game.board, c) < 0}
            onClick={() => { setHover(c); play(c); }} onMouseEnter={() => setHover(c)}>
            {Array.from({ length: ROWS }, (_, r) => {
              const i = r * COLS + c, v = game.board[i];
              return (
                <span key={r} className="c4-cell">
                  {v !== 0 && <span className={`c4-disc p${v}${i === game.last ? ' drop' : ''}${line?.includes(i) ? ' win' : ''}`}
                    style={{ ['--fall' ]: r + 1 }} />}
                </span>
              );
            })}
          </button>
        ))}
      </div>
      {over && <Tooltip text="Start a new game against the same opponent."><button type="button" className="gm-btn primary" onClick={() => update(fresh(game.mode))}>Play again</button></Tooltip>}
    </GameShell>
  );
}
