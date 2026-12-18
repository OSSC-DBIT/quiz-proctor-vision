# Why the limits and trees are set this way

Every limit in `web/src/signals.ts` (`DEFAULT_LIMITS`) and every split in `web/src/trees.json` is a starting value taken from published work, then pushed toward catching more. None of it has been measured on our own students yet: run the mock quiz in the README, label the attempts and tune from there.

## What the research says

**Looking away to think is normal, and mostly upward or sideways, with the eyes.**
In an eye-tracking study of memory retrieval (Servais et al., Acta Psychologica 2023), gaze aversion started within about a second of a question, lasted about 6 seconds on average, pointed in each person's own direction and was mostly not accompanied by head movement. Upward gaze aversion is the commonly reported form. Studies with children and adults (Doherty-Sneddon and colleagues) found that people look away more as questions get harder, and that it helps them answer.
*So:* looking up is never an event; turns to the side need 3 s; eyes-only sideways glances need a high score (0.5). A single slow, correct answer is not suspicious on its own.

**Using a phone or notes means looking down, in short repeated glances.**
Road-safety guidelines (NHTSA visual-manual distraction guidelines, 2013) set 2 seconds as the upper limit for a single glance away to a device and also cap the total time away, because device use shows up as many short glances. Commercial proctoring vendors describe flagging hand and eye movements for phones used below the desk, out of the camera's view.
*So:* looking down counts from 2 s (`lookDownMs`), and 4 glances down of 0.7 s or more within one minute (`glanceCount`, `glanceWindowMs`) is a burst (`cam_glances`), even when each glance is short.

**Head-down is told apart from head-up by geometry, not by the matrix's signs.**
The facial transformation matrix gives the size of a tilt; the nose tip's height between the eyes and the chin (in image rows) tells down from up. Down counts from 15 degrees off the calibrated pose; up only from 30.

**Looking at time windows, not single frames, cuts false alarms.**
AutoOEP (Naveen et al., 2025) compared a single-frame classifier with one that looks at a window of frames: false positives fell from 58 to 9 and recall rose from 80.5% to 98.4%. Every rule here needs an episode (seconds), a repeat (2 of 3 checks) or a window (one minute).

**Gaze alone should not decide.**
Duolingo's proctoring study warns that a gaze plot should not be used alone to decide that a test taker looked away, because people look at arbitrary spots while thinking. The score therefore only orders attempts for a person to review.

**Fixed angles from other projects are looser.**
A published MediaPipe and YOLOv8 proctoring build flags head turns beyond 40 degrees. Ours are 20 (side) and 15 (down) because they are measured from each student's own calibrated pose, not from the camera's axis.

**A stronger phone detector.**
EfficientDet-Lite2 scores 33.97% mAP on COCO against 25.69% for Lite0 (TensorFlow Lite Model Maker benchmarks), at about 71 ms per check for the int8 model against 29 ms in MediaPipe's CPU benchmark. At one check a second that is affordable, so Lite2 is the default and Lite0 the fallback. AutoOEP's fine-tuned phone class reached 84% recall, a sign that a model trained on exam footage would do better still.
*So:* the detector reports anything above 0.25; one sighting at 0.6 or more counts at once, weaker ones (0.35 or more) count in 2 of 3 checks, and the same phone can count again after 15 s.

**A phone held toward the camera is the hard case.**
A first test on a real phone showed the detector missing a phone held up beside the face: its back was toward the camera, it was cut off at the frame edge and half covered by a hand. General detectors trained on everyday photos (COCO) do worst on small, cut-off and partly hidden objects, and this is exactly how a phone is held to read from it.
*So:* the detector also runs on two crops beside the face, zoomed up to 2 times, and boxes are mapped back to the frame; thresholds are low (0.45 once, 0.25 twice in three checks); "remote", a common confusion for phones, counts at 70%; and MediaPipe's hand model adds a separate signal: a hand held up in view for 2 s is recorded, and while a hand is up a phone score of only 0.1 counts. The real fix is a detector fine-tuned on phones held toward webcams (backs, edges, hands), trained on frames from the mock quiz; AutoOEP's fine-tuned phone class reached 84% recall. That is part of the paper plan.

**The phone model must match the processor.** MediaPipe's benchmarks list no GPU figure for the int8 EfficientDet models (Lite2 int8: 70.91 ms on CPU, none on GPU; Lite2 float16: 198.77 ms CPU, 47.31 ms GPU). A second test on a real Android phone showed a phone score of exactly 0 with the phone filling the frame: the int8 model had loaded on the GPU and found nothing. The GPU now gets the float16 file and the CPU the int8 one; `?phone=cpu` forces the CPU, and `?debug` shows which detector runs.

**Talking is the mouth moving, not the mouth open.**
Speaking moves the jaw several times a second; a yawn or an open mouth does not. The jawOpen score's spread over 5 s (0.08 or more, with at least 6 samples, hence the 0.5 s check interval) marks talking from 3 s.

**How common cheating is.**
A review of 19 studies (Newton and Essex, Journal of Academic Ethics 2023, 4,672 students) found 44.7% of students admitted cheating in online exams, and that this is likely under-reported. Strict defaults are reasonable; review by a person keeps them fair.

## Lighting

**Bad lighting is the best-known way automated proctoring fails students.**
A study of about 357 students' proctoring reports found that students with darker skin tones, and Black students, were significantly more likely to be flagged for instructor review (Yoder-Himes et al., Frontiers in Education 2022). Students have reported being told their lighting was too poor to identify them even in bright rooms, and the University of Wisconsin-Madison turned off an exam-pause feature after its proctoring tool failed to register darker-skinned students' faces. A face detector that loses a face in poor light must therefore never be read as "the student left".
*So:* no face in poor light is recorded as `cam_poor_light`, never `cam_no_face`, and eye direction is ignored in poor light (head direction still counts). Poor light for over 2 minutes is worth a look (0.4), not more.

**Backlight is an exposure problem.**
A camera exposes for the whole scene, so a bright window behind the student leaves the face underexposed, and front cameras handle this worse than rear ones (Xiaomi support notes). Cameras solve it by metering exposure on the detected face (Apple's dynamic exposure metering patents; AVFoundation's face-driven auto-exposure, which Apple documents as better for darker skin tones and backlit subjects).
*So:* where the browser exposes the camera controls (the Image Capture constraints `exposureMode`, `pointsOfInterest` and `exposureCompensation`, mostly Chrome on Android), the library meters on the face box and raises exposure compensation step by step while the face is dark, and lowers it again in good light.

**Enhancing the frame before detection helps detectors a lot.**
On the DARK FACE benchmark (faces at night), enhancement before detection roughly doubled average precision: DSFD from 17.1% to 34.0% and RetinaFace from 15.3% to 26.0% with R2RNet, and similar gains with EnlightenGAN and MBLLEN. Classic, cheap methods work in the same direction: adaptive gamma correction for dark images, and CLAHE (contrast-limited adaptive histogram equalisation) for uneven light, whose clip limit stops noise being amplified (Zuiderveld 1994; used for drivers' faces under uneven sunlight).
*So:* every frame is measured (face brightness against background, in a box around the last face); a dark frame gets gamma (aimed at brightness 125), a backlit one CLAHE, a dark and backlit one both. If no face is found in a dim frame that was not enhanced, it is enhanced and checked once more. The deep models are too heavy for a phone browser at two checks a second; gamma and CLAHE take milliseconds on a 480 px frame.

**The screen can light the face.**
Phones without a front flash use the screen as one ("screen flash", Android Camera2 guidelines; Samsung's selfie flash).
*So:* the examples turn the page white after 2 s of dark or backlit frames, and back after 5 s of good light.

**Tell the student how to fix it.**
Before the quiz, the calibration screen says what is wrong ("There is bright light behind you...") while the camera runs.

## How the trees use it

| Tree | Strongest signal | Weakest counted signal |
| --- | --- | --- |
| presence | a phone seen twice (0.95) | lighting too poor for 2 minutes (0.4) |
| gaze | glance bursts in 2+ minutes with many looks down (0.9) | out of view for 20 s (0.3) |
| leaving | left 4+ times, once for 30 s (0.9) | offline 2 minutes (0.25) |
| answers | slow correct hard answers with glance bursts (0.85) | one slow correct hard answer (0.3) |

The score is 0.4 x the trees' average + 0.6 x the strongest tree, so one strong signal is enough to reach "review first" (0.5). Typical attempts and their bands are in `web/test/cases.json`.

## Sources

- Servais, Préa, Hurter, Barbeau (2023). Why and when do you look away when trying to remember? Gaze aversion as a marker of the attentional switch to the internal world. *Acta Psychologica*. https://orbi.uliege.be/handle/2268/308572
- Doherty-Sneddon, Phelps (2005). Gaze aversion: a response to cognitive or social difficulty? *Memory & Cognition*. https://pubmed.ncbi.nlm.nih.gov/16248336/
- Doherty-Sneddon, Riby, Whittle (2012). Gaze aversion as a cognitive load management strategy. https://www.ncbi.nlm.nih.gov/pmc/articles/PMC3627297/
- US DOT / NHTSA (2013). Visual-manual driver distraction guidelines. https://www.transportation.gov/briefing-room/us-dot-releases-guidelines-minimize-vehicle-distractions
- Naveen et al. (2025). AutoOEP: a multi-modal framework for online exam proctoring. https://arxiv.org/abs/2509.10887
- Duolingo (2024). AI-assisted gaze detection for proctoring online exams. https://arxiv.org/abs/2409.16923
- CloudThat. Building an intelligent proctoring system with MediaPipe and YOLOv8. https://www.cloudthat.com/resources/blog/building-an-intelligent-proctoring-system-with-mediapipe-and-yolov8
- Google. MediaPipe Object Detector (models and benchmarks). https://developers.google.com/edge/mediapipe/solutions/vision/object_detector
- TensorFlow. Object detection with TensorFlow Lite Model Maker (EfficientDet-Lite accuracy). https://ai.google.dev/edge/lite/libraries/modify/object_detection
- Newton, Essex (2023). How common is cheating in online exams and did it increase during the COVID-19 pandemic? *Journal of Academic Ethics*. https://link.springer.com/10.1007/s10805-023-09485-5
- Janison. Common ways students cheat at online assessments. https://janison.com/resources/post/6-common-ways-students-cheat-at-online-assessments
- Yoder-Himes et al. (2022). Racial, skin tone, and sex disparities in automated proctoring software. *Frontiers in Education*. https://doi.org/10.3389/feduc.2022.881449
- Inside Higher Ed (2021). UW-Madison changes use of Honorlock after complaints. https://insidehighered.com/node/22087
- Christian Science Monitor (2020). Online exams raise concerns of racial bias in facial recognition. https://www.csmonitor.com/Technology/2020/1117/Online-exams-raise-concerns-of-racial-bias-in-facial-recognition
- Xiaomi support. Why the front camera looks grey in backlit scenes. https://www.mi.com/global/support/faq/details/KA-256843
- Brunner (Apple). Dynamic exposure metering based on face detection. US patent 8,494,357. https://patents.google.com/patent/US8494357
- Apple. AVCaptureDevice isFaceDrivenAutoExposureEnabled. https://developer.apple.com/documentation/avfoundation/avcapturedevice/isfacedrivenautoexposureenabled
- W3C. MediaStream Image Capture: implementation status. https://github.com/w3c/mediacapture-image/blob/main/implementation-status.md
- Hai et al. (2021). R2RNet: low-light image enhancement via real-low to real-normal network (DARK FACE results). https://arxiv.org/abs/2106.14501
- Li et al. (2021). Low-light image and video enhancement using deep learning: a survey. https://arxiv.org/abs/2104.10729
- Zuiderveld (1994). Contrast limited adaptive histogram equalization. *Graphics Gems IV*.
- Android Developers. Screen flash implementation guidelines. https://developer.android.com/media/camera/camera2/screen-flash-implementation-guidelines
- Google. Monk Skin Tone Scale. https://skintone.google
