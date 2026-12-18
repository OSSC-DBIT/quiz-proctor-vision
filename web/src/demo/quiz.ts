/* An example quiz that uses the camera checks the way a quiz platform would: consent, camera and
   calibration before the first question, events recorded while answering, a report at the end.
   Everything stays in this page: nothing is uploaded. */
import { CameraProctor } from '../proctor';
import { explain, features, type QuizEvent } from '../risk';
import type { Status } from '../signals';
import { ScreenLight, lightTip } from './light';
import './style.css';

const QUESTIONS = [
  { q: 'Which planet is known as the Red Planet?', options: ['Venus', 'Mars', 'Jupiter', 'Mercury'], answer: 1 },
  { q: 'What is 12 x 8?', options: ['86', '96', '98', '108'], answer: 1 },
  { q: 'Which gas do plants take in for photosynthesis?', options: ['Oxygen', 'Nitrogen', 'Carbon dioxide', 'Hydrogen'], answer: 2 },
  { q: 'In computing, what does CPU stand for?', options: ['Central Processing Unit', 'Computer Personal Unit', 'Central Program Utility', 'Core Processing Unit'], answer: 0 },
  { q: 'Which data structure is first in, first out?', options: ['Stack', 'Queue', 'Tree', 'Graph'], answer: 1 },
  { q: 'What is 10 written in binary?', options: ['1010', '1100', '1001', '0110'], answer: 0 },
];

const LABEL: Record<string, string> = {
  cam_look_down: 'Looked down',
  cam_glances: 'Burst of glances down in one minute',
  cam_talking: 'Mouth moving as if talking',
  cam_poor_light: 'Lighting too poor to check',
  cam_hand: 'Hand held up in view',
  cam_look_away: 'Turned away from the screen',
  cam_no_face: 'No face in view',
  cam_faces: 'Another face in view',
  cam_phone: 'Phone in view',
  cam_off: 'Camera turned off',
  visibility_hidden: 'Left the quiz (another tab or app)',
  focus_lost: 'The quiz lost focus',
  fullscreen_exit: 'Left full screen',
};

const STATUS_TEXT: Record<Status, string> = {
  calibrating: 'Calibrating',
  ok: 'Camera on',
  looking_down: 'Looking down',
  looking_away: 'Turned away',
  no_face: 'No face in view',
  poor_light: 'Too dark to see you',
  multi_face: 'More than one face',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** quiz.html?debug shows the live phone score in the status badge */
const DEBUG = new URLSearchParams(location.search).has('debug');
const ASSETS = `${import.meta.env.BASE_URL}mediapipe`.replace(/\/{2,}/g, '/');

type Phase = 'intro' | 'calibrate' | 'quiz' | 'results';
let phase: Phase = 'intro';
const screenLight = new ScreenLight();
let proctor: CameraProctor | null = null;
let events: QuizEvent[] = [];
let startedAt = 0;
let index = 0;
let qStartedAt = 0;
let choice: number | null = null;
const answers: { question: number; choice: number; correct: boolean; seconds: number }[] = [];

function show(p: Phase) {
  phase = p;
  for (const id of ['intro', 'calibrate', 'quiz', 'results']) $(id).hidden = id !== p;
}

/* ---------------------------------------------------------------- recording */

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

function describe(e: QuizEvent): string {
  const ms = e.meta?.ms;
  const extra = ms ? ` for ${(ms / 1000).toFixed(1)} s` : e.meta?.n ? ` (${e.meta.n} faces)` : e.meta?.score ? ` (score ${e.meta.score})` : '';
  return `${LABEL[e.kind] ?? e.kind}${extra}`;
}

function record(e: QuizEvent) {
  if (phase !== 'quiz') return; // only what happens during the quiz counts
  events.push(e);
  toast(`Recorded: ${describe(e)}`);
}

/* ---------------------------------------------------------------- leaving the quiz */

let hiddenAt: number | null = null;
let blurAt: number | null = null;
let hiddenDuringBlur = false;
let leavingFullscreen = false;

function onVisibility() {
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    hiddenDuringBlur = true;
  } else if (hiddenAt !== null) {
    record({ kind: 'visibility_hidden', at: hiddenAt, meta: { ms: Date.now() - hiddenAt } });
    hiddenAt = null;
  }
}

function onBlur() {
  blurAt = Date.now();
  hiddenDuringBlur = false;
}

function onFocus() {
  // A short blur (a notification shade flick) is ignored; a hidden page is reported above.
  if (blurAt !== null && !hiddenDuringBlur && Date.now() - blurAt > 1500) {
    record({ kind: 'focus_lost', at: blurAt, meta: { ms: Date.now() - blurAt } });
  }
  blurAt = null;
}

function onFullscreen() {
  if (!document.fullscreenElement && !leavingFullscreen) record({ kind: 'fullscreen_exit', at: Date.now() });
}

function watchPage(on: boolean) {
  if (on) {
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('fullscreenchange', onFullscreen);
  } else {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('fullscreenchange', onFullscreen);
  }
}

/* ---------------------------------------------------------------- intro and calibration */

$<HTMLInputElement>('consent').addEventListener('change', (e) => {
  $<HTMLButtonElement>('begin').disabled = !(e.target as HTMLInputElement).checked;
});

$('begin').addEventListener('click', () => {
  // Full screen needs a fresh click: ask before anything else (iPhone has none: skipped).
  if (document.fullscreenEnabled) void document.documentElement.requestFullscreen().catch(() => {});
  $('intro-msg').textContent = '';
  show('calibrate');
  proctor = new CameraProctor({
    assetBase: ASSETS,
    video: $<HTMLVideoElement>('pip'),
    faceEveryMs: 250,
    phoneEveryMs: 500,
    // quiz.html?phone=cpu runs the phone detector on the CPU (int8 model), to compare with the GPU
    phoneDelegate: new URLSearchParams(location.search).get('phone') === 'cpu' ? 'CPU' : 'auto',
    onEvent: record,
    onStatus: (s, detail) => {
      if (s === 'running') $('cal-msg').textContent = 'Keep looking at the screen...';
      if (s === 'running' && DEBUG) $('cal-msg').textContent += ` (phone detector: ${proctor?.phoneDetector ?? 'not loaded'})`;
      if (s === 'denied' || s === 'unsupported' || s === 'error') {
        const why = s === 'denied' ? 'The camera was not allowed. Allow it for this site in the browser settings and try again.' : (detail ?? 'The camera could not be started.');
        if (phase === 'quiz') {
          // the camera stopped mid-quiz: `cam_off` is recorded and the quiz carries on
          $('q-status').textContent = 'Camera off';
          $('q-status').className = 'dot no_face';
        } else if (phase === 'calibrate') {
          show('intro');
          $('intro-msg').textContent = why;
          if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        }
      }
    },
    onFrame: ({ state, light, timing }) => {
      screenLight.update(light.light);
      if (phase === 'calibrate') {
        $('cal-bar').style.width = `${state.calibration * 100}%`;
        const tip = lightTip(light.light);
        $('cal-msg').textContent = tip ?? (state.status === 'calibrating' && state.calibration === 0 ? 'Looking for your face...' : 'Keep looking at the screen...');
        if (proctor?.tracker.calibrated) startQuiz();
      } else if (phase === 'quiz') {
        const dot = $('q-status');
        dot.textContent = state.phone ? 'Phone in view' : state.hand ? 'Hand in view' : STATUS_TEXT[state.status];
        if (DEBUG) dot.textContent += ` | phone ${proctor?.phoneDetector ? state.phoneScore.toFixed(2) : 'detector off'} | ${timing.perSecond.toFixed(1)}/s, phone ${Math.round(timing.phoneMs)} ms`;
        dot.className = `dot ${state.phone || state.hand ? 'phone' : state.status}`;
      }
    },
  });
  void proctor.start();
});

/* ---------------------------------------------------------------- the quiz */

function startQuiz() {
  show('quiz');
  events = [];
  startedAt = Date.now();
  watchPage(true);
  showQuestion(0);
}

function showQuestion(i: number) {
  index = i;
  choice = null;
  qStartedAt = Date.now();
  const q = QUESTIONS[i];
  $('q-num').textContent = `Question ${i + 1} of ${QUESTIONS.length}`;
  $('q-text').textContent = q.q;
  const box = $('q-options');
  box.replaceChildren(
    ...q.options.map((text, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'option';
      b.textContent = text;
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => {
        choice = k;
        box.querySelectorAll('button').forEach((x, n) => x.setAttribute('aria-pressed', String(n === k)));
        $<HTMLButtonElement>('next').disabled = false;
      });
      return b;
    }),
  );
  const next = $<HTMLButtonElement>('next');
  next.disabled = true;
  next.textContent = i === QUESTIONS.length - 1 ? 'Finish' : 'Next';
}

$('next').addEventListener('click', () => {
  if (choice === null) return;
  answers[index] = { question: index, choice, correct: choice === QUESTIONS[index].answer, seconds: Math.round((Date.now() - qStartedAt) / 100) / 10 };
  if (index + 1 < QUESTIONS.length) showQuestion(index + 1);
  else finish();
});

setInterval(() => {
  if (phase === 'quiz') {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    $('q-left').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
}, 1000);

/* ---------------------------------------------------------------- results */

function finish() {
  proctor?.stop(); // reports any look-away or missing face still open
  screenLight.off();
  watchPage(false);
  phase = 'results';
  leavingFullscreen = true;
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  show('results');

  const minutes = (Date.now() - startedAt) / 60000;
  const x = features(events, minutes);
  const e = explain(x);
  const right = answers.filter((a) => a.correct).length;
  $('marks').textContent = `${right} / ${QUESTIONS.length}`;
  const secs = Math.round(minutes * 60);
  $('time').textContent = `Time taken: ${Math.floor(secs / 60)} min ${secs % 60} s`;
  $('risk-score').textContent = e.risk.toFixed(2);
  const chip = $('risk-band');
  chip.textContent = e.band.replace(/_/g, ' ');
  chip.className = `chip ${e.band}`;
  $('reasons').replaceChildren(
    ...e.reasons.map((r) => {
      const li = document.createElement('li');
      li.textContent = `${r.area}: ${r.reason} (${r.vote.toFixed(2)})`;
      return li;
    }),
  );

  const sorted = [...events].sort((a, b) => a.at - b.at);
  $('ev-count').textContent = `(${sorted.length})`;
  const list = $('timeline');
  if (!sorted.length) {
    const li = document.createElement('li');
    li.textContent = 'Nothing unusual was recorded.';
    list.replaceChildren(li);
  } else {
    list.replaceChildren(
      ...sorted.map((ev) => {
        const li = document.createElement('li');
        li.className = ev.kind;
        const t = Math.max(0, Math.round((ev.at - startedAt) / 1000));
        const time = document.createElement('time');
        time.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
        const span = document.createElement('span');
        span.textContent = describe(ev);
        li.append(time, span);
        return li;
      }),
    );
  }

  $('download').onclick = () => {
    const attempt = {
      tool: 'quiz-proctor-vision example quiz',
      label: $<HTMLSelectElement>('label').value || null,
      started_at: new Date(startedAt).toISOString(),
      minutes: Math.round(minutes * 10) / 10,
      user_agent: navigator.userAgent,
      marks: { obtained: right, total: QUESTIONS.length },
      answers,
      limits: proctor?.tracker.limits ?? null,
      features: x,
      explanation: e,
      events: sorted.map((ev) => ({ ...ev, at: new Date(ev.at).toISOString() })),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(attempt, null, 2)], { type: 'application/json' }));
    a.download = `quiz-attempt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
}
