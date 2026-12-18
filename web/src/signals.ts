/**
 * Turns MediaPipe's per-frame output into camera events and a live state. Pure: no camera and no
 * timers, so it is unit-tested, and it works at any frame rate (every rule is in milliseconds).
 *
 * Every check is measured against the person's own pose, recorded in the first seconds
 * (calibration), never against a fixed angle: phone users always look a little down.
 *
 * Looking DOWN (toward a lap or desk, where a second phone or notes would be) is treated strictly.
 * Looking UP is ignored and looking to the SIDE is lenient: people look away for several seconds
 * while they think, mostly with the eyes and not the head. Sources for every limit: RESEARCH.md.
 *
 * Poor light (dark, or backlit by a window) is not the student's fault: no face in poor light is
 * recorded as poor lighting, not as "no face", and eye direction, which needs visible eyes, is
 * ignored until the light is good again (head direction still counts).
 */
import type { Light } from './lighting';

export interface Limits {
  /** head turned left or right, degrees from the calibrated pose */
  yawDeg: number;
  /** head tilted down, degrees from the calibrated pose */
  pitchDownDeg: number;
  /** head tilted up, degrees: only a big tilt counts (thinking looks up) */
  pitchUpDeg: number;
  /** eyes looking down, above the calibrated level (blendshape score 0..1) */
  gazeDown: number;
  /** eyes looking to one side (blendshape score 0..1) */
  gazeSide: number;
  /** a look down counts from this long */
  lookDownMs: number;
  /** a turn to the side counts from this long */
  lookAwayMs: number;
  /** a shorter look down still counts as a glance from this long */
  glanceMinMs: number;
  /** this many glances down within `glanceWindowMs` is a burst (reading a second screen) */
  glanceCount: number;
  glanceWindowMs: number;
  /** no face in view counts from this long */
  noFaceMs: number;
  /** a second face counts after this long in view */
  multiFaceMs: number;
  /** at most one "second face", "phone" or "glances" event this often */
  cooldownMs: number;
  /** one check at or above this phone confidence counts on its own */
  phoneStrong: number;
  /** weaker sightings count when seen in `phoneHits` of the last `phoneWindow` checks */
  phoneWeak: number;
  /** with a hand held up in view, an even weaker sighting counts as a weak one */
  phoneWithHand: number;
  /** a hand held up in view counts from this long */
  handMs: number;
  phoneHits: number;
  phoneWindow: number;
  /** mouth movement (jawOpen spread) over `talkWindowMs` that looks like talking */
  talkSpread: number;
  talkWindowMs: number;
  /** talking counts from this long */
  talkMs: number;
  /** poor light counts (as `cam_poor_light`, never as no face) from this long */
  poorLightMs: number;
  /** calibration lasts this long, with at least `calibrationFrames` frames of one face */
  calibrationMs: number;
  calibrationFrames: number;
}

export const DEFAULT_LIMITS: Limits = {
  yawDeg: 20,
  pitchDownDeg: 15,
  pitchUpDeg: 30,
  gazeDown: 0.3,
  gazeSide: 0.5,
  lookDownMs: 2000,
  lookAwayMs: 3000,
  glanceMinMs: 700,
  glanceCount: 4,
  glanceWindowMs: 60_000,
  noFaceMs: 3000,
  multiFaceMs: 1000,
  cooldownMs: 15_000,
  phoneStrong: 0.45,
  phoneWeak: 0.25,
  phoneWithHand: 0.1,
  handMs: 2000,
  phoneHits: 2,
  phoneWindow: 3,
  talkSpread: 0.08,
  talkWindowMs: 5000,
  talkMs: 3000,
  poorLightMs: 10_000,
  calibrationMs: 3000,
  calibrationFrames: 5,
};

export type CamKind = 'cam_look_down' | 'cam_glances' | 'cam_look_away' | 'cam_no_face' | 'cam_faces' | 'cam_phone' | 'cam_talking' | 'cam_hand' | 'cam_poor_light' | 'cam_off';

export interface CamEvent {
  kind: CamKind;
  /** ms since epoch when it started */
  at: number;
  /** `ms` for how long it lasted, `n` faces or glances, `score` for a phone */
  meta?: Record<string, number>;
}

export interface Frame {
  /** ms since epoch */
  t: number;
  faces: number;
  /** degrees, for the first face (sign does not matter) */
  yaw?: number;
  pitch?: number;
  /** nose height between eyes and chin (0..1, grows when the head tilts down) */
  nose?: number;
  /** 0..1 eye blendshape scores, for the first face */
  down?: number;
  side?: number;
  /** 0..1 jawOpen blendshape score */
  jaw?: number;
  /** best phone score when the detector ran on this frame; undefined when it did not */
  phone?: number;
  /** hands held up in view, when the hand model ran on this frame; undefined when it did not */
  hands?: number;
  /** the frame's lighting (see lighting.ts); undefined is treated as good */
  light?: Light;
}

export type Status = 'calibrating' | 'ok' | 'looking_down' | 'looking_away' | 'no_face' | 'poor_light' | 'multi_face';

export interface LiveState {
  status: Status;
  /** 0..1 while calibrating, then 1 */
  calibration: number;
  /** change from the calibrated pose, when there is one face */
  offsets: { yaw: number; pitch: number; nose: number; down: number; side: number } | null;
  /** a phone was seen in the last check */
  phone: boolean;
  /** the last phone score (0..1) */
  phoneScore: number;
  /** a hand is held up in view */
  hand: boolean;
  /** the mouth is moving as if talking */
  talking: boolean;
  /** jawOpen spread over the talk window */
  mouth: number;
  /** glances down in the last `glanceWindowMs` */
  glances: number;
  /** the light is too poor to trust the eyes (or to blame a missing face) */
  poorLight: boolean;
  /** how long the current look down, look away or missing face has lasted, ms */
  episodeMs: number;
}

/**
 * Head yaw and pitch in degrees from MediaPipe's 4x4 facial transformation matrix
 * (column-major). Only the size of the change from calibration is used.
 */
export function poseFromMatrix(m: ArrayLike<number>): { yaw: number; pitch: number } {
  const deg = 180 / Math.PI;
  return {
    yaw: Math.asin(Math.max(-1, Math.min(1, -m[2]))) * deg,
    pitch: Math.atan2(m[6], m[10]) * deg,
  };
}

/**
 * Where the nose tip sits between the eyes and the chin, in image rows (which grow downward).
 * It grows when the head tilts down, so it tells down from up whatever the matrix's signs are.
 * Landmarks: 1 nose tip, 33 and 263 outer eye corners, 152 chin.
 */
export function noseFromLandmarks(p: ReadonlyArray<{ y: number }>): number | undefined {
  if (p.length < 264) return undefined;
  const eyes = (p[33].y + p[263].y) / 2;
  const span = p[152].y - eyes;
  return span > 1e-6 ? (p[1].y - eyes) / span : undefined;
}

/** Where the eyes look and how open the jaw is, from the face blendshapes (scores 0..1). */
export function gazeFromBlendshapes(cats: ReadonlyArray<{ categoryName: string; score: number }>): { down: number; side: number; jaw: number } {
  const s = (name: string) => cats.find((c) => c.categoryName === name)?.score ?? 0;
  const down = (s('eyeLookDownLeft') + s('eyeLookDownRight')) / 2;
  // looking to one side moves one eye out and the other in
  const side = Math.max((s('eyeLookOutLeft') + s('eyeLookInRight')) / 2, (s('eyeLookInLeft') + s('eyeLookOutRight')) / 2);
  return { down, side, jaw: s('jawOpen') };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

interface Pose {
  yaw: number;
  pitch: number;
  nose: number;
  down: number;
}

type Offsets = NonNullable<LiveState['offsets']>;

export class SignalTracker {
  readonly limits: Limits;
  private calib: Pose[] = [];
  private calibStart: number | null = null;
  private base: Pose | null = null;
  private downStart: number | null = null;
  private awayStart: number | null = null;
  private noFaceStart: number | null = null;
  private multiStart: number | null = null;
  private talkStart: number | null = null;
  private poorStart: number | null = null;
  private glanceTimes: number[] = [];
  private lastFacesEvent = -Infinity;
  private lastPhoneEvent = -Infinity;
  private lastGlanceEvent = -Infinity;
  private phoneChecks: boolean[] = [];
  private lastPhoneScore = 0;
  private handsUp = 0;
  private handStart: number | null = null;
  private jaw: { t: number; v: number }[] = [];
  private live: LiveState = { status: 'calibrating', calibration: 0, offsets: null, phone: false, phoneScore: 0, hand: false, talking: false, mouth: 0, glances: 0, poorLight: false, episodeMs: 0 };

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
    this.downStart = this.awayStart = null;
  }

  push(f: Frame): CamEvent[] {
    const L = this.limits;
    const out: CamEvent[] = [];
    let offsets: Offsets | null = null;
    const poor = f.light === 'dark' || f.light === 'backlit';

    // poor light: recorded on its own, so it is never mistaken for the student leaving
    if (poor) this.poorStart ??= f.t;
    else this.endPoorLight(f.t, out);

    // no face in view (in poor light the camera may simply not see it: not counted as no face)
    if (f.faces === 0) {
      this.endLooks(f.t, out);
      if (poor) this.noFaceStart = null;
      else this.noFaceStart ??= f.t;
    } else {
      this.endNoFace(f.t, out);
    }

    // a second face, in view for a moment (one odd frame does not count)
    if (f.faces >= 2) {
      this.endLooks(f.t, out);
      this.multiStart ??= f.t;
      if (f.t - this.multiStart >= L.multiFaceMs && f.t - this.lastFacesEvent >= L.cooldownMs) {
        out.push({ kind: 'cam_faces', at: this.multiStart, meta: { n: f.faces } });
        this.lastFacesEvent = f.t;
      }
    } else {
      this.multiStart = null;
    }

    // calibration, then looking down or away
    if (f.faces === 1 && f.yaw !== undefined && f.pitch !== undefined) {
      const pose: Pose = { yaw: f.yaw, pitch: f.pitch, nose: f.nose ?? 0, down: f.down ?? 0 };
      if (!this.base) {
        this.calibStart ??= f.t;
        this.calib.push(pose);
        if (f.t - this.calibStart >= L.calibrationMs && this.calib.length >= L.calibrationFrames) {
          this.base = {
            yaw: median(this.calib.map((p) => p.yaw)),
            pitch: median(this.calib.map((p) => p.pitch)),
            nose: median(this.calib.map((p) => p.nose)),
            down: median(this.calib.map((p) => p.down)),
          };
        }
      } else {
        offsets = { yaw: pose.yaw - this.base.yaw, pitch: pose.pitch - this.base.pitch, nose: pose.nose - this.base.nose, down: pose.down - this.base.down, side: f.side ?? 0 };
        const eyes = !poor; // eye blendshapes need visible eyes
        if (this.isDown(offsets, eyes)) {
          this.downStart ??= f.t;
          this.endAway(f.t, out);
        } else {
          this.endDown(f.t, out);
          if (this.isAway(offsets, eyes)) this.awayStart ??= f.t;
          else this.endAway(f.t, out);
        }
      }
      this.trackMouth(f, out);
    } else {
      this.endTalk(f.t, out);
    }

    // hands held up in view (the hand model runs with the phone checks; its answer holds between them)
    if (f.hands !== undefined) {
      this.handsUp = f.hands;
      if (f.hands > 0) this.handStart ??= f.t;
      else this.endHand(f.t, out);
    }

    // a phone in view: one strong sighting, or weaker ones in `phoneHits` of `phoneWindow` checks;
    // with a hand held up, an even weaker score counts as a weaker sighting
    let phoneNow = this.live.phone;
    if (f.phone !== undefined) {
      this.lastPhoneScore = f.phone;
      const weak = f.phone >= L.phoneWeak || (this.handsUp > 0 && f.phone >= L.phoneWithHand);
      phoneNow = weak;
      this.phoneChecks = [...this.phoneChecks, weak].slice(-L.phoneWindow);
      const weakHits = this.phoneChecks.filter(Boolean).length;
      if ((f.phone >= L.phoneStrong || weakHits >= L.phoneHits) && f.t - this.lastPhoneEvent >= L.cooldownMs) {
        out.push({ kind: 'cam_phone', at: f.t, meta: { score: Math.round(f.phone * 100) / 100, hand: this.handsUp > 0 ? 1 : 0 } });
        this.lastPhoneEvent = f.t;
        this.phoneChecks = [];
      }
    }

    this.glanceTimes = this.glanceTimes.filter((t) => f.t - t <= L.glanceWindowMs);
    this.live = this.describe(f, offsets, phoneNow, poor);
    return out;
  }

  /** Close any open episode, e.g. when the page is hidden or checking stops. */
  flush(t: number): CamEvent[] {
    const out: CamEvent[] = [];
    this.endLooks(t, out);
    this.endNoFace(t, out);
    this.endTalk(t, out);
    this.endPoorLight(t, out);
    this.endHand(t, out);
    this.multiStart = null;
    this.jaw = [];
    return out;
  }

  private describe(f: Frame, offsets: Offsets | null, phone: boolean, poor: boolean): LiveState {
    const L = this.limits;
    const calibration = this.base ? 1 : this.calibStart === null ? 0 : Math.min(0.99, (f.t - this.calibStart) / L.calibrationMs);
    let status: Status = this.base ? 'ok' : 'calibrating';
    let episodeMs = 0;
    if (f.faces === 0 && poor) {
      status = 'poor_light';
      episodeMs = f.t - (this.poorStart ?? f.t);
    } else if (f.faces === 0 && this.noFaceStart !== null) {
      status = 'no_face';
      episodeMs = f.t - this.noFaceStart;
    } else if (f.faces >= 2) {
      status = 'multi_face';
    } else if (this.downStart !== null) {
      status = 'looking_down';
      episodeMs = f.t - this.downStart;
    } else if (this.awayStart !== null) {
      status = 'looking_away';
      episodeMs = f.t - this.awayStart;
    }
    return { status, calibration, offsets, phone, phoneScore: this.lastPhoneScore, hand: this.handsUp > 0, talking: this.talkStart !== null, mouth: this.mouthSpread(), glances: this.glanceTimes.length, poorLight: poor, episodeMs };
  }

  /** Down: the eyes drop below their calibrated level, or the head tilts down. */
  private isDown(o: Offsets, eyes: boolean): boolean {
    const L = this.limits;
    return (eyes && o.down > L.gazeDown) || (Math.abs(o.pitch) > L.pitchDownDeg && o.nose > 0);
  }

  /** Away: the head turns to the side, the eyes look to one side, or the head tips far up. */
  private isAway(o: Offsets, eyes: boolean): boolean {
    const L = this.limits;
    return Math.abs(o.yaw) > L.yawDeg || (eyes && o.side > L.gazeSide) || (Math.abs(o.pitch) > L.pitchUpDeg && o.nose < 0);
  }

  private endHand(t: number, out: CamEvent[]) {
    if (this.handStart !== null && t - this.handStart >= this.limits.handMs) {
      out.push({ kind: 'cam_hand', at: this.handStart, meta: { ms: t - this.handStart } });
    }
    this.handStart = null;
  }

  private endPoorLight(t: number, out: CamEvent[]) {
    if (this.poorStart !== null && t - this.poorStart >= this.limits.poorLightMs) {
      out.push({ kind: 'cam_poor_light', at: this.poorStart, meta: { ms: t - this.poorStart } });
    }
    this.poorStart = null;
  }

  private trackMouth(f: Frame, out: CamEvent[]) {
    const L = this.limits;
    if (f.jaw === undefined) return;
    this.jaw = [...this.jaw, { t: f.t, v: f.jaw }].filter((s) => f.t - s.t <= L.talkWindowMs);
    const talking = this.jaw.length >= 6 && this.mouthSpread() >= L.talkSpread;
    if (talking) this.talkStart ??= f.t;
    else this.endTalk(f.t, out);
  }

  private mouthSpread(): number {
    const n = this.jaw.length;
    if (n < 2) return 0;
    const mean = this.jaw.reduce((s, x) => s + x.v, 0) / n;
    return Math.sqrt(this.jaw.reduce((s, x) => s + (x.v - mean) ** 2, 0) / n);
  }

  private endLooks(t: number, out: CamEvent[]) {
    this.endDown(t, out);
    this.endAway(t, out);
  }

  private endDown(t: number, out: CamEvent[]) {
    const L = this.limits;
    if (this.downStart === null) return;
    const ms = t - this.downStart;
    if (ms >= L.lookDownMs) out.push({ kind: 'cam_look_down', at: this.downStart, meta: { ms } });
    if (ms >= L.glanceMinMs) {
      this.glanceTimes = [...this.glanceTimes.filter((g) => t - g <= L.glanceWindowMs), t];
      if (this.glanceTimes.length >= L.glanceCount && t - this.lastGlanceEvent >= L.glanceWindowMs) {
        out.push({ kind: 'cam_glances', at: this.glanceTimes[0], meta: { n: this.glanceTimes.length, ms: t - this.glanceTimes[0] } });
        this.lastGlanceEvent = t;
      }
    }
    this.downStart = null;
  }

  private endAway(t: number, out: CamEvent[]) {
    if (this.awayStart !== null && t - this.awayStart >= this.limits.lookAwayMs) {
      out.push({ kind: 'cam_look_away', at: this.awayStart, meta: { ms: t - this.awayStart } });
    }
    this.awayStart = null;
  }

  private endNoFace(t: number, out: CamEvent[]) {
    if (this.noFaceStart !== null && t - this.noFaceStart >= this.limits.noFaceMs) {
      out.push({ kind: 'cam_no_face', at: this.noFaceStart, meta: { ms: t - this.noFaceStart } });
    }
    this.noFaceStart = null;
  }

  private endTalk(t: number, out: CamEvent[]) {
    if (this.talkStart !== null && t - this.talkStart >= this.limits.talkMs) {
      out.push({ kind: 'cam_talking', at: this.talkStart, meta: { ms: t - this.talkStart } });
    }
    this.talkStart = null;
  }
}
