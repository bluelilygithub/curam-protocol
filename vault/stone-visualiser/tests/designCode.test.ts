import { describe, expect, it } from 'vitest';
import { decodeDesign, encodeDesign, LEGACY_EDGES, type Design } from '../src/designCode';
import { EDGE_IDS, PROFILES } from '../src/geometry';

const IDS = ['breccia-savoia-bl52861', 'emperador-silver-dark-bl13061'];
const D: Design = { slab: IDS[0], kind: 'island', edge: 'eased', finish: 'honed', light: 'daylight', bookmatch: false, cut: { x: 10, y: 400, rot: 0, fine: 0 }, view: 'corner', L: 2200, radius: 0, cam: null };
// one changed value per control; a Design field with no sample here fails the coverage test
const SAMPLES: { [K in keyof Design]: Design[K] } = {
  slab: IDS[1], kind: 'studio', edge: 'mitred60', finish: 'polished', light: 'raking', bookmatch: true, cut: { x: -120, y: 35, rot: 3, fine: -2.5 }, view: 'edge', L: 3400, radius: 300, cam: [120, 150, -240, 60, 90, 50],
};
const b64 = (v: unknown, p = 'SV1.') => p + btoa(JSON.stringify(v)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

describe('SV1/SV2/SV3 design code', () => {
  it('has a sample for every control', () => expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(D).sort()));

  for (const key of Object.keys(D) as (keyof Design)[]) {
    it(`changing ${key} changes the code, and the code restores it`, () => {
      const changed = { ...D, [key]: SAMPLES[key] } as Design;
      const code = encodeDesign(changed, IDS);
      expect(code).not.toBe(encodeDesign(D, IDS));
      expect(decodeDesign(code, IDS, D)).toEqual(changed);
    });
  }
  it('covers each cut field and every apron edge', () => {
    for (const k of ['x', 'y', 'rot', 'fine'] as const) expect(encodeDesign({ ...D, cut: { ...D.cut, [k]: SAMPLES.cut[k] } }, IDS)).not.toBe(encodeDesign(D, IDS));
    for (const edge of ['mitred40', 'mitred60', 'laminated40'] as const) expect(decodeDesign(encodeDesign({ ...D, edge }, IDS), IDS, D)?.edge).toBe(edge);
  });

  it('round trips everything at once', () => {
    const all = { ...SAMPLES } as Design;
    expect(decodeDesign(encodeDesign(all, IDS), IDS, D)).toEqual(all);
  });

  it('clamps out-of-range values and defaults unknown choices', () => {
    const d = decodeDesign(b64([1, 9, 9, 99, -1, 7, 1, 1e9, -1e9, -5, 45, 9, 99999]), IDS, D)!;
    expect(d).toEqual({ ...D, cam: null, bookmatch: true, cut: { x: 10000, y: -10000, rot: 3, fine: 10 }, L: 3600 });
    expect(decodeDesign(b64([1, 0, 0, 0, 0, 0, 0, 'x', null, 1.4, 0.3, 0, 2250]), IDS, D)!.cut).toEqual({ x: 10, y: 400, rot: 1, fine: 0.5 });
  });

  it('opens old SV1 links with the preset camera', () => {
    expect(decodeDesign(b64([1, 1, 1, 7, 1, 2, 1, 5, 6, 2, 1.5, 2, 3000]), IDS, D)).toEqual({ ...D, slab: IDS[1], kind: 'studio', edge: 'mitred60', finish: 'polished', light: 'raking', bookmatch: true, cut: { x: 5, y: 6, rot: 2, fine: 1.5 }, view: 'edge', L: 3000, radius: 0, cam: null });
  });

  it('clamps a wild camera, keeping it above the floor', () => {
    const base = [3, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 2200, 0];
    expect(decodeDesign(b64([...base, 1e6, -50, 'x', -1e6, -3, 12.4], 'SV3.'), IDS, D)!.cam).toEqual([900, 1, 0, -900, 0, 12]);
    expect(decodeDesign(b64([...base, 1, 2, 3], 'SV3.'), IDS, D)).toBeNull();
    expect(decodeDesign(b64([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2200, 1, 2, 3, 4, 5, 6], 'SV2.'), IDS, D)!.cam).toEqual([1, 2, 3, 4, 5, 6]);
    expect(decodeDesign(b64([1, ...base.slice(1), 1, 2, 3, 4, 5, 6]), IDS, D)).toBeNull(); // SV1 never had a camera
  });

  it('every profile has a unique permanent code, and old links still open the same edge', () => {
    const codes = EDGE_IDS.map((id) => PROFILES[id].code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((c) => Number.isInteger(c) && c > 0)).toBe(true);
    LEGACY_EDGES.forEach((edge, i) => {
      for (const v of ['SV1.', 'SV2.']) expect(decodeDesign(b64([+v[2], 0, 0, i, 0, 0, 0, 0, 0, 0, 0, 0, 2200], v), IDS, D)!.edge).toBe(edge);
    });
    for (const edge of EDGE_IDS) expect(decodeDesign(encodeDesign({ ...D, edge }, IDS), IDS, D)!.edge).toBe(edge);
  });

  it('a radius outside the offered set opens square, and an unknown edge code falls back', () => {
    const d = decodeDesign(b64([3, 0, 0, 999, 0, 0, 0, 0, 0, 0, 0, 0, 2200, 75], 'SV3.'), IDS, D)!;
    expect([d.radius, d.edge]).toEqual([0, D.edge]);
  });

  it('rejects old, newer and garbage codes safely', () => {
    for (const bad of [null, '', 'CL1.abc', 'SV1.', 'SV1.!!!', 'SV1.' + btoa('not json'), b64({ a: 1 }), b64([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2200]),
      b64([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2200]), b64([1, 0, 0]), b64([3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2200], 'SV3.'), b64([4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2200, 0], 'SV4.'), b64([3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2200], 'SV2.'), 'SV1.' + 'A'.repeat(500)]) expect(decodeDesign(bad, IDS, D)).toBeNull();
  });
});
