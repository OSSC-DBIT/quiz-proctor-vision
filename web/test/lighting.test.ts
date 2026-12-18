import { describe, expect, it } from 'vitest';
import { DEFAULT_LIGHT, boxFromPoints, centreBox, clahe, classify, enhance, enhancementFor, gammaFor, gammaLut, measure } from '../src/lighting';

const W = 64,
  H = 48;

/** A grey frame: background `bg`, face rectangle (the centre box) at `face`, a little texture. */
function frame(bg: number, face: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4);
  const b = centreBox(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const inFace = x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1;
      const v = (inFace ? face : bg) + ((x + y) % 3) * 4; // texture, so equalisation has something to work on
      const i = (y * W + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
  }
  return d;
}

describe('measuring and classifying light', () => {
  it('tells good, dark, backlit and bright apart', () => {
    expect(classify(measure(frame(120, 130), W, H))).toBe('good');
    expect(classify(measure(frame(40, 35), W, H))).toBe('dark');
    expect(classify(measure(frame(230, 60), W, H))).toBe('backlit');
    expect(classify(measure(frame(200, 240), W, H))).toBe('bright');
  });

  it('reports blown-out background', () => {
    const s = measure(frame(250, 60), W, H);
    expect(s.clipped).toBeGreaterThan(0.3);
    expect(s.background - s.face).toBeGreaterThan(150);
  });

  it('builds a face box from landmarks, padded and clamped', () => {
    const b = boxFromPoints(
      [
        { x: 0.4, y: 0.3 },
        { x: 0.6, y: 0.7 },
      ],
      100,
      100,
    );
    expect(b).toEqual({ x0: 38, y0: 26, x1: 62, y1: 74 });
    expect(boxFromPoints([], 100, 100)).toBeNull();
    expect(boxFromPoints([{ x: -0.2, y: 1.4 }], 100, 100)).toEqual({ x0: 0, y0: 100, x1: 0, y1: 100 });
  });
});

describe('enhancing', () => {
  it('chooses gamma for dark, CLAHE for backlit, both for dark and backlit, nothing when good', () => {
    const s = (bg: number, f: number) => measure(frame(bg, f), W, H);
    expect(enhancementFor('good', s(120, 130))).toBe('none');
    expect(enhancementFor('dark', s(40, 35))).toBe('gamma');
    expect(enhancementFor('backlit', s(230, 90))).toBe('clahe');
    expect(enhancementFor('backlit', s(230, 40))).toBe('gamma+clahe');
  });

  it('brightens a dark face toward the target with gamma', () => {
    expect(gammaFor(40)).toBeLessThan(1);
    expect(gammaFor(200)).toBeGreaterThan(1);
    expect(gammaFor(1)).toBe(0.35); // kept in range
    const lut = gammaLut(0.5);
    expect(lut[0]).toBe(0);
    expect(lut[255]).toBe(255);
    expect(lut[64]).toBeGreaterThan(64);

    const d = frame(40, 35);
    const before = measure(d, W, H);
    enhance(d, W, H, 'gamma', before);
    const after = measure(d, W, H);
    expect(after.face).toBeGreaterThan(before.face + 40);
    expect(classify(after)).toBe('good');
  });

  it('lifts a backlit face without blowing out the background', () => {
    const d = frame(230, 50);
    const before = measure(d, W, H);
    enhance(d, W, H, 'gamma+clahe', before);
    const after = measure(d, W, H);
    expect(after.face).toBeGreaterThan(before.face + 30);
    expect(after.background).toBeLessThanOrEqual(255);
    expect(after.background - after.face).toBeLessThan(before.background - before.face);
  });

  it('CLAHE keeps a flat image flat-ish and never overflows', () => {
    const d = frame(128, 128);
    clahe(d, W, H);
    for (let i = 0; i < d.length; i += 4) expect(d[i]).toBeLessThanOrEqual(255);
    expect(classify(measure(d, W, H), DEFAULT_LIGHT)).toBe('good');
  });
});
