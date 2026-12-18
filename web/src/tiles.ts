/**
 * Zoomed crops for the phone detector. Small, fast detectors miss objects that are small, cut off at
 * the frame edge or half hidden by a hand, which is exactly how a phone is held beside the face. The
 * detector is run on the whole frame and on two crops beside the face (each about 1.7 times bigger
 * to the detector), and the boxes are mapped back to the frame.
 */

export interface Crop {
  /** pixels of the frame */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Left and right crops covering the face's sides, from a third of the way down to near the bottom. */
export function phoneCrops(W: number, H: number): Crop[] {
  const w = Math.round(W * 0.6),
    h = Math.round(H * 0.7),
    y = Math.round(H * 0.25);
  const hh = Math.min(h, H - y);
  return [
    { x: 0, y, w, h: hh },
    { x: W - w, y, w, h: hh },
  ];
}

export interface PlainBox {
  originX: number;
  originY: number;
  width: number;
  height: number;
}

/** A box found in a crop drawn at `scale` (crop pixels to canvas pixels), back in frame pixels. */
export function toFrame(b: PlainBox, crop: Crop, scale: number): PlainBox {
  return { originX: crop.x + b.originX / scale, originY: crop.y + b.originY / scale, width: b.width / scale, height: b.height / scale };
}

/** What counts as a phone: "cell phone" fully, "remote" (the usual confusion) at 70%. */
export const PHONE_CLASSES: Record<string, number> = { 'cell phone': 1, remote: 0.7 };

export function phoneScore(categories: ReadonlyArray<{ categoryName: string; score: number }>): number {
  return Math.max(0, ...categories.map((c) => (PHONE_CLASSES[c.categoryName] ?? 0) * c.score));
}

/** A phone found in a frame: its box in frame pixels and its phone score. */
export interface PhoneHit {
  box: PlainBox;
  score: number;
}
