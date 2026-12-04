export const COLS = 7;
export const ROWS = 6;

 // row-major, row 0 at the top

export const emptyBoard = () => Array(COLS * ROWS).fill(0);
export const at = (r, c) => r * COLS + c;

/** Row a disc dropped in `col` lands on, or -1 if the column is full. */
export function landingRow(board, col) {
  for (let r = ROWS - 1; r >= 0; r--) if (board[at(r, col)] === 0) return r;
  return -1;
}

export function drop(board, col, player) {
  const r = landingRow(board, col);
  if (r < 0) throw new Error('column full');
  const next = [...board];
  next[at(r, col)] = player;
  return next;
}

// Every run of 4 cells on the board, computed once.
const LINES = [];
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const line = [0, 1, 2, 3].map((k) => [r + dr * k, c + dc * k]);
    if (line.every(([y, x]) => y >= 0 && y < ROWS && x >= 0 && x < COLS)) LINES.push(line.map(([y, x]) => at(y, x)));
  }
}

/** The four winning cells, or null. */
export function winningLine(board) {
  return LINES.find((l) => board[l[0]] !== 0 && l.every((i) => board[i] === board[l[0]])) ?? null;
}

export const isFull = (board) => board.every((c) => c !== 0);
export const validMoves = (board) => [3, 2, 4, 1, 5, 0, 6].filter((c) => board[c] === 0); // centre first

/** Heuristic: rewards open runs of 2 and 3 and the centre column. */
function evaluate(board, me) {
  const them = me === 1 ? 2 : 1;
  let score = 0;
  for (let r = 0; r < ROWS; r++) score += (board[at(r, 3)] === me ? 3 : board[at(r, 3)] === them ? -3 : 0);
  for (const l of LINES) {
    let m = 0, t = 0;
    for (const i of l) { if (board[i] === me) m++; else if (board[i] === them) t++; }
    if (m && t) continue;
    score += m === 3 ? 5 : m === 2 ? 2 : 0;
    score -= t === 3 ? 4 : t === 2 ? 2 : 0;
  }
  return score;
}

/** Minimax with alpha-beta pruning. Returns the best column for `me` searching `depth` plies. */
export function bestMove(board, me, depth) {
  const them = me === 1 ? 2 : 1;
  const search = (b, d, alpha, beta, maximising) => {
    const win = winningLine(b);
    if (win) return (b[win[0]] === me ? 1 : -1) * (100000 + d); // sooner wins score higher
    if (d === 0 || isFull(b)) return evaluate(b, me);
    let best = maximising ? -Infinity : Infinity;
    for (const c of validMoves(b)) {
      const v = search(drop(b, c, maximising ? me : them), d - 1, alpha, beta, !maximising);
      if (maximising) { best = Math.max(best, v); alpha = Math.max(alpha, v); }
      else { best = Math.min(best, v); beta = Math.min(beta, v); }
      if (alpha >= beta) break;
    }
    return best;
  };
  let bestCol = validMoves(board)[0], bestScore = -Infinity;
  for (const c of validMoves(board)) {
    const v = search(drop(board, c, me), depth - 1, -Infinity, Infinity, false);
    if (v > bestScore) { bestScore = v; bestCol = c; }
  }
  return bestCol;
}

export const LEVELS = { easy: 2, medium: 4, hard: 8 } ;

/** Computer move for a level. Easy also plays a random move a third of the time. */
export function computerMove(board, me, level, rand = Math.random) {
  const moves = validMoves(board);
  if (level === 'easy' && rand() < 0.35) return moves[Math.floor(rand() * moves.length)];
  return bestMove(board, me, LEVELS[level]);
}
