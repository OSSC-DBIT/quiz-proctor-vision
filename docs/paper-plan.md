# Research paper plan

Working title: **On-device, lighting-aware and explainable camera proctoring for online quizzes: fewer false flags without sending video anywhere**

Status: plan. Nothing below has been measured yet; the numbers in "Hypotheses" are what we expect to test, not results.

## 1. Problem

- Cheating in online exams is common: a review of 19 studies (4,672 students) found 44.7% admitted it, likely under-reported (Newton and Essex 2023).
- Automated proctoring answers with cameras, but it is known to flag the wrong students: students with darker skin were significantly more likely to be flagged for review (Yoder-Himes et al. 2022), and faces are lost in dim or backlit rooms. Gaze rules also flag students who simply look away to think (gaze aversion lasts about 6 s on average; Servais et al. 2023).
- Most systems send video to a server (cost, privacy) and give a verdict without reasons.

Our setting: a college quiz platform (OpenQZ), students on low-cost Android phones and laptops, rooms with windows and uneven light, no budget for servers that process video.

## 2. Research questions

- **RQ1 (detection):** How well do on-device checks detect the behaviours that matter (a second phone below the desk, a helper, a phone in view, talking) on phones and laptops?
- **RQ2 (lighting and fairness):** Do frame enhancement (gamma, CLAHE), face-metered exposure and the poor-light policy reduce false flags in dark and backlit rooms, and do they narrow the gap between skin tones?
- **RQ3 (gaze rules):** Do calibrated, direction-aware rules (strict down, lenient side, ignore up; one-minute glance bursts) flag fewer honest students than fixed-angle rules, without missing cheating?
- **RQ4 (cost):** What does it cost on a low-end phone: time per check, battery and heat over a 30-minute quiz?

## 3. Contributions (what the paper claims, once measured)

1. An open-source, fully on-device pipeline (MediaPipe Face Landmarker, EfficientDet-Lite2) that sends only events, never video.
2. A lighting layer for proctoring: measure face against background, enhance before detection, meter exposure on the face, and record poor light instead of blaming the student.
3. Behaviour rules grounded in published human-factors research (gaze aversion, glance limits) with per-student calibration.
4. An explainable, monotonic risk score (hand-written trees, a reason per tree) that only orders attempts for human review.
5. A labelled dataset protocol and results across lighting, devices and skin tones (Monk scale).

## 4. Method (what the code already does)

| Part | File | Paper section |
| --- | --- | --- |
| Calibration, gaze and head rules, glance bursts, talking, phone rule, poor-light policy | `web/src/signals.ts` | Method: behaviour rules |
| Lighting measurement, gamma, CLAHE, enhancement choice | `web/src/lighting.ts` | Method: lighting |
| Camera, models, enhancement before detection, face exposure | `web/src/proctor.ts` | System |
| Features and risk trees | `web/src/risk.ts`, `web/src/trees.json` | Method: risk score |
| Example quiz, detection screen, labelled downloads | `web/src/demo/` | Data collection tool |
| Sources for every limit | `RESEARCH.md` | Related work, design rationale |

## 5. Data collection

**Participants:** at least 30 students (club members first), written consent, approval from the college's ethics or research committee before any recording. Each self-reports skin tone on the Monk Skin Tone scale (10 shades; Google and Ellis Monk) and whether they wear glasses.

**Sessions:** each participant takes the example quiz several times:

| Factor | Levels |
| --- | --- |
| Behaviour (scripted, with timestamps) | honest; second phone below the desk; phone held up; helper behind; talking to someone; leaving the tab |
| Lighting | lit from the front; dim room (no main light); window or lamp behind; light from one side |
| Device | low-end Android, mid-range Android, iPhone, laptop webcam |

Honest sessions matter most: they measure false flags.

**Ground truth:** the script's timestamps, checked against a second camera filming the participant (only for annotation, with consent, deleted after labelling). Two people label each session independently; report agreement (Cohen's kappa).

**What the tool saves:** the detection screen's download (labels, events, features, explanation) and, with "Record frames for research" ticked, every frame's signals (pose, gaze, mouth, phone score, lighting, enhancement). The frames let us replay different thresholds offline without new sessions. Testing enhancement on and off needs both versions recorded, so run those sessions twice (or record raw video with explicit consent).

## 6. Measures

- **Events (RQ1):** precision, recall and F1 per behaviour, matching an event to the script within 2 s.
- **Attempts:** ROC AUC of the risk score; share of honest attempts in "review first" (the false-flag rate, the headline number).
- **Fairness (RQ2):** false-flag rate and face-found rate per lighting condition and per Monk group (1 to 3, 4 to 6, 7 to 10); the largest gap between groups.
- **Cost (RQ4):** time per check (face, phone, enhancement), battery used and device temperature over 30 minutes.

## 7. Comparisons (ablations)

| Compare | To show |
| --- | --- |
| enhancement off / gamma / CLAHE / both | RQ2: what lighting handling buys |
| face exposure on / off (Android) | RQ2 |
| poor-light policy on / off (no face vs poor light) | RQ2: fairness of the policy itself |
| calibrated limits / fixed angles (e.g. 40 degrees) | RQ3 |
| down-strict, up-ignored / any direction | RQ3: thinking students |
| glance bursts on / off | RQ1: second phone below the desk |
| EfficientDet-Lite0 / Lite2; whole frame only / plus zoomed crops; with / without the hand cue | RQ1, RQ4: catching phones held beside the face |
| COCO detector / a detector fine-tuned on our phone frames (MediaPipe Model Maker) | RQ1: the phone class on exam-style views (backs, edges, hands) |
| hand-written trees / random forest / TabPFN v2 trained on our labels (cross-validated by participant) | whether learning beats the hand-written rules |

**Statistics:** McNemar's test for paired detection results, bootstrap 95% confidence intervals, and a mixed-effects logistic regression (participant as random effect) for lighting and skin-tone effects on false flags.

## 8. Hypotheses (to test, not results)

- H1: enhancement and the poor-light policy cut false "no face" flags in dim and backlit rooms by at least half.
- H2: the false-flag gap between Monk groups is smaller with the lighting layer than without it.
- H3: direction-aware calibrated rules flag fewer honest students than fixed 40-degree rules at similar recall for the second phone.
- H4: a check takes under 150 ms on a low-end Android phone with Lite2.

## 9. Ethics and limits

- Review, never automatic punishment; the student sees what is checked before starting; no video leaves the device.
- India's DPDP Act: consent, purpose limitation, deletion. Keep only events and labels.
- Offer an alternative (in-person) for students who decline the camera.
- Threats to validity: acted cheating is not real cheating; one campus; few devices; self-reported skin tone.

## 10. Paper outline and figures

1. Introduction (problem, RQs, contributions)
2. Related work: automated proctoring (AutoOEP, Duolingo), bias in proctoring, low-light face detection and enhancement, gaze aversion and glance research, on-device vision
3. System: architecture figure (the flow diagram), lighting layer figure (raw vs "what the model sees" in a backlit room)
4. Behaviour rules and risk score: tree figure, a table of limits with sources
5. Study design
6. Results: per-behaviour table; false flags by lighting and Monk group (bar chart); ablation table; cost table
7. Discussion, ethics, limits
8. Conclusion

## 11. Where to submit

Education-technology and learning-analytics venues fit best, for example ACM Learning at Scale, Educational Data Mining (EDM), AI in Education (AIED), IEEE TALE or IEEE EDUCON, or a student research track of an IEEE conference. Post a preprint on arXiv first. Check each venue's deadlines and page limits before writing to a format.

## 12. Next steps

1. Ethics approval and consent form.
2. Pilot with 5 club members to fix the protocol.
3. Full collection (section 5).
4. Analysis notebook that replays recorded frames through `SignalTracker` with different limits.
5. Write.
