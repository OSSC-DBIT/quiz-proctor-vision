# Quiz Proctor Vision

Camera checks for online quizzes that run **entirely on the student's device** with [MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/guide). No video leaves the device: the library reports small events such as "looked away for 4 s" or "phone in view", and an explainable risk score orders attempts for a teacher to review.

Built by OSSC, Don Bosco Institute of Technology, for [OpenQZ](https://github.com/OSSC-DBIT/openqz), and usable by any quiz app.

**Status:** early. The logic is unit-tested and the build passes; it has not yet been tried with real cameras across phones and laptops. Run the detection screen and the mock quiz below before using it in a real exam.

## What it detects

| Event | When |
| --- | --- |
| `cam_look_down` | eyes or head down (toward a lap or desk) for 2 s or more, measured from the student's own calibrated pose |
| `cam_glances` | 4 or more glances down within one minute, even if each is short: the pattern of reading a second screen |
| `cam_look_away` | head turned 20 degrees or eyes to one side for 3 s or more; looking up to think is never counted |
| `cam_no_face` | no face in view for 3 s or more |
| `cam_faces` | another face in view for 1 s |
| `cam_phone` | a phone seen once at 0.45 or more, or at 0.25 in 2 of the last 3 checks, or at only 0.1 while a hand is held up. Checked every 0.5 s (sooner right after something phone-like) on the whole frame and on two zoomed crops beside the face, where a phone is held (EfficientDet-Lite2; "remote", the detector's usual confusion for a phone, counts at 70%) |
| `cam_hand` | a hand held up in view for 2 s or more (MediaPipe Hand Landmarker); three times puts an attempt in "review first" |
| `cam_talking` | the mouth moving as if talking for 3 s or more |
| `cam_poor_light` | the light was too poor to check for 10 s or more (dark, or a window behind): recorded instead of "no face", so bad lighting is never blamed on the student |
| `cam_off` | the camera stopped during the quiz |

## Lighting

Every check measures the face's brightness against the background and handles bad light in four ways:

1. **Fix the frame:** a dark frame is brightened (gamma), a backlit one evened out (CLAHE), before MediaPipe sees it.
2. **Fix the camera:** where the browser allows it (mostly Chrome on Android), exposure is metered on the face and raised in poor light.
3. **Light the face:** the examples turn the screen white, like a selfie flash, after 2 s of poor light.
4. **Be fair:** a face lost in poor light is recorded as poor lighting, not as the student leaving, and eye direction is ignored until the light is good (head direction still counts). The student is told what to change ("There is bright light behind you...").

The detection screen shows the lighting, what was done to the frame and the camera exposure, and can switch the fix off or **show what the model sees**, to compare.

The first seconds are a **calibration**: the student looks at the screen and that pose becomes "normal". Every limit is in `web/src/signals.ts` (`DEFAULT_LIMITS`), can be changed per quiz, and is explained with its sources in [RESEARCH.md](RESEARCH.md): why looking down is strict and looking up is not, where the 2-second and one-minute windows come from, and why Lite2.

## Examples

**Live: https://ossc-dbit.github.io/quiz-proctor-vision/** (published by the Pages workflow on every push to `main`). Open it on a laptop or a phone; it needs HTTPS for the camera, which Pages gives.

| Example | What it shows |
| --- | --- |
| [Example quiz](web/quiz.html) (add `?debug` to see the live phone score) | The student's side: consent, camera and calibration, 6 questions with a small camera preview, then marks, the risk score with its reasons and a timeline of everything recorded (camera, leaving the tab or app, leaving full screen). |
| [Detection screen](web/detection.html) | What the checks see, live: face points and phone boxes on the camera, status ("Looking away 2.4 s"), meters for head turn, tilt and eyes against their limits, the event log and the live risk score. |

Things to try: turn your head or look at your lap for over 3 s, hold up a phone, have someone look over your shoulder, leave the camera's view, switch tabs during the quiz.

**Collect data for tuning:** run a mock quiz with club members, have some take it honestly and some act out cheating (a second phone, a helper), label each attempt on the results screen and press **Download attempt (JSON)**. Those files are what you tune the limits and trees with.

Run the examples on your machine:

```bash
cd web
pnpm install
pnpm models     # puts the MediaPipe runtime and models in public/mediapipe/
pnpm dev        # open http://localhost:5173
```

To test on a phone from your laptop, the page needs HTTPS (browsers allow the camera only there and on localhost): use the Pages link, or a tunnel such as `cloudflared tunnel --url http://localhost:5173`.

## Use it in a quiz

```ts
import { CameraProctor, explain, features } from 'quiz-proctor-vision';

const events = [];
const proctor = new CameraProctor({
  assetBase: '/mediapipe',          // where `pnpm models` put the files
  faceEveryMs: 250,                 // the default; the loop slows itself down on slow phones
  phoneEveryMs: 500,                // a phone shows up in about half a second to a second
  onEvent: (e) => {
    events.push(e);
    sendToYourServer(e);            // e.g. { kind: 'cam_look_away', at: 1734440000000, meta: { ms: 4200 } }
  },
  onStatus: (s) => console.log(s),  // 'running', 'denied', 'unsupported', 'error', ...
});
await proctor.start();              // ask for the camera on the start page, before the quiz begins
// ...
proctor.stop();

explain(features(events, minutesTaken));   // camera + page events
// { risk: 0.6, band: 'review_first', reasons: [{ area: 'camera', reason: 'looked away often', vote: 0.55 }, ...] }
```

Push your own page events into the same list (`visibility_hidden`, `focus_lost`, `fullscreen_exit`, `page_reloaded`, `offline`, with `meta.ms`); events within 10 s of each other count as one absence. `web/src/demo/quiz.ts` shows how. Answer timing (`slow_correct_hard`) is the third argument of `features`.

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

## Research

We plan to publish this as a research paper: see [docs/paper-plan.md](docs/paper-plan.md) for the research questions, the data collection protocol (lighting, devices, Monk skin tone scale), measures and comparisons. On the detection screen, tick **Record frames for research** to save every frame's signals with the download, so thresholds can be replayed offline.

## Repository

```
web/
  src/signals.ts     pure logic: calibration, looks down and away, glances, no face, second face, phone, talking, poor light (unit-tested)
  src/lighting.ts    pure lighting: face against background, gamma, CLAHE (unit-tested)
  src/proctor.ts     CameraProctor: opens the camera, runs MediaPipe, reports events
  src/risk.ts        risk score from src/trees.json (hand-written trees, explainable)
  src/demo/          the examples: quiz.ts (example quiz), detection.ts (detection screen)
  index.html, quiz.html, detection.html
  scripts/fetch-models.mjs
  test/              vitest
```

```bash
cd web && pnpm typecheck && pnpm test && pnpm build
```

## Models

- [Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker): 478 face points, head pose matrix and 52 blendshapes (eye direction). Apache 2.0.
- [Hand Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker): hands in view. Apache 2.0.
- [EfficientDet-Lite2](https://ai.google.dev/edge/mediapipe/solutions/vision/object_detector) object detector, COCO classes ("cell phone"), the default; EfficientDet-Lite0 as the fallback. Apache 2.0.

## License

MIT, see [LICENSE](LICENSE).
