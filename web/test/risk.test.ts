import { describe, expect, it } from 'vitest';
import { FEATURES, cameraFeatures, explain, risk } from '../src/risk';
import type { CamEvent } from '../src/signals';
import spec from '../src/trees.json';
import cases from './cases.json';

const TOPS: Record<string, number> = {
  phone_seen: 4,
  multi_face_events: 4,
  look_away_per_30m: 20,
  no_face_seconds: 300,
  away_count: 8,
  away_seconds_total: 400,
  longest_away_s: 200,
  offline_seconds: 400,
  slow_correct_hard: 6,
};

/** A small seeded generator, so a failure can be repeated. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

type Node = { value?: number; note?: string; feature?: string; yes?: Node; no?: Node };

describe('risk trees', () => {
  it('use only known features', () => {
    expect(new Set(FEATURES)).toEqual(new Set(Object.keys(TOPS)));
    const walk = (n: Node): void => {
      if (n.value !== undefined) {
        expect(n.value).toBeGreaterThanOrEqual(0);
        expect(n.value).toBeLessThanOrEqual(1);
        expect(n.note).toBeTruthy();
        return;
      }
      expect(FEATURES).toContain(n.feature);
      walk(n.yes as Node);
      walk(n.no as Node);
    };
    Object.values(spec.trees as Record<string, Node>).forEach(walk);
  });

  it('never lower the score for more suspicious behaviour', () => {
    const r = rng(7);
    for (let i = 0; i < 5000; i++) {
      const x = Object.fromEntries(Object.entries(TOPS).map(([f, top]) => [f, r() * top]));
      const base = risk(x);
      for (const [f, top] of Object.entries(TOPS)) {
        expect(risk({ ...x, [f]: x[f] + r() * top })).toBeGreaterThanOrEqual(base - 1e-12);
      }
    }
  });

  it.each(cases)('$name: $band', ({ x, band }) => {
    const e = explain(x as Record<string, number>);
    expect(e.band).toBe(band);
    expect(e.reasons).toHaveLength(Object.keys(spec.trees).length);
  });
});

describe('camera features', () => {
  it('turns events into counts, rates and seconds', () => {
    const ev: CamEvent[] = [
      ...Array.from({ length: 6 }, (_, i): CamEvent => ({ kind: 'cam_look_away', at: i * 60_000, meta: { ms: 4000 } })),
      { kind: 'cam_no_face', at: 400_000, meta: { ms: 7000 } },
      { kind: 'cam_phone', at: 700_000 },
      { kind: 'cam_faces', at: 800_000, meta: { n: 2 } },
      { kind: 'cam_off', at: 900_000 },
    ];
    const x = cameraFeatures(ev, 15);
    expect(x).toMatchObject({ look_aways: 6, look_away_per_30m: 12, no_face_seconds: 7, phone_seen: 1, multi_face_events: 1, camera_off: 1 });
  });

  it('flags a second phone end to end', () => {
    const ev: CamEvent[] = [
      ...Array.from({ length: 10 }, (_, i): CamEvent => ({ kind: 'cam_look_away', at: i * 100_000, meta: { ms: 5000 } })),
      { kind: 'cam_phone', at: 50_000 },
      { kind: 'cam_phone', at: 900_000 },
    ];
    const e = explain(cameraFeatures(ev, 30));
    expect(e.band).toBe('review_first');
    expect(e.reasons.some((r) => r.reason.includes('phone'))).toBe(true);
  });
});
