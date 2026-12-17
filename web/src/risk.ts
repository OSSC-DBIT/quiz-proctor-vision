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
import type { CamEvent } from './signals';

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

/** Camera features from camera events, as `proctor_risk.features` computes them. */
export function cameraFeatures(events: readonly CamEvent[], minutes: number): Features {
  const count = (k: string) => events.filter((e) => e.kind === k).length;
  const lookAways = count('cam_look_away');
  const noFaceMs = events.filter((e) => e.kind === 'cam_no_face').reduce((s, e) => s + (e.meta?.ms ?? 0), 0);
  return {
    phone_seen: count('cam_phone'),
    multi_face_events: count('cam_faces'),
    look_away_per_30m: Math.round(((lookAways * 30) / Math.max(minutes, 1)) * 100) / 100,
    no_face_seconds: Math.round(noFaceMs / 100) / 10,
    look_aways: lookAways,
    camera_off: count('cam_off'),
    minutes: Math.round(minutes * 10) / 10,
  };
}
