/**
 * Runs MediaPipe on the device camera and reports what it sees. No video leaves the device:
 * the caller gets camera events ("looked away for 4 s", "phone seen") and, if it asks, each
 * frame's raw result for drawing.
 *
 *   const proctor = new CameraProctor({ onEvent: (e) => send(e) });
 *   await proctor.start();          // asks for the camera
 *   proctor.stop();
 *
 * The WASM runtime and models are loaded from `assetBase` (default `/mediapipe`), filled by
 * `pnpm models`. Serving them from your own origin keeps a strict CSP working; WebAssembly
 * still needs `'wasm-unsafe-eval'` in `script-src`.
 *
 * Lighting, every check: the frame is drawn to a small canvas, the face's brightness is compared
 * with the background's, and a dark or backlit frame is enhanced (gamma, CLAHE) before MediaPipe
 * sees it. Where the browser allows it (mostly Chrome on Android), the camera's exposure is also
 * steered toward the face. See lighting.ts and RESEARCH.md.
 */
import type { Detection, FaceLandmarker, FaceLandmarkerResult, HandLandmarker, NormalizedLandmark, ObjectDetector } from '@mediapipe/tasks-vision';
import { type Box, type Enhancement, type Light, type LightStats, boxFromPoints, centreBox, classify, enhance, enhancementFor, measure } from './lighting';
import { type PhoneHit, type PlainBox, phoneCrops, phoneScore, toFrame } from './tiles';
import { type CamEvent, type Frame, type Limits, type LiveState, SignalTracker, gazeFromBlendshapes, noseFromLandmarks, poseFromMatrix } from './signals';

export type ProctorStatus = 'idle' | 'starting' | 'running' | 'denied' | 'unsupported' | 'error' | 'stopped';

/** How the camera's exposure is being handled: by the browser alone, metered on the face, or raised. */
export type ExposureControl = 'unsupported' | 'auto' | 'face' | 'raised';

export interface LightInfo {
  light: Light;
  stats: LightStats;
  /** what was done to the frame before detection */
  enhancement: Enhancement;
  exposure: ExposureControl;
}

/** How long checks take on this device. */
export interface Timing {
  /** the last check, ms (face, plus phone and hands when they ran) */
  checkMs: number;
  /** a running average of phone and hand checks, ms */
  phoneMs: number;
  /** checks per second actually reached */
  perSecond: number;
}

export interface FrameInfo {
  frame: Frame;
  timing: Timing;
  state: LiveState;
  /** face points of every face, for drawing (0..1 of the frame) */
  faces: NormalizedLandmark[][];
  /** phones found on this frame, when the detector ran (pixels of `input`), with their phone score */
  phones: PhoneHit[] | null;
  /** hands found on this frame, when the hand model ran (0..1 of the frame) */
  hands: NormalizedLandmark[][] | null;
  /** the size of the frame the models saw */
  input: { width: number; height: number };
  light: LightInfo;
}

export interface ProctorOptions {
  /** where the `wasm/` folder and model files are served */
  assetBase?: string;
  /**
   * Face check interval (default 250 ms). The real interval adapts: the loop always rests at least
   * as long as the last check took, so a slow phone checks less often instead of stuttering.
   */
  faceEveryMs?: number;
  /** phone (and hand) check interval (default 500 ms); a phone shows up within about one interval */
  phoneEveryMs?: number;
  /** turn the phone detector off */
  detectPhones?: boolean;
  /** where the phone detector runs: 'auto' (default) follows `delegate`; 'CPU' forces the int8 model */
  phoneDelegate?: 'auto' | 'GPU' | 'CPU';
  /** also check two zoomed crops beside the face, where phones are held (default true) */
  phoneCrops?: boolean;
  /** run the hand model: a hand held up counts, and makes weaker phone sightings count (default true) */
  detectHands?: boolean;
  /**
   * 'lite2' (default) is the more accurate detector (COCO mAP 33.97 against 25.69) at about
   * 71 ms a check in MediaPipe's CPU benchmark; 'lite0' is faster for very old devices. A missing lite2 file
   * falls back to lite0.
   */
  phoneModel?: 'lite2' | 'lite0';
  /** 'auto' (default) brightens dark frames and evens out backlit ones before detection */
  enhance?: 'auto' | 'off';
  /** steer the camera's exposure toward the face where the browser allows it (default true) */
  faceExposure?: boolean;
  /** 'auto' uses the CPU on iPhone and iPad (Safari's GPU path has had bugs), else the GPU */
  delegate?: 'auto' | 'GPU' | 'CPU';
  limits?: Partial<Limits>;
  /** a camera you already opened; otherwise the front camera is requested */
  stream?: MediaStream;
  /** a video element to show the camera in; otherwise an invisible one is added to the page */
  video?: HTMLVideoElement;
  onEvent?: (e: CamEvent) => void;
  onFrame?: (info: FrameInfo) => void;
  onStatus?: (s: ProctorStatus, detail?: string) => void;
}

export const isAppleTouch = (): boolean =>
  typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export class CameraProctor {
  readonly tracker: SignalTracker;
  private opts: Required<Pick<ProctorOptions, 'assetBase' | 'faceEveryMs' | 'phoneEveryMs' | 'detectPhones' | 'delegate' | 'phoneModel' | 'enhance' | 'faceExposure' | 'phoneCrops' | 'detectHands'>> & ProctorOptions;
  private status: ProctorStatus = 'idle';
  private stream: MediaStream | null = null;
  private ownStream = false;
  private video: HTMLVideoElement | null = null;
  private ownVideo = false;
  private face: FaceLandmarker | null = null;
  private phone: ObjectDetector | null = null;
  private hand: HandLandmarker | null = null;
  private tile: HTMLCanvasElement | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastPhoneAt = -Infinity;
  private phoneModelUsed: string | null = null;
  private lastTs = 0;
  private hidden = false;
  private work: HTMLCanvasElement | null = null;
  private lastBox: Box | null = null;
  private exposure: ExposureControl = 'unsupported';
  private exposureCaps: Record<string, unknown> = {};
  private compensation = 0;
  private lastExposureAt = 0;
  private timing: Timing = { checkMs: 0, phoneMs: 0, perSecond: 0 };
  private lastCheckAt = 0;
  private readonly onVisibility = () => this.visibilityChanged();

  constructor(opts: ProctorOptions = {}) {
    this.opts = { assetBase: '/mediapipe', faceEveryMs: 250, phoneEveryMs: 500, detectPhones: true, delegate: 'auto', phoneModel: 'lite2', enhance: 'auto', faceExposure: true, phoneCrops: true, detectHands: true, ...opts };
    this.tracker = new SignalTracker(opts.limits);
  }

  get currentStatus(): ProctorStatus {
    return this.status;
  }

  get videoElement(): HTMLVideoElement | null {
    return this.video;
  }

  /** The canvas the models see (after any enhancement): useful to show "what the model sees". */
  get modelView(): HTMLCanvasElement | null {
    return this.work;
  }

  /** Which phone detector loaded and where, e.g. 'efficientdet_lite2 (GPU)', or null when none did. */
  get phoneDetector(): string | null {
    return this.phoneModelUsed;
  }

  /** Ask for the camera, load the models and start checking. */
  async start(): Promise<ProctorStatus> {
    if (this.status === 'running' || this.status === 'starting') return this.status;
    this.setStatus('starting');
    try {
      this.stream = this.opts.stream ?? null;
      if (!this.stream) {
        if (!navigator.mediaDevices?.getUserMedia) return this.setStatus('unsupported', 'This browser cannot open the camera.');
        this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
        this.ownStream = true;
      }
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') return this.setStatus('denied', 'The camera was not allowed.');
      const why: Record<string, string> = {
        NotFoundError: 'No camera was found on this device.',
        NotReadableError: 'The camera is in use by another app. Close it and try again.',
        OverconstrainedError: 'This camera cannot be used here.',
      };
      return this.setStatus('error', why[name] ?? (e instanceof Error ? e.message : String(e)));
    }
    this.stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      this.emit([{ kind: 'cam_off', at: Date.now() }]);
      this.stop('error');
    });
    this.setupExposure();

    this.video = this.opts.video ?? null;
    if (!this.video) {
      // Safari decodes frames only for a video in the page: keep one there, invisible.
      this.video = document.createElement('video');
      Object.assign(this.video.style, { position: 'fixed', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none', left: '0', top: '0' });
      this.video.setAttribute('aria-hidden', 'true');
      document.body.appendChild(this.video);
      this.ownVideo = true;
    }
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = this.stream;
    await this.video.play().catch(() => {});

    try {
      await this.loadModels();
    } catch (e) {
      this.stop('error');
      return this.setStatus('error', `Could not load the models from ${this.opts.assetBase}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (this.currentStatus !== 'starting') {
      // stopped while the models were loading: free what arrived late
      this.face?.close();
      this.phone?.close();
      this.hand?.close();
      this.face = this.phone = this.hand = null;
      return this.status;
    }
    document.addEventListener('visibilitychange', this.onVisibility);
    this.setStatus('running');
    this.loop();
    return this.status;
  }

  /** Stop the camera and free the models. Open episodes are reported first. */
  stop(final: ProctorStatus = 'stopped'): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.emit(this.tracker.flush(Date.now()));
    this.face?.close();
    this.phone?.close();
    this.hand?.close();
    this.face = this.phone = this.hand = null;
    if (this.ownStream) this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ownVideo) this.video?.remove();
    this.stream = null;
    this.video = null;
    this.lastBox = null;
    this.compensation = 0;
    this.exposure = 'unsupported';
    this.setStatus(final);
  }

  private async loadModels() {
    const { FilesetResolver, FaceLandmarker, HandLandmarker, ObjectDetector } = await import('@mediapipe/tasks-vision');
    const files = await FilesetResolver.forVisionTasks(`${this.opts.assetBase}/wasm`);
    const order: ('GPU' | 'CPU')[] = this.opts.delegate === 'auto' ? (isAppleTouch() ? ['CPU'] : ['GPU', 'CPU']) : [this.opts.delegate];
    const make = async <T>(fn: (d: 'GPU' | 'CPU') => Promise<T>): Promise<T> => {
      let last: unknown;
      for (const d of order) {
        try {
          return await fn(d);
        } catch (e) {
          last = e;
        }
      }
      throw last;
    };
    this.face = await make((delegate) =>
      FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: `${this.opts.assetBase}/face_landmarker.task`, delegate },
        runningMode: 'VIDEO',
        numFaces: 2,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      }),
    );
    if (this.opts.detectPhones) {
      // Low threshold here: the tracker decides what counts (one strong or repeated weak sightings).
      // The int8 models do not run on the GPU (MediaPipe lists no GPU figure for them, and on some
      // phones they load there and then find nothing), so the GPU gets the float16 file.
      const detector = (model: string, delegate: 'GPU' | 'CPU') =>
        ObjectDetector.createFromOptions(files, {
          baseOptions: { modelAssetPath: `${this.opts.assetBase}/${model}${delegate === 'GPU' ? '_fp16' : ''}.tflite`, delegate },
          runningMode: 'VIDEO',
          categoryAllowlist: ['cell phone', 'remote'],
          scoreThreshold: 0.08,
          maxResults: 5,
        });
      const models = this.opts.phoneModel === 'lite0' ? ['efficientdet_lite0'] : ['efficientdet_lite2', 'efficientdet_lite0'];
      const phoneOrder = this.opts.phoneDelegate && this.opts.phoneDelegate !== 'auto' ? [this.opts.phoneDelegate] : order;
      outer: for (const model of models) {
        for (const delegate of phoneOrder) {
          // A missing phone model leaves the face checks working.
          this.phone = await detector(model, delegate).catch(() => null);
          if (this.phone) {
            this.phoneModelUsed = `${model} (${delegate})`;
            break outer;
          }
        }
      }
    }
    if (this.opts.detectHands) {
      this.hand = await make((delegate) =>
        HandLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: `${this.opts.assetBase}/hand_landmarker.task`, delegate },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.35,
          minHandPresenceConfidence: 0.35,
        }),
      ).catch(() => null);
    }
  }

  private loop = () => {
    if (this.status !== 'running') return;
    const t0 = performance.now();
    try {
      this.check();
    } catch (e) {
      this.opts.onStatus?.('running', `A frame could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Rest at least as long as the check took: at most half the time goes to checking, so a slow
    // phone checks less often instead of freezing the page.
    const took = performance.now() - t0;
    this.timer = setTimeout(this.loop, Math.max(this.opts.faceEveryMs - took, took, 16));
  };

  private check() {
    const checkStart = performance.now();
    const video = this.video;
    if (!video || !this.face || this.hidden || video.readyState < 2 || !video.videoWidth) return;

    // the frame, small: measure its light, and enhance it when it is dark or backlit
    const W = Math.min(480, video.videoWidth);
    const H = Math.round((video.videoHeight * W) / video.videoWidth);
    this.work ??= document.createElement('canvas');
    if (this.work.width !== W || this.work.height !== H) {
      this.work.width = W;
      this.work.height = H;
    }
    const ctx = this.work.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, W, H);
    const img = ctx.getImageData(0, 0, W, H);
    const stats = measure(img.data, W, H, this.lastBox ?? centreBox(W, H));
    const light = classify(stats);
    let kind: Enhancement = this.opts.enhance === 'off' ? 'none' : enhancementFor(light, stats);
    if (kind !== 'none') {
      enhance(img.data, W, H, kind, stats);
      ctx.putImageData(img, 0, 0);
    }

    // MediaPipe needs strictly increasing timestamps
    const next = () => (this.lastTs = Math.max(performance.now(), this.lastTs + 1));
    let r: FaceLandmarkerResult = this.face.detectForVideo(this.work, next());
    if (!r.faceLandmarks.length && kind === 'none' && this.opts.enhance !== 'off' && stats.face < 110) {
      // a second chance for a dim face the classifier let through
      const again = ctx.getImageData(0, 0, W, H);
      kind = 'gamma+clahe';
      enhance(again.data, W, H, kind, stats);
      ctx.putImageData(again, 0, 0);
      r = this.face.detectForVideo(this.work, next());
    }

    const frame: Frame = { t: Date.now(), faces: r.faceLandmarks.length, light };
    const m = r.facialTransformationMatrixes?.[0]?.data;
    if (m) Object.assign(frame, poseFromMatrix(m));
    const cats = r.faceBlendshapes?.[0]?.categories;
    if (cats) Object.assign(frame, gazeFromBlendshapes(cats));
    const points = r.faceLandmarks[0];
    if (points) frame.nose = noseFromLandmarks(points);
    this.lastBox = points ? boxFromPoints(points, W, H) : null;

    let phones: PhoneHit[] | null = null;
    let hands: FrameInfo['hands'] = null;
    // phone and hand checks: due every phoneEveryMs, or later when they are slow on this device
    const phoneDue = Math.max(this.opts.phoneEveryMs, this.timing.phoneMs * 2);
    if ((this.phone || this.hand) && frame.t - this.lastPhoneAt >= phoneDue) {
      this.lastPhoneAt = frame.t;
      const p0 = performance.now();
      if (this.phone) {
        phones = this.findPhones(this.phone, this.work, W, H, next);
        frame.phone = Math.max(0, ...phones.map((p) => p.score));
      }
      if (this.hand) {
        hands = this.hand.detectForVideo(this.work, next()).landmarks;
        // a hand counts when a real part of it is in view, not just fingertips at the bottom edge
        frame.hands = hands.filter((pts) => {
          const ys = pts.map((p) => p.y);
          return Math.min(...ys) < 0.85 && Math.max(...ys) - Math.min(...ys) > 0.08;
        }).length;
      }
      const took = performance.now() - p0;
      this.timing.phoneMs = this.timing.phoneMs ? this.timing.phoneMs * 0.7 + took * 0.3 : took;
      // something phone-like or a hand: look again on the next tick, to confirm it quickly
      if ((frame.phone ?? 0) >= 0.1 || (frame.hands ?? 0) > 0) this.lastPhoneAt = frame.t - phoneDue + this.opts.faceEveryMs;
    }
    this.steerExposure(light, W, H);
    this.emit(this.tracker.push(frame));
    const now = performance.now();
    if (this.lastCheckAt) this.timing.perSecond = this.timing.perSecond * 0.8 + (1000 / Math.max(1, now - this.lastCheckAt)) * 0.2;
    this.timing.checkMs = now - checkStart;
    this.lastCheckAt = now;
    this.opts.onFrame?.({
      frame,
      timing: { ...this.timing },
      state: this.tracker.state,
      faces: r.faceLandmarks,
      phones,
      hands,
      input: { width: W, height: H },
      light: { light, stats, enhancement: kind, exposure: this.exposure },
    });
  }

  /** The phone detector on the whole frame and on two zoomed crops beside the face; boxes in frame pixels. */
  private findPhones(detector: ObjectDetector, work: HTMLCanvasElement, W: number, H: number, next: () => number): PhoneHit[] {
    const found: PhoneHit[] = [];
    const add = (dets: Detection[], map: (b: PlainBox) => PlainBox) => {
      for (const d of dets) {
        const score = phoneScore(d.categories);
        if (d.boundingBox && score > 0) found.push({ box: map(d.boundingBox), score });
      }
    };
    add(detector.detectForVideo(work, next()).detections, (b) => ({ originX: b.originX, originY: b.originY, width: b.width, height: b.height }));
    if (this.opts.phoneCrops) {
      this.tile ??= document.createElement('canvas');
      const tctx = this.tile.getContext('2d');
      if (tctx) {
        for (const crop of phoneCrops(W, H)) {
          const scale = Math.min(2, W / crop.w); // zoom the crop up to the frame's width
          this.tile.width = Math.round(crop.w * scale);
          this.tile.height = Math.round(crop.h * scale);
          tctx.drawImage(work, crop.x, crop.y, crop.w, crop.h, 0, 0, this.tile.width, this.tile.height);
          add(detector.detectForVideo(this.tile, next()).detections, (b) => toFrame(b, crop, scale));
        }
      }
    }
    return found;
  }

  /** Reads what the camera lets a page control (Image Capture constraints; mostly Chrome on Android). */
  private setupExposure() {
    if (!this.opts.faceExposure) return;
    const track = this.stream?.getVideoTracks()[0];
    const caps = (track?.getCapabilities?.() ?? {}) as Record<string, unknown>;
    this.exposureCaps = caps;
    const modes = caps.exposureMode as string[] | undefined;
    if (modes?.includes('continuous') || 'pointsOfInterest' in caps || 'exposureCompensation' in caps) this.exposure = 'auto';
  }

  /**
   * Meters the exposure on the face (pointsOfInterest) and, in poor light, raises exposure
   * compensation step by step; lowers it again once the light is good. At most every 2 s.
   */
  private steerExposure(light: Light, W: number, H: number) {
    if (this.exposure === 'unsupported' || Date.now() - this.lastExposureAt < 2000) return;
    const track = this.stream?.getVideoTracks()[0];
    if (!track) return;
    this.lastExposureAt = Date.now();
    const caps = this.exposureCaps;
    const adv: Record<string, unknown> = {};
    if ((caps.exposureMode as string[] | undefined)?.includes('continuous')) adv.exposureMode = 'continuous';
    const box = this.lastBox;
    if ('pointsOfInterest' in caps && box) adv.pointsOfInterest = [{ x: (box.x0 + box.x1) / 2 / W, y: (box.y0 + box.y1) / 2 / H }];
    const comp = caps.exposureCompensation as { min: number; max: number; step: number } | undefined;
    const poor = light === 'dark' || light === 'backlit';
    if (comp && comp.max > 0) {
      const step = comp.step || comp.max / 6;
      const target = poor ? Math.min(comp.max, comp.max * 0.7) : 0;
      if (this.compensation < target) this.compensation = Math.min(target, this.compensation + step);
      else if (this.compensation > target) this.compensation = Math.max(target, this.compensation - step);
      adv.exposureCompensation = this.compensation;
    }
    if (!Object.keys(adv).length) return;
    track
      .applyConstraints({ advanced: [adv as MediaTrackConstraintSet] })
      .then(() => {
        this.exposure = this.compensation > 0 ? 'raised' : adv.pointsOfInterest ? 'face' : 'auto';
      })
      .catch(() => {
        this.exposure = 'unsupported'; // the camera refused: leave exposure to the browser
      });
  }

  private visibilityChanged() {
    const hidden = document.visibilityState === 'hidden';
    // The browser pauses the camera while the page is hidden; leaving the page is the quiz's
    // own warning, so the camera only closes what it had open.
    if (hidden && !this.hidden) this.emit(this.tracker.flush(Date.now()));
    this.hidden = hidden;
  }

  private emit(events: CamEvent[]) {
    for (const e of events) this.opts.onEvent?.(e);
  }

  private setStatus(s: ProctorStatus, detail?: string): ProctorStatus {
    this.status = s;
    this.opts.onStatus?.(s, detail);
    return s;
  }
}
