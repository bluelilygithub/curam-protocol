// The design code: every control that changes the view, packed into ?d= so a link reopens exactly the same view.
// Rule: a new control gets a field in Design (tests/designCode.test.ts fails until it also has a sample in SAMPLES).
// Lists below are APPEND-ONLY: codes store the index, so reordering would break old links. Modelled on Cellar's CL1 code.
// SV1 = 13 values. SV2 = the same 13, optionally followed by the free camera (6 values, cm).
// SV3 = edge stored as its permanent PROFILES code (not a menu position), plus the corner radius; camera optional (14 or 20).
// SV1 and SV2 links still open: their edge position maps through LEGACY_EDGES, radius square.
import { PROFILES, RADII, type EdgeId, type Template } from './geometry';
import type { Finish, LightPreset, ViewPreset } from './scene';
import type { Cut } from './mapping';

/** cam: camera position then target, in whole centimetres; null = the view preset's camera. */
export type Design = {
  slab: string; kind: Template['kind']; edge: EdgeId; finish: Finish; light: LightPreset; bookmatch: boolean;
  cut: Cut; view: ViewPreset; L: number; radius: number; cam: number[] | null;
};

const KINDS: Template['kind'][] = ['island', 'studio'];
// SV1/SV2 stored the edge's menu position at the time. FROZEN: never change this list.
export const LEGACY_EDGES: EdgeId[] = ['eased', 'pencil', 'halfBullnose', 'fullBullnose', 'bevel', 'ogee', 'mitred40', 'mitred60', 'laminated40'];
const BY_CODE = new Map(Object.entries(PROFILES).map(([id, p]) => [p.code as number, id as EdgeId]));
const FINISHES: Finish[] = ['honed', 'polished'];
const LIGHTS: LightPreset[] = ['daylight', 'evening', 'raking', 'low'];
const VIEWS: ViewPreset[] = ['front', 'corner', 'edge', 'top'];

const clamp = (n: unknown, lo: number, hi: number, step: number, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n / step) * step)) : fallback;
const pick = <T>(list: T[], i: unknown, fallback: T) => (Number.isInteger(i) && list[i as number] !== undefined ? list[i as number] : fallback);

const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/'));

/** slabIds = the app's slab ids in slabs.json order (also append-only). */
export function encodeDesign(d: Design, slabIds: string[]): string {
  const a = [3, Math.max(0, slabIds.indexOf(d.slab)), KINDS.indexOf(d.kind), PROFILES[d.edge].code,
    FINISHES.indexOf(d.finish), LIGHTS.indexOf(d.light), d.bookmatch ? 1 : 0, Math.round(d.cut.x), Math.round(d.cut.y), d.cut.rot, d.cut.fine,
    VIEWS.indexOf(d.view), d.L, d.radius, ...(d.cam ? d.cam.map(Math.round) : [])];
  return 'SV3.' + b64url(JSON.stringify(a));
}

/** Never trusted: anything malformed or from an unknown version gives null; each value out of range is clamped or set to its default. */
export function decodeDesign(code: string | null, slabIds: string[], defaults: Design): Design | null {
  if (!code || code.length > 400) return null;
  const version = ({ 'SV1.': 1, 'SV2.': 2, 'SV3.': 3 } as Record<string, number>)[code.slice(0, 4)];
  if (!version) return null;
  let a: unknown;
  try { a = JSON.parse(unb64url(code.slice(4))); } catch { return null; }
  const base = version === 3 ? 14 : 13; // SV3 adds the radius
  if (!Array.isArray(a) || a[0] !== version || !(a.length === base || (version > 1 && a.length === base + 6))) return null;
  const d = defaults;
  const edge = version === 3 ? BY_CODE.get(a[3]) ?? d.edge : pick(LEGACY_EDGES, a[3], d.edge);
  const radius = version === 3 && RADII.includes(a[13]) ? a[13] : 0;
  // camera within 9 m of the origin and above the floor; OrbitControls then enforces its own distance and angle limits
  const cam = a.length === base + 6 ? a.slice(base).map((v, i) => clamp(v, i % 3 === 1 ? (i < 3 ? 1 : 0) : -900, 900, 1, 0)) : null;
  return {
    slab: pick(slabIds, a[1], d.slab), kind: pick(KINDS, a[2], d.kind), edge,
    finish: pick(FINISHES, a[4], d.finish), light: pick(LIGHTS, a[5], d.light), bookmatch: a[6] === 1,
    cut: { x: clamp(a[7], -10000, 10000, 1, d.cut.x), y: clamp(a[8], -10000, 10000, 1, d.cut.y), rot: ((clamp(a[9], -1e6, 1e6, 1, 0) % 4) + 4) % 4, fine: clamp(a[10], -10, 10, 0.5, 0) },
    view: pick(VIEWS, a[11], d.view), L: clamp(a[12], 1800, 3600, 100, d.L), radius, cam,
  };
}
