import { useEffect, useState } from 'react';
import Tooltip from '../../../components/Tooltip';
import { GameShell, Segmented } from '../GameShell';
import { load, save, recordResult } from '../gameStore';
import { computerMove, isOver, lineCount, newGame, play, score } from './dotsAndBoxesLogic.mjs';
import './dots-and-boxes.css';

const ID = 'dots-and-boxes';
const GAP = 100, PAD = 30;

const fresh = (n, mode) => ({ state: newGame(n), mode, last: -1, recorded: false });

/** Endpoints of a line in board units (horizontal lines first, then vertical). */
function ends(n, line) {
  const b = n - 1;
  if (line < n * b) { const r = Math.floor(line / b), c = line % b; return { x1: c, y1: r, x2: c + 1, y2: r }; }
  const k = line - n * b, r = Math.floor(k / n), c = k % n;
  return { x1: c, y1: r, x2: c, y2: r + 1 };
}

export default function DotsAndBoxes() {
  const [game, setGame] = useState(() => load(ID, 'game', fresh(5, 'cpu')));
  const update = (g) => { setGame(g); save(ID, 'game', g); };
  const { state: s, mode } = game;
  const over = isOver(s);
  const cpuTurn = mode === 'cpu' && s.turn === 2 && !over;
  const [p1, p2] = [score(s, 1), score(s, 2)];

  function draw(line) {
    if (over || s.lines[line]) return;
    const state = play(s, line);
    const g = { ...game, state, last: line };
    if (isOver(state) && mode === 'cpu' && !g.recorded) {
      const mine = score(state, 1);
      recordResult(ID, mine > score(state, 2), mine);
      g.recorded = true;
    }
    update(g);
  }

  useEffect(() => {
    if (!cpuTurn) return;
    const t = setTimeout(() => draw(computerMove(s)), 450);
    return () => clearTimeout(t);
  }, [game]); // eslint-disable-line react-hooks/exhaustive-deps

  const names = mode === 'cpu' ? ['You', 'Computer'] : ['Player 1', 'Player 2'];
  const status = over
    ? p1 === p2 ? "It's a draw" : `${names[p1 > p2 ? 0 : 1]} ${mode === 'cpu' && p1 > p2 ? 'win' : 'wins'}!`
    : cpuTurn ? 'Computer is thinking…' : mode === 'cpu' ? 'Your turn' : `${names[s.turn - 1]}'s turn`;
  const size = (s.n - 1) * GAP + PAD * 2;
  const b = s.n - 1;

  return (
    <GameShell gameId={ID} title="Dots and Boxes" onNew={() => update(fresh(s.n, mode))} bestLabel="Most boxes"
      toolbar={<>
        <Segmented label="Opponent" value={mode} onChange={(m) => update(fresh(s.n, m))}
          options={[
            { value: 'cpu', label: 'vs Computer', tip: 'Play the computer. Starts a new game.' },
            { value: 'pvp', label: '2 players', tip: 'Two people take turns on this device. Starts a new game.' },
          ]} />
        <Segmented label="Board size" value={s.n} onChange={(n) => update(fresh(n, mode))}
          options={[4, 5, 6, 7].map((n) => ({ value: n, label: `${n}×${n}`, tip: `${n} by ${n} dots: ${(n - 1) ** 2} boxes. Starts a new game.` }))} />
      </>}
      howTo={<>
        <p>Take turns drawing a line between two neighbouring dots.</p>
        <ul>
          <li>Draw the fourth side of a box to claim it, then take another turn.</li>
          <li>The player with the most boxes when every line is drawn wins.</li>
          <li>Tip: avoid drawing the third side of a box, or your opponent will take it.</li>
          <li>Keyboard: Tab moves between lines, Enter or Space draws one.</li>
          <li>Sizes count dots. Stats count games against the computer.</li>
        </ul>
      </>}>
      <div className="db-score">
        <span className={`p1${s.turn === 1 && !over ? ' turn' : ''}`}>{names[0]} <b>{p1}</b></span>
        <span className={`p2${s.turn === 2 && !over ? ' turn' : ''}`}>{names[1]} <b>{p2}</b></span>
      </div>
      <p className="gm-status" role="status">{status}</p>
      <svg className="db-board" viewBox={`0 0 ${size} ${size}`} role="group" aria-label="Board">
        <g transform={`translate(${PAD} ${PAD})`}>
          {s.boxes.map((owner, i) => owner ? (
            <g key={i} className={`db-box p${owner}`}>
              <rect x={(i % b) * GAP + 6} y={Math.floor(i / b) * GAP + 6} width={GAP - 12} height={GAP - 12} rx="8" />
              <text x={(i % b) * GAP + GAP / 2} y={Math.floor(i / b) * GAP + GAP / 2}>{names[owner - 1][0]}</text>
            </g>
          ) : null)}
          {Array.from({ length: lineCount(s.n) }, (_, l) => {
            const e = ends(s.n, l), horiz = e.y1 === e.y2;
            const drawn = s.lines[l];
            const label = `Line from row ${e.y1 + 1} column ${e.x1 + 1} to row ${e.y2 + 1} column ${e.x2 + 1}`;
            return (
              <g key={l} className={`db-line${drawn ? ` drawn p${drawn}` : ''}${l === game.last ? ' last' : ''}`}
                tabIndex={drawn || over || cpuTurn ? -1 : 0} role="button" aria-label={label} aria-disabled={!!drawn}
                onClick={() => !cpuTurn && draw(l)}
                onKeyDown={(ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && !cpuTurn) { ev.preventDefault(); draw(l); } }}>
                <rect className="hit" x={horiz ? e.x1 * GAP + 14 : e.x1 * GAP - 28} y={horiz ? e.y1 * GAP - 28 : e.y1 * GAP + 14}
                  width={horiz ? GAP - 28 : 56} height={horiz ? 56 : GAP - 28} />
                <line x1={e.x1 * GAP} y1={e.y1 * GAP} x2={e.x2 * GAP} y2={e.y2 * GAP} />
              </g>
            );
          })}
          {Array.from({ length: s.n * s.n }, (_, i) => (
            <circle key={i} className="db-dot" cx={(i % s.n) * GAP} cy={Math.floor(i / s.n) * GAP} r="8" />
          ))}
        </g>
      </svg>
      {over && <Tooltip text="Start a new game with the same settings."><button type="button" className="gm-btn primary" onClick={() => update(fresh(s.n, mode))}>Play again</button></Tooltip>}
    </GameShell>
  );
}
