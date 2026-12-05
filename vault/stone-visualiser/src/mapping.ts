// How a point on a finished piece finds its place on the slab photo. Millimetres everywhere.
//
// Island local frame: x along the length (0..L), y up (floor 0, top surface H), z across the depth (0 back .. D front).
// The net on the slab: the top's back-left corner sits at (cut.x, cut.y) on the slab (x right, y down the photo),
// the top occupies L x D, and the waterfall panel continues past the top's end edge (net X > L) as if folded down.

export interface Slab { widthMm: number; heightMm: number }
export interface Island { L: number; D: number; H: number; T: number }
export interface Cut { x: number; y: number }
export type Piece = 'top' | 'waterfall';

/** Net position (mm, relative to the cut) of a vertex. Edge faces take the slab just beyond the edge, `depth` mm out. */
export function netPos(piece: Piece, island: Island, p: [number, number, number], n: [number, number, number]): [number, number] {
  const [x, y, z] = p;
  if (piece === 'top') {
    const d = Math.max(0, island.H - y); // depth below the top surface
    return [x + n[0] * d, z + n[2] * d];
  }
  // The waterfall panel is a plate whose face is the outer end (x = L); s is how far into the plate the point is.
  const s = Math.max(0, island.L - x);
  return [island.L + (island.H - y), z + n[2] * s];
}

/** Net position to texture UV. Past the slab edge the texture wraps mirrored: the next slab in the bundle, bookmatched. */
export function toUV(net: [number, number], cut: Cut, slab: Slab): [number, number] {
  return [(cut.x + net[0]) / slab.widthMm, 1 - (cut.y + net[1]) / slab.heightMm];
}

/** Height above the floor (mm) where the net crosses the slab's far edge on the waterfall, or null if it fits on one slab. */
export function waterfallSeamY(island: Island, cut: Cut, slab: Slab): number | null {
  const d = slab.widthMm - cut.x - island.L;
  return d > 0 && d < island.H ? island.H - d : null;
}

/** Pieces that run past the slab's edges (the screen warns). */
export function netOverflow(island: Island, cut: Cut, slab: Slab) {
  return {
    length: cut.x + island.L + island.H - slab.widthMm, // > 0: the waterfall runs onto a second slab
    depth: Math.max(-cut.y, cut.y + island.D - slab.heightMm), // > 0: the top runs off the slab's long edges
  };
}
