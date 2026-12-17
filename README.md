# Quiz Proctor Vision

Camera checks for online quizzes that run **entirely on the student's device** with [MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/guide). No video leaves the device: the library reports small events such as "looked away for 4 s" or "phone in view", and an explainable risk score orders attempts for a teacher to review.

Built by OSSC, Don Bosco Institute of Technology, for [OpenQZ](https://github.com/OSSC-DBIT/openqz), and usable by any quiz app.

**Status:** early. The logic is unit-tested and the build passes; it has not yet been tried with real cameras across phones and laptops. Run the detection screen and the mock quiz below before using it in a real exam.

## What it detects

| Event | When |
| --- | --- |
| `cam_look_away` | head turned or tilted, or eyes down or to the side, away from the student's own calibrated pose for over 3 s |
| `cam_no_face` | no face in view for over 5 s |
| `cam_faces` | two or more faces in view for over 1 s |
| `cam_phone` | a phone seen in 2 of the last 3 checks (object detector, "cell phone" class) |
| `cam_off` | the camera stopped during the quiz |

The first seconds are a **calibration**: the student looks at the screen and that pose becomes "normal". Phone users always look a little down, so every check is measured from the calibration, never from a fixed angle. All limits are in `web/src/signals.ts` (`DEFAULT_LIMITS`) and can be changed per quiz.

## Try the detection screen

```bash
cd web
pnpm install
pnpm models     # puts the MediaPipe runtime and models in public/mediapipe/
pnpm dev        # open http://localhost:5173 and press Start camera
```

The screen shows the camera with the face points and phone boxes drawn on it, a live status ("Looking at the screen", "Looking away 2.4 s", "No face in view"), meters for head turn, tilt and eyes against their limits, the event log and the live risk score.

**Collect data for tuning:** run a mock quiz with club members, have some take it honestly and some act out cheating (a second phone, a helper), label each session on the screen and press **Download session (JSON)**. Those files are what you tune the limits and trees with.

## Use it in a quiz

```ts
import { CameraProctor, cameraFeatures, explain } from 'quiz-proctor-vision';

const events = [];
const proctor = new CameraProctor({
  assetBase: '/mediapipe',          // where `pnpm models` put the files
  faceEveryMs: 1000,                // one check a second keeps phones cool
  onEvent: (e) => {
    events.push(e);
    sendToYourServer(e);            // e.g. { kind: 'cam_look_away', at: 1734440000000, meta: { ms: 4200 } }
  },
  onStatus: (s) => console.log(s),  // 'running', 'denied', 'unsupported', 'error', ...
});
await proctor.start();              // ask for the camera on the start page, before the quiz begins
// ...
proctor.stop();

explain(cameraFeatures(events, minutesTaken));
// { risk: 0.6, band: 'review_first', reasons: [{ area: 'camera', reason: 'looked away often', vote: 0.55 }, ...] }
```

Add your own page events to the same feature object (`away_count`, `away_seconds_total`, `longest_away_s`, `offline_seconds`) and answer timing (`slow_correct_hard`) to use the other two trees.

## Rules for using it fairly

- **Review, never punish automatically.** The score orders attempts for a person to look at. Head direction and gaze are noisy in dim rooms, with glasses and on cheap cameras, and a score computed on the student's device can be changed by the student. Recompute it on your server from the events.
- **Ask before the quiz starts.** Request the camera on the start page, so the permission prompt does not count as leaving the quiz.
- **Tell students and get consent.** Say what is checked, that no video leaves the device, and how long events are kept. In India that falls under the DPDP Act.
- **Tune before you trust it.** Run the mock quiz above and change `DEFAULT_LIMITS` and `web/src/trees.json` until honest students are rarely flagged.

## Browsers

| | Notes |
| --- | --- |
| Chrome, Edge (desktop, Android) | everything works; GPU delegate |
| Safari on iPhone and iPad (and every iPhone browser) | works on the CPU delegate (`delegate: 'auto'` picks it); the camera pauses while the page is hidden |
| Firefox | should work on the CPU delegate; not tested yet |

The runtime and models are loaded from your own origin. With a strict Content Security Policy, add `'wasm-unsafe-eval'` to `script-src`, and allow the camera with `Permissions-Policy: camera=(self)`.

## Repository

```
web/
  src/signals.ts     pure logic: calibration, look-aways, no face, second face, phone (unit-tested)
  src/proctor.ts     CameraProctor: opens the camera, runs MediaPipe, reports events
  src/risk.ts        risk score from src/trees.json (hand-written trees, explainable)
  src/demo/          the detection screen
  scripts/fetch-models.mjs
  test/              vitest
```

```bash
cd web && pnpm typecheck && pnpm test && pnpm build
```

## Models

- [Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker): 478 face points, head pose matrix and 52 blendshapes (eye direction). Apache 2.0.
- [EfficientDet-Lite0](https://ai.google.dev/edge/mediapipe/solutions/vision/object_detector) object detector, COCO classes ("cell phone"). Apache 2.0.

## License

MIT, see [LICENSE](LICENSE).
