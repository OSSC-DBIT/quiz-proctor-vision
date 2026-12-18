/**
 * Lighting: measure it, classify it, and fix it before MediaPipe sees the frame. Pure functions on
 * RGBA pixel arrays (no canvas, no camera), so every step is unit-tested.
 *
 *   measure  face brightness against the background, and how much of the frame is blown out
 *   classify good | dark | backlit | bright
 *   enhance  gamma (dark frames), CLAHE (backlit or uneven frames), both (dark and backlit)
 *
 * Why: a camera exposes for the whole scene, so a bright window behind the student leaves the
 * face dark, and dim rooms leave everything dark. Face detectors lose faces in both cases, and
 * proctoring tools have then wrongly flagged students, more often those with darker skin.
 * Sources: RESEARCH.md, "Lighting".
 */

export type Light = 'good' | 'dark' | 'backlit' | 'bright';
export type Enhancement = 'none' | 'gamma' | 'clahe' | 'gamma+clahe';

/** Brightness is Rec. 601 luma, 0..255. */
export interface LightStats {
  /** mean luma inside the face box (or the middle of the frame when no face is known) */
  face: number;
  /** mean luma outside it */
  background: number;
  /** share of pixels at 245 or more (blown out) in the whole frame */
  clipped: number;
}

export interface LightLimits {
  /** face darker than this is too dark */
  dark: number;
  /** a background this much brighter than the face, with the face under `backlitFace`, is backlight */
  backlitGap: number;
  backlitFace: number;
  /** face brighter than this is overexposed */
  bright: number;
  /** enhancement aims the face at this brightness */
  target: number;
}

export const DEFAULT_LIGHT: LightLimits = { dark: 70, backlitGap: 45, backlitFace: 120, bright: 225, target: 125 };

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const luma = (d: ArrayLike<number>, i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** The middle of the frame, where a face usually is: used before a face is found. */
export const centreBox = (w: number, h: number): Box => ({ x0: Math.round(w * 0.3), y0: Math.round(h * 0.2), x1: Math.round(w * 0.7), y1: Math.round(h * 0.75) });

/** A face box in pixels from normalised landmarks, grown by `pad` of its size on each side. */
export function boxFromPoints(points: ReadonlyArray<{ x: number; y: number }>, w: number, h: number, pad = 0.1): Box | null {
  if (!points.length) return null;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const px = (x1 - x0) * pad,
    py = (y1 - y0) * pad;
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)));
  return { x0: clamp((x0 - px) * w, w), y0: clamp((y0 - py) * h, h), x1: clamp((x1 + px) * w, w), y1: clamp((y1 + py) * h, h) };
}

/** Face and background brightness. Samples every `step`-th pixel in each direction. */
export function measure(data: ArrayLike<number>, w: number, h: number, box: Box = centreBox(w, h), step = 2): LightStats {
  let fSum = 0,
    fN = 0,
    bSum = 0,
    bN = 0,
    clip = 0;
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const v = luma(data, (y * w + x) * 4);
      if (v >= 245) clip++;
      if (x >= box.x0 && x < box.x1 && y >= box.y0 && y < box.y1) {
        fSum += v;
        fN++;
      } else {
        bSum += v;
        bN++;
      }
    }
  }
  const face = fN ? fSum / fN : 0;
  return { face, background: bN ? bSum / bN : face, clipped: clip / Math.max(1, fN + bN) };
}

export function classify(s: LightStats, L: LightLimits = DEFAULT_LIGHT): Light {
  if (s.background - s.face >= L.backlitGap && s.face < L.backlitFace) return 'backlit';
  if (s.face < L.dark) return 'dark';
  if (s.face > L.bright) return 'bright';
  return 'good';
}

/** The gamma that moves `mean` to `target` (below 1 brightens), kept between 0.35 and 1.6. */
export function gammaFor(mean: number, target = DEFAULT_LIGHT.target): number {
  const m = Math.min(250, Math.max(5, mean)) / 255;
  const g = Math.log(target / 255) / Math.log(m);
  return Math.min(1.6, Math.max(0.35, g));
}

export function gammaLut(gamma: number): Uint8Array {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.round(255 * (i / 255) ** gamma);
  return lut;
}

/** Applies a lookup table to R, G and B in place. */
export function applyLut(data: Uint8ClampedArray | Uint8Array, lut: Uint8Array): void {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }
}

/**
 * Contrast-limited adaptive histogram equalisation on brightness, in place. Each tile gets its own
 * curve (so a dark face next to a bright window is lifted without blowing out the window), the
 * clip limit stops noise being amplified, and curves are blended between tiles. Colour is kept by
 * scaling R, G and B by the change in brightness.
 */
export function clahe(data: Uint8ClampedArray | Uint8Array, w: number, h: number, tiles = 8, clipLimit = 2.5): void {
  const tx = Math.max(1, Math.min(tiles, w)),
    ty = Math.max(1, Math.min(tiles, h));
  const tw = w / tx,
    th = h / ty;
  const Y = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) Y[p] = Math.min(255, Math.round(luma(data, p * 4)));

  // one equalisation curve per tile
  const maps: Uint8Array[] = [];
  for (let j = 0; j < ty; j++) {
    for (let i = 0; i < tx; i++) {
      const hist = new Float64Array(256);
      const xa = Math.floor(i * tw),
        xb = Math.floor((i + 1) * tw),
        ya = Math.floor(j * th),
        yb = Math.floor((j + 1) * th);
      for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) hist[Y[y * w + x]]++;
      const n = Math.max(1, (xb - xa) * (yb - ya));
      // clip each bin and share what was cut evenly, so no brightness is lost
      const limit = (clipLimit * n) / 256;
      let excess = 0;
      for (let k = 0; k < 256; k++) {
        if (hist[k] > limit) {
          excess += hist[k] - limit;
          hist[k] = limit;
        }
      }
      const add = excess / 256;
      let cdf = 0;
      const map = new Uint8Array(256);
      for (let k = 0; k < 256; k++) {
        cdf += hist[k] + add;
        map[k] = Math.min(255, Math.round((cdf * 255) / n));
      }
      maps.push(map);
    }
  }

  // blend the four nearest tile curves for every pixel
  for (let y = 0; y < h; y++) {
    const gy = Math.min(ty - 1, Math.max(0, (y - th / 2) / th));
    const j0 = Math.floor(gy),
      j1 = Math.min(ty - 1, j0 + 1),
      fy = gy - j0;
    for (let x = 0; x < w; x++) {
      const gx = Math.min(tx - 1, Math.max(0, (x - tw / 2) / tw));
      const i0 = Math.floor(gx),
        i1 = Math.min(tx - 1, i0 + 1),
        fx = gx - i0;
      const p = y * w + x;
      const v = Y[p];
      const top = maps[j0 * tx + i0][v] * (1 - fx) + maps[j0 * tx + i1][v] * fx;
      const bottom = maps[j1 * tx + i0][v] * (1 - fx) + maps[j1 * tx + i1][v] * fx;
      const nv = top * (1 - fy) + bottom * fy;
      const k = nv / Math.max(1, v);
      const q = p * 4;
      data[q] = Math.min(255, data[q] * k);
      data[q + 1] = Math.min(255, data[q + 1] * k);
      data[q + 2] = Math.min(255, data[q + 2] * k);
    }
  }
}

/** The enhancement for this light: none when good, gamma when dark, CLAHE when backlit. */
export function enhancementFor(light: Light, stats: LightStats, L: LightLimits = DEFAULT_LIGHT): Enhancement {
  if (light === 'backlit') return stats.face < L.dark ? 'gamma+clahe' : 'clahe';
  if (light === 'dark') return 'gamma';
  return 'none';
}

/** Applies `kind` in place. Returns the gamma used (1 when none). */
export function enhance(data: Uint8ClampedArray | Uint8Array, w: number, h: number, kind: Enhancement, stats: LightStats, L: LightLimits = DEFAULT_LIGHT): number {
  let gamma = 1;
  if (kind === 'gamma' || kind === 'gamma+clahe') {
    gamma = gammaFor(stats.face, L.target);
    applyLut(data, gammaLut(gamma));
  }
  if (kind === 'clahe' || kind === 'gamma+clahe') clahe(data, w, h);
  return gamma;
}
