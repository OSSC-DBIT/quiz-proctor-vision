import { describe, expect, it } from 'vitest';
import { phoneCrops, phoneScore, toFrame } from '../src/tiles';

describe('phone crops', () => {
  it('covers both sides of the face, inside the frame', () => {
    const crops = phoneCrops(480, 360);
    expect(crops).toHaveLength(2);
    for (const c of crops) {
      expect(c.x).toBeGreaterThanOrEqual(0);
      expect(c.y).toBeGreaterThanOrEqual(0);
      expect(c.x + c.w).toBeLessThanOrEqual(480);
      expect(c.y + c.h).toBeLessThanOrEqual(360);
    }
    expect(crops[0].x).toBe(0);
    expect(crops[1].x + crops[1].w).toBe(480); // the right edge, where the phone in the test photo was
  });

  it('maps a box found in a zoomed crop back to the frame', () => {
    const crop = { x: 192, y: 90, w: 288, h: 252 };
    expect(toFrame({ originX: 200, originY: 100, width: 80, height: 120 }, crop, 2)).toEqual({ originX: 292, originY: 140, width: 40, height: 60 });
  });

  it('scores cell phones fully and remotes at 70%', () => {
    expect(phoneScore([{ categoryName: 'cell phone', score: 0.4 }])).toBe(0.4);
    expect(phoneScore([{ categoryName: 'remote', score: 0.5 }])).toBeCloseTo(0.35);
    expect(phoneScore([{ categoryName: 'cup', score: 0.9 }])).toBe(0);
    expect(phoneScore([])).toBe(0);
  });
});
