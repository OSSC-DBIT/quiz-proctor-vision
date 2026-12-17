/**
 * Turns MediaPipe's per-frame output into camera events and a live state. Pure: no camera and no
 * timers, so it is unit-tested, and it works at any frame rate (every rule is in milliseconds).
 *
 * Head direction is measured against the person's own pose, recorded in the first seconds
 * (calibration), never against a fixed angle: phone users always look a little down.
 */

export interface Limits {
  /** head turned left or right, degrees from the calibrated pose */
  yawDeg: number;
  /** head tilted up or down, degrees from the calibrated pose */
  pitchDeg: number;
  /** eyes looking down, above the calibrated level (blendshape score 0..1) */
  gazeDown: number;
  /** eyes looking to one side (blendshape score 0..1) */
  gazeSide: number;
  /** a look-away counts from this long */
  lookMs: number;
  /** no face in view counts from this long */
  noFaceMs: number;
  /** a second face counts after this long in view */
  multiFaceMs: number;
  /** at most one "second face" and one "phone" event this often */
  cooldownMs: number;
  /** detector confidence for a phone */
  phoneScore: number;
  /** a phone counts when seen in this many of the last `phoneWindow` checks */
  phoneHits: number;
  phoneWindow: number;
  /** calibration lasts this long, with at least `calibrationFrames` frames of one face */
  calibrationMs: number;
  calibrationFrames: number;
}

export const DEFAULT_LIMITS: Limits = {
  yawDeg: 25,
  pitchDeg: 20,
  gazeDown: 0.35,
  gazeSide: 0.55,
  lookMs: 3000,
  noFaceMs: 5000,
  multiFaceMs: 1000,
  cooldownMs: 30_000,
  phoneScore: 0.5,
  phoneHits: 2,
  phoneWindow: 3,
  calibrationMs: 3000,
  calibrationFrames: 5,
};

export type CamKind = 'cam_look_away' | 'cam_no_face' | 'cam_faces' | 'cam_phone' | 'cam_off';

export interface CamEvent {
  kind: CamKind;
  /** ms since epoch when it started */
  at: number;
  /** `ms` for how long it lasted, `n` faces, `score` for a phone */
  meta?: Record<string, number>;
}

export interface Frame {
  /** ms since epoch */
  t: number;
  faces: number;
  /** degrees, for the first face */
  yaw?: number;
  pitch?: number;
  /** 0..1 eye blendshape scores, for the first face */
  down?: number;
  side?: number;
  /** best phone score when the detector ran on this frame; undefined when it did not */
  phone?: number;
}

export type Status = 'calibrating' | 'ok' | 'looking_away' | 'no_face' | 'multi_face';

export interface LiveState {
  status: Status;
  /** 0..1 while calibrating, then 1 */
  calibration: number;
  /** change from the calibrated pose, when there is one face */
  offsets: { yaw: number; pitch: number; down: number; side: number } | null;
  /** a phone was seen in the last check */
  phone: boolean;
  /** how long the current look-away or missing face has lasted, ms */
  episodeMs: number;
}

/**
 * Head yaw and pitch in degrees from MediaPipe's 4x4 facial transformation matrix
 * (column-major). The signs do not matter: only the change from calibration is used.
 */
export function poseFromMatrix(m: ArrayLike<number>): { yaw: number; pitch: number } {
  const deg = 180 / Math.PI;
  return {
    yaw: Math.asin(Math.max(-1, Math.min(1, -m[2]))) * deg,
    pitch: Math.atan2(m[6], m[10]) * deg,
  };
}

/** Where the eyes look, from the face blendshapes (scores 0..1). */
export function gazeFromBlendshapes(cats: ReadonlyArray<{ categoryName: string; score: number }>): { down: number; side: number } {
  const s = (name: string) => cats.find((c) => c.categoryName === name)?.score ?? 0;
  const down = (s('eyeLookDownLeft') + s('eyeLookDownRight')) / 2;
  // looking to one side moves one eye out and the other in
  const side = Math.max((s('eyeLookOutLeft') + s('eyeLookInRight')) / 2, (s('eyeLookInLeft') + s('eyeLookOutRight')) / 2);
  return { down, side };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

interface Pose {
  yaw: number;
  pitch: number;
  down: number;
}

export class SignalTracker {
  readonly limits: Limits;
  private calib: Pose[] = [];
  private calibStart: number | null = null;
  private base: Pose | null = null;
  private lookStart: number | null = null;
  private noFaceStart: number | null = null;
  private multiStart: number | null = null;
  private lastFacesEvent = -Infinity;
  private lastPhoneEvent = -Infinity;
  private phoneChecks: boolean[] = [];
  private live: LiveState = { status: 'calibrating', calibration: 0, offsets: null, phone: false, episodeMs: 0 };

  constructor(limits: Partial<Limits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  get calibrated(): boolean {
    return this.base !== null;
  }

  get state(): LiveState {
    return this.live;
  }

  /** Forget the calibration, e.g. after the person moved the device. */
  recalibrate(): void {
    this.base = null;
    this.calib = [];
    this.calibStart = null;
    this.lookStart = null;
  }

  push(f: Frame): CamEvent[] {
    const L = this.limits;
    const out: CamEvent[] = [];
    let offsets: LiveState['offsets'] = null;

    // no face in view
    if (f.faces === 0) {
      this.endLook(f.t, out);
      this.noFaceStart ??= f.t;
    } else {
      this.endNoFace(f.t, out);
    }

    // a second face, in view for a moment (one odd frame does not count)
    if (f.faces >= 2) {
      this.endLook(f.t, out);
      this.multiStart ??= f.t;
      if (f.t - this.multiStart >= L.multiFaceMs && f.t - this.lastFacesEvent >= L.cooldownMs) {
        out.push({ kind: 'cam_faces', at: this.multiStart, meta: { n: f.faces } });
        this.lastFacesEvent = f.t;
      }
    } else {
      this.multiStart = null;
    }

    // calibration, then looking away
    if (f.faces === 1 && f.yaw !== undefined && f.pitch !== undefined) {
      const pose = { yaw: f.yaw, pitch: f.pitch, down: f.down ?? 0 };
      if (!this.base) {
        this.calibStart ??= f.t;
        this.calib.push(pose);
        if (f.t - this.calibStart >= L.calibrationMs && this.calib.length >= L.calibrationFrames) {
          this.base = {
            yaw: median(this.calib.map((p) => p.yaw)),
            pitch: median(this.calib.map((p) => p.pitch)),
            down: median(this.calib.map((p) => p.down)),
          };
        }
      } else {
        offsets = { yaw: pose.yaw - this.base.yaw, pitch: pose.pitch - this.base.pitch, down: pose.down - this.base.down, side: f.side ?? 0 };
        if (this.isAway(offsets)) this.lookStart ??= f.t;
        else this.endLook(f.t, out);
      }
    }

    // a phone in view (in `phoneHits` of the last `phoneWindow` checks)
    let phoneNow = this.live.phone;
    if (f.phone !== undefined) {
      phoneNow = f.phone >= L.phoneScore;
      this.phoneChecks = [...this.phoneChecks, phoneNow].slice(-L.phoneWindow);
      if (this.phoneChecks.filter(Boolean).length >= L.phoneHits && f.t - this.lastPhoneEvent >= L.cooldownMs) {
        out.push({ kind: 'cam_phone', at: f.t, meta: { score: Math.round(f.phone * 100) / 100 } });
        this.lastPhoneEvent = f.t;
        this.phoneChecks = [];
      }
    }

    this.live = this.describe(f, offsets, phoneNow);
    return out;
  }

  /** Close any open episode, e.g. when the page is hidden or checking stops. */
  flush(t: number): CamEvent[] {
    const out: CamEvent[] = [];
    this.endLook(t, out);
    this.endNoFace(t, out);
    this.multiStart = null;
    return out;
  }

  private describe(f: Frame, offsets: LiveState['offsets'], phone: boolean): LiveState {
    const L = this.limits;
    const calibration = this.base ? 1 : this.calibStart === null ? 0 : Math.min(0.99, (f.t - this.calibStart) / L.calibrationMs);
    let status: Status = this.base ? 'ok' : 'calibrating';
    let episodeMs = 0;
    if (f.faces === 0 && this.noFaceStart !== null) {
      status = 'no_face';
      episodeMs = f.t - this.noFaceStart;
    } else if (f.faces >= 2) {
      status = 'multi_face';
    } else if (this.lookStart !== null) {
      status = 'looking_away';
      episodeMs = f.t - this.lookStart;
    }
    return { status, calibration, offsets, phone, episodeMs };
  }

  private isAway(o: { yaw: number; pitch: number; down: number; side: number }): boolean {
    const L = this.limits;
    return Math.abs(o.yaw) > L.yawDeg || Math.abs(o.pitch) > L.pitchDeg || o.down > L.gazeDown || o.side > L.gazeSide;
  }

  private endLook(t: number, out: CamEvent[]) {
    if (this.lookStart !== null && t - this.lookStart >= this.limits.lookMs) {
      out.push({ kind: 'cam_look_away', at: this.lookStart, meta: { ms: t - this.lookStart } });
    }
    this.lookStart = null;
  }

  private endNoFace(t: number, out: CamEvent[]) {
    if (this.noFaceStart !== null && t - this.noFaceStart >= this.limits.noFaceMs) {
      out.push({ kind: 'cam_no_face', at: this.noFaceStart, meta: { ms: t - this.noFaceStart } });
    }
    this.noFaceStart = null;
  }
}
