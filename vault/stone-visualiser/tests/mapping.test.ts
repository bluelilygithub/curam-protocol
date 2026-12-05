import { describe, expect, it } from 'vitest';
import { netPos, toUV, waterfallSeamY } from '../src/mapping';

const slab = { widthMm: 3200, heightMm: 1870 };
const island = { L: 2400, D: 1000, H: 900, T: 20 };
const cut = { x: 0, y: 435 };
const up: [number, number, number] = [0, 1, 0];
const endN: [number, number, number] = [1, 0, 0];

describe('mapping', () => {
  it('a 100 mm move on the top is a 100 mm move on the slab', () => {
    const a = toUV(netPos('top', island, [500, 900, 300], up), cut, slab);
    const b = toUV(netPos('top', island, [600, 900, 400], up), cut, slab);
    expect((b[0] - a[0]) * slab.widthMm).toBeCloseTo(100);
    expect((a[1] - b[1]) * slab.heightMm).toBeCloseTo(100);
  });

  it('veins run on unbroken over the waterfall fold', () => {
    for (const y of [900, 890, 880]) { // the top's end face meets the panel's outer face
      const top = netPos('top', island, [2400, y, 350], endN);
      const fall = netPos('waterfall', island, [2400, y, 350], endN);
      expect(fall[0]).toBeCloseTo(top[0]); expect(fall[1]).toBeCloseTo(top[1]);
    }
    // top surface right at the corner equals the fold start
    expect(netPos('top', island, [2400, 900, 350], up)).toEqual(netPos('waterfall', island, [2400, 900, 350], endN));
  });

  it('puts the seam where the net leaves the slab', () => {
    expect(waterfallSeamY(island, cut, slab)).toBe(100); // 3200 - 2400 = 800 mm down the 900 mm waterfall
    expect(waterfallSeamY({ ...island, L: 2000 }, cut, slab)).toBeNull();
  });
});
