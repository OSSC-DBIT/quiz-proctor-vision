/**
 * A cheating-risk score from the hand-written trees in trees.json, computed in the browser so
 * the detection screen can show it live. The camera features come from this library; a quiz
 * can add its own page events (leaving the tab, offline) and answer timing to the same object.
 *
 * Every split sends a higher value to the riskier side, so more suspicious behaviour never
 * lowers the score. A score computed on the student's device can be changed by the student:
 * use it to order attempts for a person to review, never to punish on its own.
 */
import spec from './trees.json';

type Leaf = { value: number; note: string };
type Split = { feature: string; threshold: number; yes: TreeNode; no: TreeNode };
type TreeNode = Leaf | Split;

export type Features = Record<string, number>;
export type Band = 'ok' | 'worth_a_look' | 'review_first';

export interface Explained {
  risk: number;
  band: Band;
  reasons: { area: string; vote: number; reason: string }[];
}

const TREES = spec.trees as unknown as Record<string, TreeNode>;
export const FEATURES = Object.keys(spec.features);

function walk(node: TreeNode, x: Features): Leaf {
  let n = node;
  while (!('value' in n)) n = (x[n.feature] ?? 0) >= n.threshold ? n.yes : n.no;
  return n;
}

export function risk(x: Features): number {
  const vs = Object.values(TREES).map((t) => walk(t, x).value);
  const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
  return spec.combine.mean_weight * mean + spec.combine.max_weight * Math.max(...vs);
}

export function band(r: number): Band {
  if (r >= spec.bands.review_first) return 'review_first';
  return r >= spec.bands.worth_a_look ? 'worth_a_look' : 'ok';
}

export function explain(x: Features): Explained {
  const r = risk(x);
  return {
    risk: Math.round(r * 100) / 100,
    band: band(r),
    reasons: Object.entries(TREES).map(([area, t]) => {
      const leaf = walk(t, x);
      return { area, vote: leaf.value, reason: leaf.note };
    }),
  };
}

/** Any event: camera events from this library, or the quiz's own page events. */
export interface QuizEvent {
  kind: string;
  /** ms since epoch when it started */
  at: number;
  /** `ms` (or `seconds`) for how long it lasted */
  meta?: Record<string, number>;
}

/** Page events that mean the student left the quiz. */
export const LEAVE_KINDS: ReadonlySet<string> = new Set(['visibility_hidden', 'focus_lost', 'page_reloaded', 'fullscreen_exit']);
/** Leave events this close together are one absence (a call: hidden, full-screen exit, reload). */
export const SAME_ABSENCE_MS = 10_000;

/** How long an event lasted, in ms, from `meta.ms` or `meta.seconds`. */
export function durationMs(e: QuizEvent): number {
  const ms = e.meta?.ms;
  if (typeof ms === 'number' && ms > 0) return ms;
  const s = e.meta?.seconds;
  return typeof s === 'number' && s > 0 ? s * 1000 : 0;
}

/** One entry per absence from the quiz page: its length in seconds (0 when not reported). */
export function absences(events: readonly QuizEvent[]): number[] {
  const leaves = events.filter((e) => LEAVE_KINDS.has(e.kind)).sort((a, b) => a.at - b.at);
  const out: number[] = [];
  let last: number | null = null;
  for (const e of leaves) {
    if (last === null || e.at - last > SAME_ABSENCE_MS) out.push(0);
    out[out.length - 1] = Math.max(out[out.length - 1], durationMs(e) / 1000);
    last = e.at + durationMs(e);
  }
  return out;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Camera features from camera events (other events are ignored). */
export function cameraFeatures(events: readonly QuizEvent[], minutes: number): Features {
  const count = (k: string) => events.filter((e) => e.kind === k).length;
  const seconds = (k: string) => round1(events.filter((e) => e.kind === k).reduce((s, e) => s + durationMs(e), 0) / 1000);
  const per30 = (n: number) => Math.round(((n * 30) / Math.max(minutes, 1)) * 100) / 100;
  const lookDowns = count('cam_look_down');
  const lookAways = count('cam_look_away');
  return {
    phone_seen: count('cam_phone'),
    multi_face_events: count('cam_faces'),
    talking_seconds: seconds('cam_talking'),
    hand_up_events: count('cam_hand'),
    no_face_seconds: seconds('cam_no_face'),
    poor_light_seconds: seconds('cam_poor_light'),
    look_down_per_30m: per30(lookDowns),
    glance_bursts: count('cam_glances'),
    look_away_per_30m: per30(lookAways),
    look_downs: lookDowns,
    look_aways: lookAways,
    camera_off: count('cam_off'),
    minutes: round1(minutes),
  };
}

/** Every feature the trees use, from camera and page events (answer timing is up to the quiz). */
export function features(events: readonly QuizEvent[], minutes: number, slowCorrectHard = 0): Features {
  const away = absences(events);
  const offlineMs = events.filter((e) => e.kind === 'offline').reduce((s, e) => s + durationMs(e), 0);
  return {
    ...cameraFeatures(events, minutes),
    away_count: away.length,
    away_seconds_total: round1(away.reduce((a, b) => a + b, 0)),
    longest_away_s: round1(Math.max(0, ...away)),
    offline_seconds: round1(offlineMs / 1000),
    slow_correct_hard: slowCorrectHard,
  };
}
