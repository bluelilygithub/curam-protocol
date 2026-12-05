// How a point on a finished piece finds its place on the slab photo. Millimetres everywhere.
//
// Every template is a flat "net" laid on the slab (net X along the slab's width, net Z down the photo), then folded
// into 3D. The cut places the whole net on the slab: rotate it about `pivot` (90° steps plus a fine angle), then shift.

export interface Slab { widthMm: number; heightMm: number }
/** x, y: shift on the slab (mm). rot: quarter turns. fine: extra degrees. */
export interface Cut { x: number; y: number; rot: number; fine: number }
export type V2 = [number, number];
export type V3 = [number, number, number];
/** A piece's footprint in the net: [x0, z0, x1, z1] mm. */
export type Rect = [number, number, number, number];

export function netToSlab(net: V2, cut: Cut, pivot: V2): V2 {
  const a = ((((cut.rot % 4) + 4) % 4) * 90 + cut.fine) * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a), dx = net[0] - pivot[0], dz = net[1] - pivot[1];
  return [cut.x + pivot[0] + c * dx - s * dz, cut.y + pivot[1] + s * dx + c * dz];
}

/** Slab mm to texture UV. Past the slab edge the texture wraps mirrored: the next slab in the bundle continues the net. */
export function toUV(p: V2, slab: Slab): V2 {
  return [p[0] / slab.widthMm, 1 - p[1] / slab.heightMm];
}

/** Bookmatch: the front half of the top (net Z past the seam) takes the mirror image of the back half. */
export function bookmatch(net: V2, seamZ: number): V2 {
  return net[1] > seamZ ? [net[0], 2 * seamZ - net[1]] : net;
}

/** UVs for a whole mesh from its stored net positions. This is all that runs when the cut moves. */
export function computeUVs(net: ArrayLike<number>, cut: Cut, pivot: V2, slab: Slab, seamZ: number | null, out: Float32Array<ArrayBufferLike> = new Float32Array(net.length)) {
  for (let k = 0; k < net.length; k += 2) {
    let n: V2 = [net[k], net[k + 1]];
    if (seamZ !== null) n = bookmatch(n, seamZ);
    const [u, v] = toUV(netToSlab(n, cut, pivot), slab);
    out[k] = u; out[k + 1] = v;
  }
  return out;
}

/** How far (mm) the worst corner of any piece sits outside the slab. 0 means everything fits. */
export function overflowMm(rects: Rect[], cut: Cut, pivot: V2, slab: Slab): number {
  let worst = 0;
  for (const [x0, z0, x1, z1] of rects) for (const c of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as V2[]) {
    const [x, y] = netToSlab(c, cut, pivot);
    worst = Math.max(worst, -x, x - slab.widthMm, -y, y - slab.heightMm);
  }
  return Math.round(worst);
}
