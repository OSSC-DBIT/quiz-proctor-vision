import { describe, expect, it } from 'vitest';
import { FEATURES, absences, cameraFeatures, explain, features, risk, type QuizEvent } from '../src/risk';
import spec from '../src/trees.json';
import cases from './cases.json';

const TOPS: Record<string, number> = {
  phone_seen: 4,
  multi_face_events: 4,
  talking_seconds: 60,
  hand_up_events: 6,
  no_face_seconds: 300,
  poor_light_seconds: 900,
  look_down_per_30m: 20,
  glance_bursts: 5,
  look_away_per_30m: 20,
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
    const ev: QuizEvent[] = [
      ...Array.from({ length: 6 }, (_, i): QuizEvent => ({ kind: 'cam_look_down', at: i * 60_000, meta: { ms: 2500 } })),
      ...Array.from({ length: 3 }, (_, i): QuizEvent => ({ kind: 'cam_look_away', at: i * 90_000, meta: { ms: 4000 } })),
      { kind: 'cam_glances', at: 300_000, meta: { n: 4, ms: 40_000 } },
      { kind: 'cam_talking', at: 350_000, meta: { ms: 4500 } },
      { kind: 'cam_no_face', at: 400_000, meta: { ms: 7000 } },
      { kind: 'cam_phone', at: 700_000 },
      { kind: 'cam_faces', at: 800_000, meta: { n: 2 } },
      { kind: 'cam_off', at: 900_000 },
    ];
    const x = cameraFeatures(ev, 15);
    expect(x).toMatchObject({
      look_downs: 6,
      look_down_per_30m: 12,
      look_aways: 3,
      look_away_per_30m: 6,
      glance_bursts: 1,
      talking_seconds: 4.5,
      no_face_seconds: 7,
      phone_seen: 1,
      multi_face_events: 1,
      camera_off: 1,
    });
  });

  it('flags a second phone below the desk end to end', () => {
    const ev: QuizEvent[] = [
      ...Array.from({ length: 6 }, (_, i): QuizEvent => ({ kind: 'cam_look_down', at: i * 100_000, meta: { ms: 2500 } })),
      { kind: 'cam_glances', at: 50_000, meta: { n: 5 } },
      { kind: 'cam_glances', at: 900_000, meta: { n: 4 } },
    ];
    const e = explain(cameraFeatures(ev, 30));
    expect(e.band).toBe('review_first');
    expect(e.reasons.some((r) => r.reason.includes('glances down'))).toBe(true);
  });

  it('does not flag thinking (looking up is never an event)', () => {
    expect(explain(cameraFeatures([], 30)).band).toBe('ok');
  });
});

describe('page events', () => {
  it('counts one absence for events close together, and reads ms or seconds', () => {
    const ev: QuizEvent[] = [
      { kind: 'visibility_hidden', at: 0, meta: { ms: 75_000 } }, // a call
      { kind: 'fullscreen_exit', at: 80_000 }, // after coming back: same absence
      { kind: 'focus_lost', at: 600_000, meta: { seconds: 12 } },
      { kind: 'second_device', at: 700_000 }, // not leaving the page
    ];
    expect(absences(ev)).toEqual([75, 12]);
    const x = features([...ev, { kind: 'offline', at: 900_000, meta: { seconds: 42 } }], 30);
    expect(x).toMatchObject({ away_count: 2, away_seconds_total: 87, longest_away_s: 75, offline_seconds: 42, slow_correct_hard: 0 });
    expect(explain(x).band).toBe('worth_a_look'); // two absences, one over a minute
  });

  it('flags many absences with a long one', () => {
    const ev: QuizEvent[] = Array.from({ length: 5 }, (_, i) => ({ kind: 'visibility_hidden', at: i * 60_000, meta: { ms: i === 2 ? 40_000 : 5_000 } }));
    expect(explain(features(ev, 20)).band).toBe('review_first');
  });
});
