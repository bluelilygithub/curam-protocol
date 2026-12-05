import { describe, expect, it } from 'vitest';
import { computeUVs, overflowMm, toUV, netToSlab, type Cut, type V2 } from '../src/mapping';
import { buildIsland, buildStudio, cornerProfile, EDGE_IDS, PROFILES, fitCut, fitLength, ISLAND, P, profile, templateNet, unfold, type Built, type EdgeId } from '../src/geometry';

const slabs = [{ widthMm: 3200, heightMm: 1870 }, { widthMm: 3000, heightMm: 1900 }];
const cut: Cut = { x: 30, y: 435, rot: 0, fine: 0 };
const { D, H } = ISLAND, L = 2200;

/** Every vertex at a 3D point, with its net position. */
function at(b: Built, p: [number, number, number], tol = 1e-6) {
  const out: V2[] = [];
  for (let i = 0; i < b.pos.length / 3; i++) {
    if (Math.abs(b.pos[i * 3] - p[0]) < tol && Math.abs(b.pos[i * 3 + 1] - p[1]) < tol && Math.abs(b.pos[i * 3 + 2] - p[2]) < tol) out.push([b.net[i * 2], b.net[i * 2 + 1]]);
  }
  return out;
}
const vertsWhere = (b: Built, f: (x: number, y: number, z: number) => boolean) =>
  Array.from({ length: b.pos.length / 3 }, (_, i) => i).filter((i) => f(b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2]));

describe('scale', () => {
  it('a 100 mm move on the model is a 100 mm move on the slab, for both slabs and any rotation', () => {
    for (const slab of slabs) for (const c of [cut, { ...cut, rot: 1, fine: 3.5 }]) {
      const pivot: V2 = [1500, 500];
      const a = netToSlab([500, 300], c, pivot), b = netToSlab([600, 300], c, pivot);
      expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(100);
      const ua = toUV(netToSlab([500, 300], cut, pivot), slab), ub = toUV(netToSlab([600, 400], cut, pivot), slab);
      expect((ub[0] - ua[0]) * slab.widthMm).toBeCloseTo(100);
      expect((ua[1] - ub[1]) * slab.heightMm).toBeCloseTo(100);
    }
  });
});

describe('fold continuity', () => {
  it('the top surface and the waterfall face share the slab position along the corner', () => {
    const b = buildIsland(L, 'eased');
    for (const z of [P, D / 2, D - P]) {
      const nets = at(b, [L, H, z]);
      expect(nets.length).toBeGreaterThanOrEqual(2); // top quad and waterfall quad both have a vertex here
      for (const n of nets) { expect(n[0]).toBeCloseTo(L); expect(n[1]).toBeCloseTo(z); }
    }
  });

  it('the mitred apron face continues the top: depth d below the edge sits about d mm beyond it', () => {
    for (const id of ['mitred40', 'mitred60'] as EdgeId[]) {
      const pts = profile(id), u = unfold(pts);
      for (let i = 1; i < pts.length; i++) expect(Math.abs(u[i] - u[i - 1])).toBeLessThanOrEqual(Math.hypot(pts[i].o - pts[i - 1].o, pts[i].d - pts[i - 1].d) + 1e-9);
      const face = pts.map((p, i) => [p, u[i]] as const).filter(([p]) => p.o === 0 && p.d > 5);
      for (const [p, ui] of face) expect(Math.abs(ui - p.d)).toBeLessThan(1); // within the 1 mm arris
    }
  });

  it('the UV never jumps where a face switches from straight-down to the fold rule', () => {
    // every profile in the list (incl. shark nose, double pencil, mitred 20 and 100); laminated is tested on its own below
    for (const id of EDGE_IDS.filter((e) => PROFILES[e].kind !== 'laminated')) {
      const pts = profile(id), u = unfold(pts);
      for (let i = 1; i < pts.length; i++) { // each step on the slab is no longer than the step on the stone
        expect(u[i] - u[i - 1]).toBeGreaterThanOrEqual(0);
        expect(u[i] - u[i - 1]).toBeLessThanOrEqual(Math.hypot(pts[i].o - pts[i - 1].o, pts[i].d - pts[i - 1].d) + 1e-9);
      }
    }
    // full bullnose: the steepest faces use the vertical travel, the flattest the horizontal
    const pts = profile('fullBullnose'), u = unfold(pts);
    const i = pts.findIndex((p) => Math.abs(p.o) < 1e-9); // the outermost point, where the face is vertical
    expect(u[i + 1] - u[i]).toBeCloseTo(Math.abs(pts[i + 1].d - pts[i].d));
  });

  it('edge studio: the two edges share exact vertices on the 45° mitre (no gap, no overlap)', () => {
    const b = buildStudio('fullBullnose'), W = 600, pts = profile('fullBullnose');
    for (const p of pts) expect(at(b, [W + p.o, H - p.d, W + p.o]).length).toBeGreaterThanOrEqual(2);
    // and on the top surface the slab position is the same from both sides
    for (const n of at(b, [W - P, H, W - P])) { expect(n[0]).toBeCloseTo(W - P); expect(n[1]).toBeCloseTo(W - P); }
  });
});

describe('laminated apron', () => {
  it('the strip is taken from 600 mm away, so it does not continue the edge above', () => {
    const pts = profile('laminated40'), u = unfold(pts);
    const glue = pts.findIndex((p) => p.joint);
    const above = u[glue], below = u[glue + 1] + (pts[glue + 1].shift ?? 0);
    expect(pts[glue + 1].o).toBe(pts[glue].o); expect(pts[glue + 1].d).toBe(pts[glue].d); // same point in 3D
    expect(Math.abs(below - above)).toBeGreaterThan(500);
  });
});

describe('bookmatch', () => {
  it('the two halves of the top mirror each other across the seam', () => {
    const slab = slabs[0], { pivot, seamZ } = templateNet({ kind: 'island', L }, 'eased', true);
    const uv = computeUVs([1000, D / 2 - 120, 1000, D / 2 + 120, 1000, D / 2], cut, pivot, slab, seamZ);
    expect(uv[0]).toBeCloseTo(uv[2]); expect(uv[1]).toBeCloseTo(uv[3]);
    const plain = computeUVs([1000, D / 2], cut, pivot, slab, null);
    expect(uv[4]).toBeCloseTo(plain[0]); expect(uv[5]).toBeCloseTo(plain[1]);
  });

  it('the island mesh has vertices on the seam so the mirror interpolates correctly', () => {
    const b = buildIsland(L, 'eased');
    expect(vertsWhere(b, (x, y, z) => y === H && Math.abs(z - D / 2) < 1e-9).length).toBeGreaterThanOrEqual(2);
  });
});

describe('net inside the slab', () => {
  const slab = slabs[0];
  it('the default 2200 mm island fits on one slab; a 2400 mm one does not', () => {
    const fit = templateNet({ kind: 'island', L: 2200 }, 'eased', false);
    expect(overflowMm(fit.rects, { x: 10 - fit.rects[0][0], y: 435, rot: 0, fine: 0 }, fit.pivot, slab)).toBe(0);
    const big = templateNet({ kind: 'island', L: 2400 }, 'eased', false);
    expect(overflowMm(big.rects, { x: 10 - big.rects[0][0], y: 435, rot: 0, fine: 0 }, big.pivot, slab)).toBeGreaterThan(0);
  });

  it('a cut placed for a 60 mm apron fits every edge on the default island', () => {
    const wide = templateNet({ kind: 'island', L: 2200 }, 'mitred60', false), c = { x: 10 - wide.rects[0][0], y: 435, rot: 0, fine: 0 };
    for (const id of ['eased', 'fullBullnose', 'mitred60', 'laminated40'] as EdgeId[]) {
      const n = templateNet({ kind: 'island', L: 2200 }, id, false);
      expect(overflowMm(n.rects, c, n.pivot, slab)).toBe(0);
    }
  });

  it('moving the cut off the slab triggers the warning', () => {
    const n = templateNet({ kind: 'studio' }, 'eased', false);
    expect(overflowMm(n.rects, { x: 100, y: 100, rot: 0, fine: 0 }, n.pivot, slab)).toBe(0);
    expect(overflowMm(n.rects, { x: -40, y: 100, rot: 0, fine: 0 }, n.pivot, slab)).toBe(40);
  });

  it('past the slab edge the net continues (mirrored next slab), never tiled', () => {
    const [u] = toUV([slab.widthMm + 50, 0], slab);
    expect(u).toBeGreaterThan(1); // MirroredRepeatWrapping samples 50 mm back from the edge, not from the slab's start
  });
});

describe('default cut fits', () => {
  const real = [{ widthMm: 3200, heightMm: 1870 }, { widthMm: 3000, heightMm: 1900 }];
  for (const slab of real) it(`the default island and studio fit on a ${slab.widthMm} mm slab with no seam`, () => {
    const L = fitLength(slab, 2200);
    for (const edge of ['eased', 'mitred60', 'laminated40'] as EdgeId[]) {
      const t = { kind: 'island' as const, L }, net = templateNet(t, edge, false), { cut, fits } = fitCut(t, edge, slab);
      expect(fits).toBe(true);
      expect(overflowMm(net.rects, cut, net.pivot, slab)).toBe(0); // 0 overflow = the net never crosses a slab edge, so no seam
      const s = templateNet({ kind: 'studio' }, edge, false);
      expect(overflowMm(s.rects, fitCut({ kind: 'studio' }, edge, slab).cut, s.pivot, slab)).toBe(0);
    }
  });
  it('a net bigger than the slab reports it does not fit', () => expect(fitCut({ kind: 'island', L: 3600 }, 'eased', real[1]).fits).toBe(false));
});

describe('corner radius', () => {
  /** Vertices that share a 3D point near the top surface must share a slab position: the veins run on unbroken. */
  function topSeams(b: Built) {
    const seen = new Map<string, V2>(); let checked = 0;
    for (let i = 0; i < b.pos.length / 3; i++) {
      // the waterfall end (x near L) is a 45° fold where edge faces mirror by design; the corners under test are elsewhere
      if (b.pos[i * 3 + 1] < H - 0.5 || b.pos[i * 3] > L - 100) continue;
      const k = [0, 1, 2].map((j) => b.pos[i * 3 + j].toFixed(3)).join(), n: V2 = [b.net[i * 2], b.net[i * 2 + 1]], prev = seen.get(k);
      if (prev) { checked++; expect(n[0]).toBeCloseTo(prev[0], 6); expect(n[1]).toBeCloseTo(prev[1], 6); } else seen.set(k, n);
    }
    return checked;
  }
  for (const R of [50, 300]) for (const edge of ['eased', 'pencil', 'sharkNose', 'doublePencil'] as EdgeId[]) {
    it(`${R} mm, ${edge}: the top is continuous across the curve, the straight runs and the flat top`, () => {
      expect(topSeams(buildIsland(L, edge, R))).toBeGreaterThan(20);
      expect(topSeams(buildStudio(edge, R))).toBeGreaterThan(10);
    });
  }
  it('the curve follows the true radius, with the top-down projection on the flat top', () => {
    // at 135° round the front-left corner, where the 1 mm arris starts: the net is exactly the plan position
    const R = 300, t = Math.PI * 0.75, x = R + (R - 1) * Math.cos(t), z = D - R + (R - 1) * Math.sin(t);
    const near = at(buildIsland(L, 'eased', R), [x, H, z], 1e-3);
    expect(near.length).toBeGreaterThan(0);
    for (const n of near) { expect(n[0]).toBeCloseTo(x, 6); expect(n[1]).toBeCloseTo(z, 6); }
  });
});

describe('mitre on a curve (fabrication rule)', () => {
  it('triggers for every mitred apron with a radius, never for square corners or solid and laminated edges', () => {
    for (const id of EDGE_IDS) {
      expect(cornerProfile(id, 0).fallback).toBe(false);
      expect(cornerProfile(id, 50).fallback).toBe(PROFILES[id].kind === 'mitred');
    }
  });
  it('falls back to a laminated strip of the same depth on the curve', () => {
    const pts = cornerProfile('mitred100', 50).pts;
    expect(Math.max(...pts.map((p) => p.d))).toBe(100);
    expect(pts.some((p) => p.shift)).toBe(true); // the strip comes from elsewhere on the slab, as laminated does
    // built: near the rounded corner some vertices map 500+ mm away (the laminated strip); square corners have none
    const far = (b: Built) => Array.from({ length: b.pos.length / 3 }, (_, i) => i).some((i) =>
      b.pos[i * 3] < 60 && Math.hypot(b.net[i * 2] - b.pos[i * 3], b.net[i * 2 + 1] - b.pos[i * 3 + 2]) > 500);
    expect(far(buildIsland(L, 'mitred60', 50))).toBe(true);
    expect(far(buildIsland(L, 'mitred60', 0))).toBe(false);
  });
});
