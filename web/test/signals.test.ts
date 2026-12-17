import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, type Frame, SignalTracker, gazeFromBlendshapes, poseFromMatrix } from '../src/signals';

const still = (t: number, extra: Partial<Frame> = {}): Frame => ({ t, faces: 1, yaw: 2, pitch: -10, down: 0.3, side: 0.1, ...extra });

/** A tracker that has finished calibrating on a slightly downward pose, at t = 0..3000. */
function calibrated() {
  const tr = new SignalTracker();
  for (let t = 0; t <= DEFAULT_LIMITS.calibrationMs; t += 500) expect(tr.push(still(t))).toEqual([]);
  expect(tr.calibrated).toBe(true);
  expect(tr.state.status).toBe('ok');
  return tr;
}

describe('pose and gaze', () => {
  it('reads yaw and pitch from the transformation matrix', () => {
    const straight = poseFromMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(straight.yaw).toBeCloseTo(0, 5);
    expect(straight.pitch).toBeCloseTo(0, 5);
    const a = (30 * Math.PI) / 180;
    const turned = [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
    expect(Math.abs(poseFromMatrix(turned).yaw)).toBeCloseTo(30, 5);
  });

  it('reads where the eyes look', () => {
    const g = gazeFromBlendshapes([
      { categoryName: 'eyeLookDownLeft', score: 0.8 },
      { categoryName: 'eyeLookDownRight', score: 0.6 },
      { categoryName: 'eyeLookOutLeft', score: 0.5 },
      { categoryName: 'eyeLookInRight', score: 0.7 },
    ]);
    expect(g.down).toBeCloseTo(0.7);
    expect(g.side).toBeCloseTo(0.6);
  });
});

describe('signal tracker', () => {
  it('calibrates over time, not over a fixed number of frames', () => {
    const tr = new SignalTracker();
    for (let t = 0; t < 1000; t += 100) tr.push(still(t)); // 10 fast frames in 1 s
    expect(tr.calibrated).toBe(false);
    expect(tr.state.status).toBe('calibrating');
    expect(tr.state.calibration).toBeGreaterThan(0.2);
    tr.push(still(3000));
    expect(tr.calibrated).toBe(true);
  });

  it('counts a long look away from the calibrated pose, not a glance', () => {
    const tr = calibrated();
    expect(tr.push(still(10_000, { yaw: 40 }))).toEqual([]);
    expect(tr.state.status).toBe('looking_away');
    expect(tr.push(still(11_000))).toEqual([]); // 1 s glance: ignored
    expect(tr.push(still(20_000, { down: 0.8 }))).toEqual([]); // eyes down past the baseline
    expect(tr.push(still(24_000, { down: 0.8 }))).toEqual([]);
    expect(tr.state.episodeMs).toBe(4000);
    expect(tr.push(still(25_000))).toEqual([{ kind: 'cam_look_away', at: 20_000, meta: { ms: 5000 } }]);
    // the calibrated downward tilt is normal for a phone
    expect(tr.push(still(30_000, { pitch: -15 }))).toEqual([]);
    expect(tr.push(still(40_000, { pitch: -15 }))).toEqual([]);
    expect(tr.state.offsets?.pitch).toBeCloseTo(-5);
  });

  it('counts no face only after a few seconds', () => {
    const tr = calibrated();
    tr.push({ t: 10_000, faces: 0 });
    expect(tr.state.status).toBe('no_face');
    expect(tr.push(still(14_000))).toEqual([]); // 4 s: not counted
    tr.push({ t: 20_000, faces: 0 });
    expect(tr.push(still(27_000))).toEqual([{ kind: 'cam_no_face', at: 20_000, meta: { ms: 7000 } }]);
  });

  it('counts a second face that stays a moment, once per cooldown', () => {
    const tr = calibrated();
    expect(tr.push({ t: 30_000, faces: 2 })).toEqual([]);
    expect(tr.state.status).toBe('multi_face');
    expect(tr.push({ t: 30_200, faces: 1, yaw: 2, pitch: -10 })).toEqual([]); // one odd frame
    expect(tr.push({ t: 31_000, faces: 2 })).toEqual([]);
    expect(tr.push({ t: 32_000, faces: 2 })).toEqual([{ kind: 'cam_faces', at: 31_000, meta: { n: 2 } }]);
    expect(tr.push({ t: 33_000, faces: 2 })).toEqual([]); // cooldown
    expect(tr.push({ t: 32_000 + DEFAULT_LIMITS.cooldownMs, faces: 3 })).toHaveLength(1);
  });

  it('needs a phone in 2 of the last 3 checks', () => {
    const tr = calibrated();
    expect(tr.push(still(10_000, { phone: 0.9 }))).toEqual([]);
    expect(tr.state.phone).toBe(true);
    expect(tr.push(still(13_000, { phone: 0.1 }))).toEqual([]);
    expect(tr.state.phone).toBe(false);
    expect(tr.push(still(14_000))).toEqual([]); // no check on this frame: keeps the last answer
    expect(tr.push(still(16_000, { phone: 0.7 }))).toEqual([{ kind: 'cam_phone', at: 16_000, meta: { score: 0.7 } }]);
    expect(tr.push(still(19_000, { phone: 0.9 }))).toEqual([]);
  });

  it('closes open episodes on flush, and recalibrates on request', () => {
    const tr = calibrated();
    tr.push(still(10_000, { yaw: -40 }));
    expect(tr.flush(14_000)).toEqual([{ kind: 'cam_look_away', at: 10_000, meta: { ms: 4000 } }]);
    expect(tr.flush(20_000)).toEqual([]);
    tr.recalibrate();
    expect(tr.calibrated).toBe(false);
    tr.push(still(30_000, { yaw: 40 }));
    expect(tr.state.status).toBe('calibrating');
  });

  it('takes custom limits', () => {
    const tr = new SignalTracker({ lookMs: 1000, calibrationMs: 0, calibrationFrames: 1 });
    tr.push(still(0));
    tr.push(still(1000, { yaw: 40 }));
    expect(tr.push(still(2000))).toEqual([{ kind: 'cam_look_away', at: 1000, meta: { ms: 1000 } }]);
  });
});
