/* The detection screen: shows what the camera checks see, live, and the events they report. */
import { CameraProctor, type FrameInfo, type ProctorStatus } from '../proctor';
import { cameraFeatures, explain } from '../risk';
import type { CamEvent, LiveState } from '../signals';
import { LIGHT_LABEL, ScreenLight, lightTip } from './light';
import './style.css';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>('video');
const canvas = $<HTMLCanvasElement>('overlay');
const ctx = canvas.getContext('2d');
const badge = $('badge');
const message = $('message');
const startBtn = $<HTMLButtonElement>('start');
const stopBtn = $<HTMLButtonElement>('stop');
const recalBtn = $<HTMLButtonElement>('recal');
const rate = $<HTMLSelectElement>('rate');
const drawBox = $<HTMLInputElement>('draw');
const enhanceBox = $<HTMLInputElement>('enhance');
const modelViewBox = $<HTMLInputElement>('modelview');
const screenLightBox = $<HTMLInputElement>('screenlight');
const screenLight = new ScreenLight();
const FIX: Record<string, string> = { none: 'Nothing needed', gamma: 'Brightened (gamma)', clahe: 'Evened out (CLAHE)', 'gamma+clahe': 'Brightened and evened out' };
const EXPOSURE: Record<string, string> = { unsupported: 'Not adjustable here', auto: 'Camera automatic', face: 'Metered on your face', raised: 'Raised for your face' };

const ASSETS = `${import.meta.env.BASE_URL}mediapipe`.replace(/\/{2,}/g, '/');
const LABEL: Record<CamEvent['kind'], string> = {
  cam_look_down: 'Looked down',
  cam_glances: 'Burst of glances down',
  cam_look_away: 'Turned away',
  cam_no_face: 'No face in view',
  cam_faces: 'Another face in view',
  cam_phone: 'Phone in view',
  cam_talking: 'Mouth moving (talking?)',
  cam_poor_light: 'Poor lighting',
  cam_hand: 'Hand held up in view',
  cam_off: 'Camera turned off',
};

let proctor: CameraProctor | null = null;
let events: CamEvent[] = [];
/** every frame's signals, when "Record frames for research" is ticked (replayable offline) */
let frames: Record<string, unknown>[] = [];
let startedAt = 0;

/* ---------------------------------------------------------------- live readings */

interface Meter {
  key: 'yaw' | 'pitch' | 'nose' | 'down' | 'side' | 'mouth' | 'phone';
  label: string;
  unit: string;
  max: number;
  limit: number;
  abs: boolean;
}

function meters(p: CameraProctor): Meter[] {
  const L = p.tracker.limits;
  return [
    { key: 'yaw', label: 'Head turned', unit: ' deg', max: 60, limit: L.yawDeg, abs: true },
    { key: 'pitch', label: 'Head tilted (down counts)', unit: ' deg', max: 50, limit: L.pitchDownDeg, abs: true },
    { key: 'nose', label: 'Head lowered', unit: '', max: 0.3, limit: 0, abs: false },
    { key: 'down', label: 'Eyes down', unit: '', max: 1, limit: L.gazeDown, abs: false },
    { key: 'side', label: 'Eyes to the side', unit: '', max: 1, limit: L.gazeSide, abs: false },
    { key: 'mouth', label: 'Mouth movement', unit: '', max: 0.3, limit: L.talkSpread, abs: false },
    { key: 'phone', label: 'Phone score', unit: '', max: 1, limit: L.phoneWeak, abs: false },
  ];
}

function buildMeters(p: CameraProctor) {
  const box = $('meters');
  box.replaceChildren();
  for (const m of meters(p)) {
    const row = document.createElement('div');
    row.className = 'meter';
    row.innerHTML = `<div class="meter-head"><span>${m.label}</span><span id="m-${m.key}-v">-</span></div>
      <div class="meter-track"><span id="m-${m.key}-bar"></span><i id="m-${m.key}-lim"></i></div>`;
    box.appendChild(row);
    $(`m-${m.key}-lim`).style.left = `${(m.limit / m.max) * 100}%`;
    $(`m-${m.key}-lim`).title = `counts above ${m.limit}${m.unit}`;
  }
}

function showMeters(p: CameraProctor, s: LiveState) {
  for (const m of meters(p)) {
    const raw = m.key === 'mouth' ? s.mouth : m.key === 'phone' ? s.phoneScore : s.offsets?.[m.key];
    const v = raw === undefined ? null : m.abs ? Math.abs(raw) : raw;
    $(`m-${m.key}-v`).textContent = v === null ? '-' : m.unit ? `${v.toFixed(0)}${m.unit}` : v.toFixed(2);
    const bar = $(`m-${m.key}-bar`);
    bar.style.width = `${v === null ? 0 : Math.max(0, Math.min(1, v / m.max)) * 100}%`;
    bar.classList.toggle('over', v !== null && v > m.limit);
  }
}

const STATUS_TEXT: Record<LiveState['status'], string> = {
  calibrating: 'Calibrating',
  ok: 'Looking at the screen',
  looking_down: 'Looking down',
  looking_away: 'Turned away',
  no_face: 'No face in view',
  poor_light: 'Too dark to see clearly',
  multi_face: 'More than one face',
};

function showState(s: LiveState, faces: number) {
  const secs = s.episodeMs ? ` ${(s.episodeMs / 1000).toFixed(1)} s` : '';
  badge.textContent = s.status === 'calibrating' ? `Calibrating ${Math.round(s.calibration * 100)}%` : `${STATUS_TEXT[s.status]}${secs}`;
  badge.className = `badge ${s.status}${s.phone ? ' phone' : ''}`;
  if (s.phone) badge.textContent += ' | phone seen';
  if (s.hand) badge.textContent += ' | hand up';
  if (s.talking) badge.textContent += ' | talking?';
  if (s.glances) badge.textContent += ` | ${s.glances} glance${s.glances === 1 ? '' : 's'} down this minute`;
  $('calib').hidden = s.status !== 'calibrating';
  $('calib-bar').style.width = `${s.calibration * 100}%`;
  $('r-faces').textContent = String(faces);
  $('r-phone').textContent = s.phone ? 'Yes' : 'No';
}

/* ---------------------------------------------------------------- drawing */

function draw(info: FrameInfo) {
  if (!ctx) return;
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.clearRect(0, 0, w, h);
  if (drawBox.checked) {
    info.faces.forEach((points, i) => {
      ctx.fillStyle = i === 0 ? 'rgba(80, 220, 160, 0.85)' : 'rgba(255, 90, 90, 0.9)';
      for (const p of points) ctx.fillRect(p.x * w - 1, p.y * h - 1, 2, 2);
    });
  }
  if (info.phones) lastPhones = info.phones;
  if (info.hands) lastHands = info.hands;
  const k = w / info.input.width; // phone boxes are in the pixels of the frame the model saw
  for (const p of lastPhones) {
    const b = p.box;
    ctx.strokeStyle = p.score >= 0.25 ? '#ffb020' : 'rgba(255, 176, 32, 0.45)';
    ctx.lineWidth = 3;
    ctx.strokeRect(b.originX * k, b.originY * k, b.width * k, b.height * k);
  }
  ctx.fillStyle = 'rgba(120, 170, 255, 0.9)';
  for (const pts of lastHands) for (const p of pts) ctx.fillRect(p.x * w - 2, p.y * h - 2, 4, 4);
}
let lastHands: NonNullable<FrameInfo['hands']> = [];
let lastPhones: NonNullable<FrameInfo['phones']> = [];

/* ---------------------------------------------------------------- events and risk */

function addEvent(e: CamEvent) {
  events = [...events, e];
  const li = document.createElement('li');
  li.className = e.kind;
  const t = new Date(e.at).toLocaleTimeString();
  const extra = e.meta?.ms ? ` for ${(e.meta.ms / 1000).toFixed(1)} s` : e.meta?.score ? ` (score ${e.meta.score})` : e.meta?.n ? ` (${e.meta.n} faces)` : '';
  li.innerHTML = `<time>${t}</time><span></span>`;
  (li.lastChild as HTMLElement).textContent = `${LABEL[e.kind]}${extra}`;
  $('events').prepend(li);
  $('count').textContent = `(${events.length})`;
  showRisk();
}

function features() {
  const minutes = startedAt ? (Date.now() - startedAt) / 60000 : 0;
  return cameraFeatures(events, minutes);
}

function showRisk() {
  const x = features();
  const e = explain(x);
  $('risk-score').textContent = e.risk.toFixed(2);
  const chip = $('risk-band');
  chip.textContent = e.band.replace(/_/g, ' ');
  chip.className = `chip ${e.band}`;
  const list = $('reasons');
  list.replaceChildren(
    ...e.reasons
      .filter((r) => r.area === 'camera' || r.vote > 0.05)
      .map((r) => {
        const li = document.createElement('li');
        li.textContent = `${r.area}: ${r.reason} (${r.vote.toFixed(2)})`;
        return li;
      }),
  );
}

/* ---------------------------------------------------------------- controls */

function setButtons(running: boolean) {
  startBtn.disabled = running;
  stopBtn.disabled = !running;
  recalBtn.disabled = !running;
  rate.disabled = running;
}

function onStatus(s: ProctorStatus, detail?: string) {
  const text: Partial<Record<ProctorStatus, string>> = {
    starting: 'Opening the camera and loading the models...',
    denied: 'Camera permission was refused. Allow the camera for this site in the browser settings and try again.',
    unsupported: 'This browser cannot open the camera here (it needs HTTPS or localhost).',
    error: detail ?? 'Something went wrong.',
  };
  message.textContent = text[s] ?? (detail && s === 'running' ? detail : '');
  if (s === 'starting') badge.textContent = 'Starting';
  if (s !== 'running' && s !== 'starting') {
    setButtons(false);
    if (s !== 'stopped') badge.textContent = 'Camera off';
  }
}

startBtn.addEventListener('click', async () => {
  setButtons(true);
  events = [];
  frames = [];
  lastPhones = [];
  lastHands = [];
  $('events').replaceChildren();
  $('count').textContent = '';
  startedAt = Date.now();
  proctor = new CameraProctor({
    assetBase: ASSETS,
    video,
    enhance: enhanceBox.checked ? 'auto' : 'off',
    phoneDelegate: new URLSearchParams(location.search).get('phone') === 'cpu' ? 'CPU' : 'auto',
    faceEveryMs: Number(rate.value),
    phoneEveryMs: 500,
    onEvent: addEvent,
    onStatus,
    onFrame: (info) => {
      if ($<HTMLInputElement>('record').checked) {
        frames.push({ ...info.frame, enhancement: info.light.enhancement, face_luma: Math.round(info.light.stats.face), bg_luma: Math.round(info.light.stats.background), exposure: info.light.exposure });
      }
      showState(info.state, info.frame.faces);
      if (proctor) showMeters(proctor, info.state);
      showLight(info);
      $('r-speed').textContent = `${info.timing.perSecond.toFixed(1)} checks/s, phone ${Math.round(info.timing.phoneMs)} ms`;
      draw(info);
    },
  });
  buildMeters(proctor);
  showRisk();
  const s = await proctor.start();
  if (s !== 'running') setButtons(false);
  else {
    $('r-model').textContent = proctor.phoneDetector?.replace('efficientdet_', 'EfficientDet-').replace('lite', 'Lite') ?? 'not loaded';
    showModelView(modelViewBox.checked);
  }
});

stopBtn.addEventListener('click', () => {
  proctor?.stop();
  screenLight.off();
  showModelView(false);
  video.srcObject = null;
  ctx?.clearRect(0, 0, canvas.width, canvas.height);
  badge.className = 'badge idle';
  badge.textContent = 'Camera off';
  setButtons(false);
});

recalBtn.addEventListener('click', () => proctor?.tracker.recalibrate());

/* ---------------------------------------------------------------- lighting */

function showLight(info: FrameInfo) {
  const l = info.light;
  $('l-state').textContent = LIGHT_LABEL[l.light];
  $('l-state').className = `small light-${l.light}`;
  $('l-levels').textContent = `${Math.round(l.stats.face)} / ${Math.round(l.stats.background)}`;
  $('l-fix').textContent = FIX[l.enhancement];
  $('l-exposure').textContent = EXPOSURE[l.exposure];
  screenLight.enabled = screenLightBox.checked;
  screenLight.update(l.light);
  const tip = lightTip(l.light);
  if (tip) message.textContent = tip;
  else if (message.textContent === shownTip) message.textContent = '';
  shownTip = tip;
}
let shownTip: string | null = null;

function showModelView(on: boolean) {
  const view = proctor?.modelView;
  const frameBox = video.parentElement;
  document.querySelector('.frame canvas.model-view')?.remove();
  if (on && view && frameBox) {
    view.classList.add('model-view');
    view.setAttribute('aria-label', 'The frame the model sees');
    frameBox.insertBefore(view, canvas);
  }
}

modelViewBox.addEventListener('change', () => showModelView(modelViewBox.checked));
enhanceBox.addEventListener('change', () => {
  message.textContent = 'Stop and start the camera to apply this change.';
});

$('download').addEventListener('click', () => {
  const x = features();
  const session = {
    tool: 'quiz-proctor-vision',
    label: $<HTMLSelectElement>('label').value || null,
    started_at: startedAt ? new Date(startedAt).toISOString() : null,
    ended_at: new Date().toISOString(),
    user_agent: navigator.userAgent,
    limits: proctor?.tracker.limits ?? null,
    features: x,
    explanation: explain(x),
    events: events.map((e) => ({ ...e, at: new Date(e.at).toISOString() })),
    enhancement: enhanceBox.checked ? 'auto' : 'off',
    frames,
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' }));
  a.download = `proctor-session-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

setInterval(() => {
  if (proctor?.currentStatus === 'running') showRisk(); // look-aways per 30 min change with time
}, 5000);
showRisk();
