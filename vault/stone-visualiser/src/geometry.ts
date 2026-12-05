// Template geometry, built in millimetres with a net (slab) position stored on every vertex.
// Pure maths: scene.ts turns the arrays into three.js meshes; moving the cut only recomputes UVs from `net`.
//
// An edge is a 2D profile swept along a straight line. Profile points are (o, d): o = outward from the edge's nominal
// line (≤ 0), d = depth below the top surface. Each profile runs from the top surface P mm in, around the edge, to the
// underside P mm in, so the flat faces between edges are plain rectangles.
import { ShapeUtils, Vector2 } from 'three';
import { netToSlab, overflowMm, type Cut, type Rect, type Slab, type V2, type V3 } from './mapping';

export interface ProfilePt { o: number; d: number; shift?: number; joint?: boolean }
/** radius: plan radius (mm) of the free corners; 0 = square. The island's waterfall end always stays square. */
export type Template = { kind: 'island'; L: number; radius?: number } | { kind: 'studio'; radius?: number };
export const RADII = [0, 50, 300];

export const T = 20;                 // slab thickness
export const P = 25;                 // every profile starts and ends this far in from the edge
export const ISLAND = { D: 1000, H: 900 };
export const STUDIO = { W: 600, H: 900 };
const LAMINATE_OFFSET = -600;        // the laminated strip comes from 600 mm away on the slab (inward, so it stays on it)
const STEEP = Math.tan(60 * Math.PI / 180);

function arc(co: number, cd: number, r: number, a0: number, a1: number, n: number): ProfilePt[] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (a0 + (a1 - a0) * i / n) * Math.PI / 180;
    return { o: co + r * Math.cos(a), d: cd + r * Math.sin(a) };
  });
}
const corner = (o: number, d: number): ProfilePt[] => [{ o, d }, { o, d }]; // duplicated point = sharp crease
const bottomArris = (d = T) => arc(-1, d - 1, 1, 0, 90, 4);

const S0 = { o: -P, d: 0 }, E0 = { o: -P, d: T };
const easedTop = () => arc(-1, 1, 1, -90, 0, 4);
function mitred(A: number): ProfilePt[] {
  const top = easedTop(); top[2].joint = true; // the 45° joint runs along the arris
  return [S0, ...top, ...bottomArris(A), ...corner(-T, A), ...corner(-T, T), E0];
}
/** A strip of total depth A glued under an eased top, cut from LAMINATE_OFFSET away on the slab. Also the curve fallback. */
export function laminated(A: number): ProfilePt[] {
  const strip: ProfilePt[] = [{ o: 0, d: T }, ...bottomArris(A), ...corner(-P, A), { o: -P, d: T }];
  return [S0, ...easedTop(), { o: 0, d: T, joint: true }, ...strip.map((p) => ({ ...p, shift: LAMINATE_OFFSET }))];
}

type ProfileKind = 'solid' | 'mitred' | 'laminated';
interface ProfileDef { code: number; label: string; kind: ProfileKind; apron?: number; shape: () => ProfilePt[] }
/**
 * Every edge profile, in menu order. Adding one is one entry here: the menu, design code and fabrication rule read this list.
 * `code` is stored in design links: PERMANENT. Never renumber or reuse one; give a new profile the next unused number.
 * (Codes 1-9 match the menu positions SV1/SV2 links stored; see LEGACY_EDGES in designCode.ts.)
 */
export const PROFILES = {
  eased: { code: 1, label: 'Eased square (1 mm arris)', kind: 'solid', shape: () => [S0, ...easedTop(), ...bottomArris(), E0] },
  pencil: { code: 2, label: 'Pencil round (3 mm radius)', kind: 'solid', shape: () => [S0, ...arc(-3, 3, 3, -90, 0, 8), ...bottomArris(), E0] },
  doublePencil: { code: 11, label: 'Double pencil round (3 mm top and bottom)', kind: 'solid', shape: () => [S0, ...arc(-3, 3, 3, -90, 0, 8), ...arc(-3, T - 3, 3, 0, 90, 8), E0] },
  halfBullnose: { code: 3, label: 'Half bullnose', kind: 'solid', shape: () => [S0, ...arc(1 - T, T - 1, T - 1, -90, 0, 16), ...bottomArris(), E0] },
  fullBullnose: { code: 4, label: 'Full bullnose', kind: 'solid', shape: () => [S0, ...arc(-T / 2, T / 2, T / 2, -90, 90, 24), E0] },
  bevel: { code: 5, label: 'Bevel (10 mm × 45°)', kind: 'solid', shape: () => [S0, ...corner(-10, 0), ...corner(0, 10), ...bottomArris(), E0] },
  // approximate: a convex then a concave 5 mm quarter round over the top 10 mm
  ogee: { code: 6, label: 'Ogee (approximate shape)', kind: 'solid', shape: () => [S0, ...arc(-10, 5, 5, -90, 0, 8), ...arc(0, 5, 5, 180, 90, 8), ...bottomArris(), E0] },
  // square top, 9 mm visible front, underside cut back at 45°
  sharkNose: { code: 10, label: 'Shark nose (9 mm front, typical)', kind: 'solid', shape: () => [S0, ...easedTop(), ...corner(0, 9), ...corner(-11, T), E0] },
  mitred20: { code: 12, label: 'Mitred edge 20 mm', kind: 'mitred', apron: 20, shape: () => mitred(20) },
  mitred40: { code: 7, label: 'Mitred apron 40 mm', kind: 'mitred', apron: 40, shape: () => mitred(40) },
  mitred60: { code: 8, label: 'Mitred apron 60 mm', kind: 'mitred', apron: 60, shape: () => mitred(60) },
  mitred100: { code: 13, label: 'Mitred apron 100 mm', kind: 'mitred', apron: 100, shape: () => mitred(100) },
  laminated40: { code: 9, label: 'Laminated apron 40 mm', kind: 'laminated', apron: 40, shape: () => laminated(40) },
} satisfies Record<string, ProfileDef>;
export type EdgeId = keyof typeof PROFILES;
export const EDGE_IDS = Object.keys(PROFILES) as EdgeId[];

export const profile = (id: EdgeId): ProfilePt[] => PROFILES[id].shape();

/**
 * Fabrication rule: a mitre can't follow a curve. With a corner radius, a mitred edge keeps its mitre on the straight runs
 * and the curves are built as a laminated strip of the same depth (what a mason would make).
 */
export function cornerProfile(id: EdgeId, radius: number): { pts: ProfilePt[]; fallback: boolean } {
  const p: ProfileDef = PROFILES[id];
  return radius > 0 && p.kind === 'mitred' ? { pts: laminated(p.apron!), fallback: true } : { pts: p.shape(), fallback: false };
}

/**
 * Net distance out from the edge for each profile point. Faces flatter than 60° use the straight-down projection
 * (horizontal travel); steeper faces use the fold rule (vertical travel), so they show real texture instead of streaks.
 * Both are accumulated along the profile, so the UV never jumps where the rule switches.
 */
export function unfold(pts: ProfilePt[]): number[] {
  const u = [pts[0].o];
  for (let i = 1; i < pts.length; i++) {
    const dO = Math.abs(pts[i].o - pts[i - 1].o), dD = Math.abs(pts[i].d - pts[i - 1].d);
    u.push(u[i - 1] + (dD > STEEP * dO ? dD : dO));
  }
  return u;
}

/** How far past the edge the visible edge face reaches on the slab (for outlines and warnings). */
export function reach(pts: ProfilePt[]) {
  const u = unfold(pts);
  return Math.max(0, ...pts.map((p, i) => (p.o > -2 ? u[i] + (p.shift ?? 0) : 0)));
}

// ---- mesh builder ----

export interface Built { pos: number[]; nor: number[]; net: number[]; idx: number[]; lines: number[][]; bookLines: number[][] }
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const HAIR = 0.3; // mm: hairlines sit just off the surface

function builder(): Built & { vert(p: V3, n: V3, net: V2): number; tri(a: number, b: number, c: number): void } {
  const b: Built = { pos: [], nor: [], net: [], idx: [], lines: [], bookLines: [] };
  const P3 = (i: number): V3 => [b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2]];
  const N3 = (i: number): V3 => [b.nor[i * 3], b.nor[i * 3 + 1], b.nor[i * 3 + 2]];
  return Object.assign(b, {
    vert(p: V3, n: V3, net: V2) { b.pos.push(...p); b.nor.push(...n); b.net.push(...net); return b.pos.length / 3 - 1; },
    tri(i: number, j: number, k: number) { // wind so the face points the way its vertex normals do
      const f = cross(sub(P3(j), P3(i)), sub(P3(k), P3(i)));
      if (dot(f, f) < 1e-12) return;
      b.idx.push(...(dot(f, add(add(N3(i), N3(j)), N3(k))) >= 0 ? [i, j, k] : [i, k, j]));
    },
  });
}
type B = ReturnType<typeof builder>;

type Mitre = 'h' | 'v' | 'flat'; // h: 45° corner in plan; v: 45° fold (waterfall); flat: square cut
interface Edge {
  origin: V3; A: V3; O: V3; Dn: V3; len: number; start: Mitre; end: Mitre; mid?: number[];
  netO: V2; netA: V2; netN: V2; line?: 'start' | 'end'; cap?: 'start';
}

/** Mitred ends move each profile point along the edge so two edges meeting at 90° share the exact same vertices. */
function along(m: Mitre, atEnd: boolean, p: ProfilePt) {
  const k = atEnd ? 1 : -1;
  return m === 'h' ? k * p.o : m === 'v' ? -k * p.d : 0;
}

/** Each profile point's normal as (outward, down) components. */
function profileNormals(pts: ProfilePt[]): V2[] {
  return pts.map((p, i) => {
    let no = 0, nd = 0;
    for (const [q, r] of [[pts[i - 1], p], [p, pts[i + 1]]]) {
      if (!q || !r) continue;
      const to = r.o - q.o, td = r.d - q.d, l = Math.hypot(to, td);
      if (l > 1e-9) { no += td / l; nd += -to / l; }
    }
    const l = Math.hypot(no, nd) || 1;
    return [no / l, nd / l];
  });
}

/** Faces between consecutive rings of profile points. */
function skin(b: B, pts: ProfilePt[], rings: { idx: number }[][]) {
  for (let r = 0; r + 1 < rings.length; r++) for (let i = 0; i + 1 < pts.length; i++) {
    if (pts[i].o === pts[i + 1].o && pts[i].d === pts[i + 1].d) continue;
    const [a, c, d, f] = [rings[r][i].idx, rings[r + 1][i].idx, rings[r + 1][i + 1].idx, rings[r][i + 1].idx];
    b.tri(a, c, d); b.tri(a, d, f);
  }
}

/**
 * A profile swept round a plan curve: centre c (at the top surface), radius R, from angle a0 to a1 (radians, in x-z).
 * Net: the slab position at (R + unfold) out along the radius, the same rule as straight edges measured from the centre,
 * so the curve meets the straight runs on identical UVs. joints: hairlines at both ends (a glued joint, fallback only).
 */
function cornerSweep(b: B, pts: ProfilePt[], c: V3, R: number, a0: number, a1: number, joints: boolean) {
  const u = unfold(pts), nn = profileNormals(pts), down: V3 = [0, -1, 0];
  const steps = Math.max(8, Math.ceil(R / 10));
  const rings = Array.from({ length: steps + 1 }, (_, k) => {
    const t = a0 + (a1 - a0) * k / steps, O: V3 = [Math.cos(t), 0, Math.sin(t)];
    return pts.map((p, i) => {
      const pos = add(add(c, O, R + p.o), down, p.d), out = R + u[i] + (p.shift ?? 0), n = normalise(add(scale(O, nn[i][0]), down, nn[i][1]));
      return { pos, n, idx: b.vert(pos, n, [c[0] + out * O[0], c[2] + out * O[2]]) };
    });
  });
  skin(b, pts, rings);
  if (joints) for (const ring of [rings[0], rings[steps]]) b.lines.push(ring.flatMap((v) => add(v.pos, v.n, HAIR)));
}

function sweep(b: B, pts: ProfilePt[], e: Edge) {
  const u = unfold(pts);
  const nrm = profileNormals(pts).map(([no, nd]) => normalise(add(scale(e.O, no), e.Dn, nd)));
  const ringAt = [(p: ProfilePt) => along(e.start, false, p), ...(e.mid ?? []).map((m) => () => m), (p: ProfilePt) => e.len + along(e.end, true, p)];
  const rings = ringAt.map((f) => pts.map((p, i) => {
    const a = f(p);
    const pos = add(add(add(e.origin, e.A, a), e.O, p.o), e.Dn, p.d);
    const out = u[i] + (p.shift ?? 0);
    const net: V2 = [e.netO[0] + a * e.netA[0] + out * e.netN[0], e.netO[1] + a * e.netA[1] + out * e.netN[1]];
    return { pos, idx: b.vert(pos, nrm[i], net), net };
  }));
  skin(b, pts, rings);
  const hair = (ring: typeof rings[0]) => ring.flatMap((v, i) => add(v.pos, nrm[i], HAIR));
  if (e.line) b.lines.push(hair(rings[e.line === 'start' ? 0 : rings.length - 1]));
  pts.forEach((p, i) => { if (p.joint) b.lines.push([...add(rings[0][i].pos, nrm[i], HAIR), ...add(rings[rings.length - 1][i].pos, nrm[i], HAIR)]); });
  if (e.cap) { // close the square-cut end with the profile's own outline
    const keep = pts.map((_, i) => i).filter((i) => i === 0 || pts[i].o !== pts[i - 1].o || pts[i].d !== pts[i - 1].d);
    const outline = keep.map((i) => new Vector2(pts[i].o, pts[i].d));
    const n = scale(e.A, -1);
    const ids = keep.map((i) => b.vert(rings[0][i].pos, n, rings[0][i].net));
    for (const [i, j, k] of ShapeUtils.triangulateShape(outline, [])) b.tri(ids[i], ids[j], ids[k]);
  }
}
function scale(a: V3, k: number): V3 { return [a[0] * k, a[1] * k, a[2] * k]; }
function normalise(a: V3): V3 { const l = Math.hypot(...a) || 1; return scale(a, 1 / l); }

/** A flat rectangle; `net` maps a 3D corner to its net position. */
function quad(b: B, c: V3[], n: V3, net: (p: V3) => V2) {
  const ids = c.map((p) => b.vert(p, n, net(p)));
  b.tri(ids[0], ids[1], ids[2]); b.tri(ids[0], ids[2], ids[3]);
}

/** A flat polygon (x-z outline) at height y; net = (x, z). */
function flat(b: B, outline: V2[], y: number, n: V3) {
  const ids = outline.map(([x, z]) => b.vert([x, y, z], n, [x, z]));
  for (const [i, j, k] of ShapeUtils.triangulateShape(outline.map(([x, z]) => new Vector2(x, z)), [])) b.tri(ids[i], ids[j], ids[k]);
}
/** Points of a quarter arc in plan (radius r about cx, cz), from angle a0 to a1 in degrees. */
function planArc(cx: number, cz: number, r: number, a0: number, a1: number): V2[] {
  const n = Math.max(8, Math.ceil(r / 10));
  return Array.from({ length: n + 1 }, (_, i) => { const t = (a0 + (a1 - a0) * i / n) * Math.PI / 180; return [cx + r * Math.cos(t), cz + r * Math.sin(t)] as V2; });
}

/**
 * Waterfall island: x along the length (0..L), y up, z across the depth (0 back .. D front).
 * Net: the top is (x, z); the waterfall panel continues past the top's end edge, net X = L + (H − y).
 * Top and waterfall are two plates mitred at 45° along x = L − (H − y); their edges are mitred where they meet.
 */
export function buildIsland(L: number, edge: EdgeId, R = 0): Built {
  const { D, H } = ISLAND, pts = profile(edge), b = builder();
  const down: V3 = [0, -1, 0], inward: V3 = [-1, 0, 0];
  if (R > 0) { // left-end corners rounded: straight runs stop square where the curves take over
    const cp = cornerProfile(edge, R);
    sweep(b, pts, { origin: [R, H, D], A: [1, 0, 0], O: [0, 0, 1], Dn: down, len: L - R, start: 'flat', end: 'v', netO: [R, D], netA: [1, 0], netN: [0, 1], line: 'end' });
    sweep(b, pts, { origin: [L, H, 0], A: [-1, 0, 0], O: [0, 0, -1], Dn: down, len: L - R, start: 'v', end: 'flat', netO: [L, 0], netA: [-1, 0], netN: [0, -1], line: 'start' });
    sweep(b, pts, { origin: [0, H, D - R], A: [0, 0, -1], O: [-1, 0, 0], Dn: down, len: D - 2 * R, start: 'flat', end: 'flat', mid: [D / 2 - R], netO: [0, D - R], netA: [0, -1], netN: [-1, 0] });
    cornerSweep(b, cp.pts, [R, H, D - R], R, Math.PI / 2, Math.PI, cp.fallback);
    cornerSweep(b, cp.pts, [R, H, R], R, Math.PI, Math.PI * 1.5, cp.fallback);
  } else {
    sweep(b, pts, { origin: [0, H, D], A: [1, 0, 0], O: [0, 0, 1], Dn: down, len: L, start: 'h', end: 'v', netO: [0, D], netA: [1, 0], netN: [0, 1], line: 'end' });
    sweep(b, pts, { origin: [L, H, 0], A: [-1, 0, 0], O: [0, 0, -1], Dn: down, len: L, start: 'v', end: 'h', netO: [L, 0], netA: [-1, 0], netN: [0, -1], line: 'start' });
    sweep(b, pts, { origin: [0, H, D], A: [0, 0, -1], O: [-1, 0, 0], Dn: down, len: D, start: 'h', end: 'h', mid: [D / 2], netO: [0, D], netA: [0, -1], netN: [-1, 0] });
  }
  sweep(b, pts, { origin: [L, H, D], A: [0, -1, 0], O: [0, 0, 1], Dn: inward, len: H, start: 'v', end: 'flat', netO: [L, D], netA: [1, 0], netN: [0, 1] });
  sweep(b, pts, { origin: [L, H, 0], A: [0, -1, 0], O: [0, 0, -1], Dn: inward, len: H, start: 'v', end: 'flat', netO: [L, 0], netA: [1, 0], netN: [0, -1] });
  const fallNet = (p: V3): V2 => [L + H - p[1], p[2]];
  // top and underside: the area inside the profiles, split at the bookmatch seam so mirrored UVs interpolate right
  for (const [y, xr, n] of [[H, L, [0, 1, 0]], [H - T, L - T, [0, -1, 0]]] as [number, number, V3][]) {
    const back: V2[] = R > 0 ? planArc(R, R, R - P, 180, 270) : [[P, P]];
    const front: V2[] = R > 0 ? planArc(R, D - R, R - P, 90, 180) : [[P, D - P]];
    flat(b, [[xr, D / 2], [xr, D - P], ...front, [P, D / 2]], y, n);
    flat(b, [[P, D / 2], ...back, [xr, P], [xr, D / 2]], y, n);
  }
  for (const [z0, z1] of [[P, D / 2], [D / 2, D - P]]) {
    quad(b, [[L, 0, z0], [L, H, z0], [L, H, z1], [L, 0, z1]], [1, 0, 0], fallNet);
    quad(b, [[L - T, 0, z0], [L - T, H - T, z0], [L - T, H - T, z1], [L - T, 0, z1]], [-1, 0, 0], fallNet);
  }
  b.bookLines.push([0, H + HAIR, D / 2, L, H + HAIR, D / 2], [L + HAIR, H, D / 2, L + HAIR, 0, D / 2]);
  return b;
}

/** Edge studio: a 600 × 600 mm benchtop corner at (W, H, W); the front and side edges are mitred at 45° in plan, or rounded. */
export function buildStudio(edge: EdgeId, R = 0): Built {
  const { W, H } = STUDIO, pts = profile(edge), b = builder();
  const down: V3 = [0, -1, 0], end: Mitre = R > 0 ? 'flat' : 'h';
  sweep(b, pts, { origin: [0, H, W], A: [1, 0, 0], O: [0, 0, 1], Dn: down, len: W - R, start: 'flat', end, netO: [0, W], netA: [1, 0], netN: [0, 1], line: R > 0 ? undefined : 'end', cap: 'start' });
  sweep(b, pts, { origin: [W, H, 0], A: [0, 0, 1], O: [1, 0, 0], Dn: down, len: W - R, start: 'flat', end, netO: [W, 0], netA: [0, 1], netN: [1, 0], cap: 'start' });
  if (R > 0) { const cp = cornerProfile(edge, R); cornerSweep(b, cp.pts, [W - R, H, W - R], R, 0, Math.PI / 2, cp.fallback); }
  const net = (p: V3): V2 => [p[0], p[2]], w = W - P;
  const outline: V2[] = [[0, 0], [w, 0], ...(R > 0 ? planArc(W - R, W - R, R - P, 0, 90) : [[w, w] as V2]), [0, w]];
  flat(b, outline, H, [0, 1, 0]);
  flat(b, outline, H - T, [0, -1, 0]);
  quad(b, [[0, H - T, 0], [0, H, 0], [0, H, w], [0, H - T, w]], [-1, 0, 0], net);
  quad(b, [[0, H - T, 0], [w, H - T, 0], [w, H, 0], [0, H, 0]], [0, 0, -1], net);
  return b;
}

export const build = (t: Template, edge: EdgeId) => (t.kind === 'island' ? buildIsland(t.L, edge, t.radius ?? 0) : buildStudio(edge, t.radius ?? 0));

/** The net's footprint on the slab (what the slab map outlines), its rotation pivot, and the bookmatch seam. */
export function templateNet(t: Template, edge: EdgeId, bookmatched: boolean) {
  const m = reach(profile(edge));
  if (t.kind === 'studio') {
    const s = STUDIO.W + m;
    return { rects: [[0, 0, s, s]] as Rect[], pivot: [s / 2, s / 2] as V2, seamZ: null };
  }
  const { D, H } = ISLAND, z1 = bookmatched ? D / 2 : D + m;
  return {
    rects: [[-m, -m, t.L, z1], [t.L, -m, t.L + H, z1]] as Rect[],
    pivot: [(t.L + H - m) / 2, D / 2] as V2,
    seamZ: bookmatched ? D / 2 : null,
  };
}

/**
 * A cut that puts the whole net on the slab, if one exists: no rotation first, then a quarter turn.
 * The island sits 10 mm in from the slab's left edge (the cleanest end of most photos); the studio is centred.
 * fits = false means no placement works (the net is bigger than the slab): the cut is then centred and a seam shows.
 */
export function fitCut(t: Template, edge: EdgeId, slab: Slab): { cut: Cut; fits: boolean } {
  const { rects, pivot } = templateNet(t, edge, false);
  let first: Cut | null = null;
  for (const rot of [0, 1]) {
    const pts = rects.flatMap(([x0, z0, x1, z1]) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as V2[]).map((p) => netToSlab(p, { x: 0, y: 0, rot, fine: 0 }, pivot));
    const minX = Math.min(...pts.map((p) => p[0])), maxX = Math.max(...pts.map((p) => p[0]));
    const minY = Math.min(...pts.map((p) => p[1])), maxY = Math.max(...pts.map((p) => p[1]));
    const w = maxX - minX, h = maxY - minY;
    const x = t.kind === 'island' && w + 10 <= slab.widthMm ? 10 - minX : (slab.widthMm - w) / 2 - minX;
    const cut = { x: Math.round(x), y: Math.round((slab.heightMm - h) / 2 - minY), rot, fine: 0 };
    if (overflowMm(rects, cut, pivot, slab) === 0) return { cut, fits: true };
    first ??= cut;
  }
  return { cut: first!, fits: false };
}

/** The longest island (up to `want`, in 100 mm steps, at least 1800) whose net fits on the slab with the widest edge. */
export function fitLength(slab: Slab, want: number): number {
  for (let L = want; L >= 1800; L -= 100) if (fitCut({ kind: 'island', L }, 'mitred60', slab).fits) return L;
  return 1800;
}
