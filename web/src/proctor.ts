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
 */
import type { Detection, FaceLandmarker, FaceLandmarkerResult, NormalizedLandmark, ObjectDetector } from '@mediapipe/tasks-vision';
import { type CamEvent, type Frame, type Limits, type LiveState, SignalTracker, gazeFromBlendshapes, noseFromLandmarks, poseFromMatrix } from './signals';

export type ProctorStatus = 'idle' | 'starting' | 'running' | 'denied' | 'unsupported' | 'error' | 'stopped';

export interface FrameInfo {
  frame: Frame;
  state: LiveState;
  /** face points of every face, for drawing (0..1 of the video size) */
  faces: NormalizedLandmark[][];
  /** phones found on this frame, when the detector ran */
  phones: Detection[] | null;
}

export interface ProctorOptions {
  /** where the `wasm/` folder and model files are served */
  assetBase?: string;
  /** face check interval; 500 ms is enough to see a mouth moving, 1000 ms keeps old phones cooler */
  faceEveryMs?: number;
  /** phone check interval (the object detector is heavier) */
  phoneEveryMs?: number;
  /** turn the phone detector off */
  detectPhones?: boolean;
  /**
   * 'lite2' (default) is the more accurate detector (COCO mAP 33.97 against 25.69) at about
   * 71 ms a check in MediaPipe's CPU benchmark; 'lite0' is faster for very old devices. A missing lite2 file
   * falls back to lite0.
   */
  phoneModel?: 'lite2' | 'lite0';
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
  private opts: Required<Pick<ProctorOptions, 'assetBase' | 'faceEveryMs' | 'phoneEveryMs' | 'detectPhones' | 'delegate' | 'phoneModel'>> & ProctorOptions;
  private status: ProctorStatus = 'idle';
  private stream: MediaStream | null = null;
  private ownStream = false;
  private video: HTMLVideoElement | null = null;
  private ownVideo = false;
  private face: FaceLandmarker | null = null;
  private phone: ObjectDetector | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastPhoneAt = -Infinity;
  private phoneModelUsed: string | null = null;
  private lastTs = 0;
  private hidden = false;
  private readonly onVisibility = () => this.visibilityChanged();

  constructor(opts: ProctorOptions = {}) {
    this.opts = { assetBase: '/mediapipe', faceEveryMs: 500, phoneEveryMs: 1000, detectPhones: true, delegate: 'auto', phoneModel: 'lite2', ...opts };
    this.tracker = new SignalTracker(opts.limits);
  }

  get currentStatus(): ProctorStatus {
    return this.status;
  }

  get videoElement(): HTMLVideoElement | null {
    return this.video;
  }

  /** Which phone detector loaded ('efficientdet_lite2', 'efficientdet_lite0'), or null. */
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
      this.face = this.phone = null;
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
    this.face = this.phone = null;
    if (this.ownStream) this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ownVideo) this.video?.remove();
    this.stream = null;
    this.video = null;
    this.setStatus(final);
  }

  private async loadModels() {
    const { FilesetResolver, FaceLandmarker, ObjectDetector } = await import('@mediapipe/tasks-vision');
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
      const detector = (model: string) =>
        make((delegate) =>
          ObjectDetector.createFromOptions(files, {
            baseOptions: { modelAssetPath: `${this.opts.assetBase}/${model}.tflite`, delegate },
            runningMode: 'VIDEO',
            categoryAllowlist: ['cell phone'],
            scoreThreshold: 0.25,
            maxResults: 3,
          }),
        );
      const models = this.opts.phoneModel === 'lite0' ? ['efficientdet_lite0'] : ['efficientdet_lite2', 'efficientdet_lite0'];
      for (const model of models) {
        // A missing phone model leaves the face checks working.
        this.phone = await detector(model).catch(() => null);
        if (this.phone) {
          this.phoneModelUsed = model;
          break;
        }
      }
    }
  }

  private loop = () => {
    if (this.status !== 'running') return;
    try {
      this.check();
    } catch (e) {
      this.opts.onStatus?.('running', `A frame could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.timer = setTimeout(this.loop, this.opts.faceEveryMs);
  };

  private check() {
    const video = this.video;
    if (!video || !this.face || this.hidden || video.readyState < 2) return;
    // MediaPipe needs strictly increasing timestamps
    const ts = Math.max(performance.now(), this.lastTs + 1);
    this.lastTs = ts;
    const r: FaceLandmarkerResult = this.face.detectForVideo(video, ts);
    const frame: Frame = { t: Date.now(), faces: r.faceLandmarks.length };
    const m = r.facialTransformationMatrixes?.[0]?.data;
    if (m) Object.assign(frame, poseFromMatrix(m));
    const cats = r.faceBlendshapes?.[0]?.categories;
    if (cats) Object.assign(frame, gazeFromBlendshapes(cats));
    const points = r.faceLandmarks[0];
    if (points) frame.nose = noseFromLandmarks(points);

    let phones: Detection[] | null = null;
    if (this.phone && frame.t - this.lastPhoneAt >= this.opts.phoneEveryMs) {
      this.lastPhoneAt = frame.t;
      phones = this.phone.detectForVideo(video, ts).detections;
      frame.phone = Math.max(0, ...phones.map((d) => d.categories[0]?.score ?? 0));
    }
    this.emit(this.tracker.push(frame));
    this.opts.onFrame?.({ frame, state: this.tracker.state, faces: r.faceLandmarks, phones });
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
