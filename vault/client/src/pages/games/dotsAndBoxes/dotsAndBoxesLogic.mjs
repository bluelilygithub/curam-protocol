// A board of n×n dots has (n-1)×(n-1) boxes. Lines are numbered: all horizontal lines first, then vertical.

export const hLine = (n, r, c) => r * (n - 1) + c;
export const vLine = (n, r, c) => n * (n - 1) + r * n + c;
export const lineCount = (n) => 2 * n * (n - 1);

export const newGame = (n) => ({
  n, lines: Array(lineCount(n)).fill(0), boxes: Array((n - 1) ** 2).fill(0), turn: 1 });

/** The four lines around box (r, c). */
export const boxSides = (n, r, c) =>
  [hLine(n, r, c), hLine(n, r + 1, c), vLine(n, r, c), vLine(n, r, c + 1)];

/** Boxes (as indexes) touching a line: one on the edge, two inside. */
export function boxesOfLine(n, line) {
  const b = n - 1, out = [];
  if (line < n * b) {
    const r = Math.floor(line / b), c = line % b;
    if (r > 0) out.push((r - 1) * b + c);
    if (r < b) out.push(r * b + c);
  } else {
    const k = line - n * b, r = Math.floor(k / n), c = k % n;
    if (c > 0) out.push(r * b + c - 1);
    if (c < b) out.push(r * b + c);
  }
  return out;
}

const sidesDrawn = (s, box) => {
  const b = s.n - 1;
  return boxSides(s.n, Math.floor(box / b), box % b).filter((l) => s.lines[l]).length;
};

/** Draws a line. Closing a box scores it and the same player goes again. */
export function play(s, line) {
  if (s.lines[line]) return s;
  const next = { ...s, lines: [...s.lines], boxes: [...s.boxes] };
  next.lines[line] = s.turn;
  let closed = 0;
  for (const box of boxesOfLine(s.n, line)) {
    if (sidesDrawn(next, box) === 4) { next.boxes[box] = s.turn; closed++; }
  }
  if (!closed) next.turn = s.turn === 1 ? 2 : 1;
  return next;
}

export const isOver = (s) => s.lines.every(Boolean);
export const score = (s, p) => s.boxes.filter((b) => b === p).length;
const openLines = (s) => s.lines.flatMap((v, i) => (v ? [] : [i]));

/** Boxes a move closes straight away. */
const closes = (s, line) => boxesOfLine(s.n, line).filter((b) => sidesDrawn(s, b) === 3).length;
/** A move is unsafe if it draws the third side of a box, handing it to the other player. */
const givesAway = (s, line) => boxesOfLine(s.n, line).some((b) => sidesDrawn(s, b) === 2);

/** How many boxes the next player could grab in a row (greedy) after `line` is drawn. */
function chainAfter(s, line) {
  let t = play(s, line);
  const player = t.turn;
  let taken = 0;
  for (;;) {
    const grab = openLines(t).find((l) => closes(t, l) > 0);
    if (grab == null || t.turn !== player) return taken;
    taken += closes(t, grab);
    t = play(t, grab);
  }
}

/** Computer move: take a box if possible, else a safe line, else the line that gives away the fewest boxes. */
export function computerMove(s, rand = Math.random) {
  const open = openLines(s);
  const scoring = open.filter((l) => closes(s, l) > 0);
  if (scoring.length) return scoring.sort((a, b) => closes(s, b) - closes(s, a))[0];
  const safe = open.filter((l) => !givesAway(s, l));
  if (safe.length) return safe[Math.floor(rand() * safe.length)];
  return open.map((l) => ({ l, cost: chainAfter(s, l) })).sort((a, b) => a.cost - b.cost)[0].l;
}

/** Endpoints of a line in dot units (horizontal lines first, then vertical). */
export function lineEnds(n, line) {
  const b = n - 1;
  if (line < n * b) { const r = Math.floor(line / b), c = line % b; return { x1: c, y1: r, x2: c + 1, y2: r }; }
  const k = line - n * b, r = Math.floor(k / n), c = k % n;
  return { x1: c, y1: r, x2: c, y2: r + 1 };
}

/**
 * The undrawn line nearest a point (in dot units: dot (0,0) is the top left, neighbouring dots are 1 apart), or -1 if none is within
 * `maxDist`. A tap anywhere on the board picks a line, so on a phone every box is split into four large tap areas, one per side.
 */
export function nearestLine(n, lines, x, y, maxDist = 0.5) {
  let best = -1, bestD = maxDist;
  for (let l = 0; l < lines.length; l++) {
    if (lines[l]) continue;
    const e = lineEnds(n, l);
    // distance from the point to the segment (lines are always one unit long, across or down)
    const cx = Math.min(Math.max(x, e.x1), e.x2), cy = Math.min(Math.max(y, e.y1), e.y2);
    const d = Math.hypot(x - cx, y - cy);
    if (d < bestD) { bestD = d; best = l; }
  }
  return best;
}
