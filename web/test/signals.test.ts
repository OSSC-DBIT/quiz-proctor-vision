import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, type Frame, SignalTracker, gazeFromBlendshapes, noseFromLandmarks, poseFromMatrix } from '../src/signals';

/** Looking at the screen, slightly downward, as on a phone. */
const still = (t: number, extra: Partial<Frame> = {}): Frame => ({ t, faces: 1, yaw: 2, pitch: -10, nose: 0.45, down: 0.3, side: 0.1, ...extra });
const downFrame = (t: number) => still(t, { down: 0.75 }); // eyes on a lap
const headDown = (t: number) => still(t, { pitch: -32, nose: 0.55 }); // head tilted down
const headUp = (t: number) => still(t, { pitch: 12, nose: 0.38, down: 0.05 }); // thinking: eyes up, head a little

/** A tracker that has finished calibrating, at t = 0..3000. */
function calibrated(limits = {}) {
  const tr = new SignalTracker(limits);
  for (let t = 0; t <= DEFAULT_LIMITS.calibrationMs; t += 500) expect(tr.push(still(t))).toEqual([]);
  expect(tr.calibrated).toBe(true);
  expect(tr.state.status).toBe('ok');
  return tr;
}

describe('pose, gaze and mouth', () => {
  it('reads yaw and pitch from the transformation matrix', () => {
    const straight = poseFromMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(straight.yaw).toBeCloseTo(0, 5);
    expect(straight.pitch).toBeCloseTo(0, 5);
    const a = (30 * Math.PI) / 180;
    const turned = [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
    expect(Math.abs(poseFromMatrix(turned).yaw)).toBeCloseTo(30, 5);
  });

  it('reads where the eyes look and how open the jaw is', () => {
    const g = gazeFromBlendshapes([
      { categoryName: 'eyeLookDownLeft', score: 0.8 },
      { categoryName: 'eyeLookDownRight', score: 0.6 },
      { categoryName: 'eyeLookOutLeft', score: 0.5 },
      { categoryName: 'eyeLookInRight', score: 0.7 },
      { categoryName: 'jawOpen', score: 0.4 },
    ]);
    expect(g.down).toBeCloseTo(0.7);
    expect(g.side).toBeCloseTo(0.6);
    expect(g.jaw).toBeCloseTo(0.4);
  });

  it('places the nose between eyes and chin, growing when the head goes down', () => {
    const face = (noseY: number) => {
      const p = Array.from({ length: 478 }, () => ({ y: 0.5 }));
      p[33] = { y: 0.4 };
      p[263] = { y: 0.4 };
      p[152] = { y: 0.8 };
      p[1] = { y: noseY };
      return p;
    };
    expect(noseFromLandmarks(face(0.58))).toBeCloseTo(0.45);
    expect(noseFromLandmarks(face(0.64))!).toBeGreaterThan(noseFromLandmarks(face(0.58))!);
    expect(noseFromLandmarks([])).toBeUndefined();
  });
});

describe('looking down, away and up', () => {
  it('counts 2 s of eyes down, and the same with the head down', () => {
    const tr = calibrated();
    tr.push(downFrame(10_000));
    expect(tr.state.status).toBe('looking_down');
    expect(tr.push(still(12_500))).toEqual([{ kind: 'cam_look_down', at: 10_000, meta: { ms: 2500 } }]);
    tr.push(headDown(20_000));
    expect(tr.push(still(22_000))).toEqual([{ kind: 'cam_look_down', at: 20_000, meta: { ms: 2000 } }]);
  });

  it('does not count looking up to think, even for long', () => {
    const tr = calibrated();
    for (let t = 10_000; t <= 20_000; t += 500) expect(tr.push(headUp(t))).toEqual([]);
    expect(tr.push(still(20_500))).toEqual([]);
    expect(tr.state.status).toBe('ok');
  });

  it('counts a turn to the side only from 3 s', () => {
    const tr = calibrated();
    tr.push(still(10_000, { yaw: 30 }));
    expect(tr.state.status).toBe('looking_away');
    expect(tr.push(still(12_000))).toEqual([]); // 2 s: thinking, not counted
    tr.push(still(20_000, { side: 0.7 }));
    expect(tr.push(still(23_500))).toEqual([{ kind: 'cam_look_away', at: 20_000, meta: { ms: 3500 } }]);
  });

  it('turns 4 short glances down within a minute into a burst, once per minute', () => {
    const tr = calibrated();
    const glance = (t: number) => {
      tr.push(downFrame(t));
      return tr.push(still(t + 1000)); // 1 s: too short for a look down, long enough for a glance
    };
    expect(glance(10_000)).toEqual([]);
    expect(glance(20_000)).toEqual([]);
    expect(glance(30_000)).toEqual([]);
    expect(tr.state.glances).toBe(3);
    expect(glance(40_000)).toEqual([{ kind: 'cam_glances', at: 11_000, meta: { n: 4, ms: 30_000 } }]);
    expect(glance(45_000)).toEqual([]); // same minute
    // glances spread over more than a minute are not a burst
    const slow = calibrated();
    for (const t of [10_000, 40_000, 70_000, 100_000]) {
      slow.push(downFrame(t));
      expect(slow.push(still(t + 1000))).toEqual([]);
    }
  });

  it('ignores a blink-length dip', () => {
    const tr = calibrated();
    tr.push(downFrame(10_000));
    expect(tr.push(still(10_400))).toEqual([]);
    expect(tr.state.glances).toBe(0);
  });
});

describe('people, phones and talking', () => {
  it('counts no face from 3 s', () => {
    const tr = calibrated();
    tr.push({ t: 10_000, faces: 0 });
    expect(tr.state.status).toBe('no_face');
    expect(tr.push(still(12_500))).toEqual([]);
    tr.push({ t: 20_000, faces: 0 });
    expect(tr.push(still(23_000))).toEqual([{ kind: 'cam_no_face', at: 20_000, meta: { ms: 3000 } }]);
  });

  it('counts a second face that stays a moment, once per cooldown', () => {
    const tr = calibrated();
    expect(tr.push({ t: 30_000, faces: 2 })).toEqual([]);
    expect(tr.state.status).toBe('multi_face');
    expect(tr.push(still(30_200))).toEqual([]); // one odd frame
    expect(tr.push({ t: 31_000, faces: 2 })).toEqual([]);
    expect(tr.push({ t: 32_000, faces: 2 })).toEqual([{ kind: 'cam_faces', at: 31_000, meta: { n: 2 } }]);
    expect(tr.push({ t: 33_000, faces: 2 })).toEqual([]);
    expect(tr.push({ t: 32_000 + DEFAULT_LIMITS.cooldownMs, faces: 3 })).toHaveLength(1);
  });

  it('counts one strong phone sighting at once, weak ones in 2 of 3 checks', () => {
    const tr = calibrated();
    expect(tr.push(still(10_000, { phone: 0.5 }))).toEqual([{ kind: 'cam_phone', at: 10_000, meta: { score: 0.5, hand: 0 } }]);
    const weak = calibrated();
    expect(weak.push(still(10_000, { phone: 0.3 }))).toEqual([]);
    expect(weak.state.phone).toBe(true);
    expect(weak.state.phoneScore).toBe(0.3);
    expect(weak.push(still(11_000, { phone: 0.1 }))).toEqual([]);
    expect(weak.push(still(11_500))).toEqual([]); // no check on this frame
    expect(weak.push(still(12_000, { phone: 0.27 }))).toEqual([{ kind: 'cam_phone', at: 12_000, meta: { score: 0.27, hand: 0 } }]);
    expect(weak.push(still(13_000, { phone: 0.9 }))).toEqual([]); // cooldown
    expect(weak.push(still(12_000 + DEFAULT_LIMITS.cooldownMs, { phone: 0.9 }))).toHaveLength(1);
  });

  it('counts a faint phone when a hand is held up, not without one', () => {
    const noHand = calibrated();
    for (const t of [10_000, 11_000, 12_000]) expect(noHand.push(still(t, { phone: 0.15, hands: 0 }))).toEqual([]);
    const withHand = calibrated();
    expect(withHand.push(still(10_000, { phone: 0.15, hands: 1 }))).toEqual([]);
    expect(withHand.state.hand).toBe(true);
    expect(withHand.push(still(11_000, { phone: 0.12, hands: 1 }))).toEqual([{ kind: 'cam_phone', at: 11_000, meta: { score: 0.12, hand: 1 } }]);
  });

  it('records a hand held up for 2 s or more', () => {
    const tr = calibrated();
    tr.push(still(10_000, { hands: 1 }));
    expect(tr.push(still(11_000, { hands: 0 }))).toEqual([]); // 1 s: a scratch
    tr.push(still(20_000, { hands: 2 }));
    tr.push(still(21_000)); // no hand check on this frame: the hand is still up
    expect(tr.push(still(22_500, { hands: 0 }))).toEqual([{ kind: 'cam_hand', at: 20_000, meta: { ms: 2500 } }]);
  });

  it('counts a moving mouth as talking from 3 s, not a still open mouth', () => {
    const tr = calibrated();
    let out: unknown[] = [];
    for (let t = 10_000; t <= 16_000; t += 500) out = out.concat(tr.push(still(t, { jaw: (t / 500) % 2 ? 0.35 : 0.05 })));
    expect(tr.state.talking).toBe(true);
    out = out.concat(tr.push(still(16_500, { jaw: 0.05 })), tr.push(still(30_000, { jaw: 0.05 })));
    expect(out).toContainEqual(expect.objectContaining({ kind: 'cam_talking' }));
    const yawn = calibrated();
    for (let t = 10_000; t <= 16_000; t += 500) expect(yawn.push(still(t, { jaw: 0.6 }))).toEqual([]);
    expect(yawn.state.talking).toBe(false);
  });
});

describe('poor light', () => {
  it('records no face in the dark as poor lighting, never as no face', () => {
    const tr = calibrated();
    tr.push({ t: 10_000, faces: 0, light: 'dark' });
    expect(tr.state.status).toBe('poor_light');
    expect(tr.state.poorLight).toBe(true);
    let out = tr.push({ t: 25_000, faces: 0, light: 'backlit' });
    out = out.concat(tr.push(still(26_000, { light: 'good' })));
    expect(out).toEqual([{ kind: 'cam_poor_light', at: 10_000, meta: { ms: 16_000 } }]);
    // in good light the same gap is no face
    tr.push({ t: 30_000, faces: 0, light: 'good' });
    expect(tr.push(still(34_000))).toEqual([{ kind: 'cam_no_face', at: 30_000, meta: { ms: 4000 } }]);
  });

  it('does not count a few seconds of poor light', () => {
    const tr = calibrated();
    tr.push(still(10_000, { light: 'dark' }));
    expect(tr.push(still(15_000, { light: 'good' }))).toEqual([]);
  });

  it('ignores the eyes in poor light, but still counts the head', () => {
    const tr = calibrated();
    tr.push(still(10_000, { down: 0.75, light: 'backlit' })); // eyes only: not trusted
    expect(tr.state.status).toBe('ok');
    expect(tr.push(still(13_000, { light: 'good' }))).toEqual([]);
    tr.push(still(20_000, { pitch: -32, nose: 0.55, light: 'dark' })); // head down: still counts
    expect(tr.state.status).toBe('looking_down');
    expect(tr.push(still(23_000, { light: 'good' }))).toEqual([{ kind: 'cam_look_down', at: 20_000, meta: { ms: 3000 } }]);
  });
});

describe('calibration and flushing', () => {
  it('calibrates over time, not over a fixed number of frames', () => {
    const tr = new SignalTracker();
    for (let t = 0; t < 1000; t += 100) tr.push(still(t));
    expect(tr.calibrated).toBe(false);
    expect(tr.state.calibration).toBeGreaterThan(0.2);
    tr.push(still(3000));
    expect(tr.calibrated).toBe(true);
  });

  it('closes open episodes on flush, and recalibrates on request', () => {
    const tr = calibrated();
    tr.push(downFrame(10_000));
    expect(tr.flush(13_000)).toEqual([{ kind: 'cam_look_down', at: 10_000, meta: { ms: 3000 } }]);
    expect(tr.flush(20_000)).toEqual([]);
    tr.recalibrate();
    expect(tr.calibrated).toBe(false);
    tr.push(still(30_000, { yaw: 40 }));
    expect(tr.state.status).toBe('calibrating');
  });

  it('takes custom limits', () => {
    const tr = new SignalTracker({ lookDownMs: 1000, calibrationMs: 0, calibrationFrames: 1 });
    tr.push(still(0));
    tr.push(downFrame(1000));
    expect(tr.push(still(2000))).toEqual([{ kind: 'cam_look_down', at: 1000, meta: { ms: 1000 } }]);
  });
});
