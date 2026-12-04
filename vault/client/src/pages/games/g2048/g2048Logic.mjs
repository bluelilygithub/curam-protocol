export const SIZE = 4;

let nextId = 1;

/** Slides every tile one way. Equal neighbours merge once per move. */
export function move(tiles, dir) {
  const live = tiles.filter((t) => !t.gone).map((t) => ({ ...t, merged: false }));
  const out = [];
  let score = 0, moved = false;
  for (let line = 0; line < SIZE; line++) {
    // cells of this line, starting at the edge the tiles slide towards
    const cells = [0, 1, 2, 3].map((k) =>
      dir === 'left' ? [line, k] : dir === 'right' ? [line, 3 - k] : dir === 'up' ? [k, line] : [3 - k, line]);
    let pos = 0;
    let last = null;
    for (const [r, c] of cells) {
      const t = live.find((x) => x.r === r && x.c === c);
      if (!t) continue;
      if (last && last.value === t.value && !last.merged) {
        last.value *= 2;
        last.merged = true;
        score += last.value;
        out.push({ ...t, r: last.r, c: last.c, gone: true });
        moved = true;
      } else {
        const [nr, nc] = cells[pos++];
        if (nr !== r || nc !== c) moved = true;
        last = { ...t, r: nr, c: nc };
        out.push(last);
      }
    }
  }
  return { tiles: out, score, moved };
}

/** Adds a 2 (90%) or 4 (10%) on a random empty cell. */
export function spawn(tiles, rand = Math.random) {
  const live = tiles.filter((t) => !t.gone);
  const empty = [];
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) if (!live.some((t) => t.r === r && t.c === c)) empty.push([r, c]);
  if (!empty.length) return tiles;
  const [r, c] = empty[Math.floor(rand() * empty.length)];
  return [...tiles, { id: nextId++, value: rand() < 0.9 ? 2 : 4, r, c }];
}

export const canMove = (tiles) => (['left', 'right', 'up', 'down'] ).some((d) => move(tiles, d).moved);

export const newBoard = (rand = Math.random) => spawn(spawn([], rand), rand);

/** Plain number grid, handy for tests and checks. */
export function toGrid(tiles) {
  const g = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
  for (const t of tiles) if (!t.gone) g[t.r][t.c] = t.value;
  return g;
}

export function fromGrid(grid) {
  return grid.flatMap((row, r) => row.flatMap((value, c) => (value ? [{ id: nextId++, value, r, c }] : [])));
}

/** Keeps new ids above any loaded from storage. */
export const syncIds = (tiles) => { nextId = Math.max(nextId, ...tiles.map((t) => t.id + 1)); };
