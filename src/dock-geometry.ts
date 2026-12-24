export const separatorRatio = 0.45;

export interface ArtSnap {
  /** Correction to add to the rect's left edge, in CSS pixels. */
  x: number;
  /** Correction to add to the rect's top edge, in CSS pixels. */
  y: number;
  /** Correction to add to the rect's width, in CSS pixels. */
  w: number;
  /** Correction to add to the rect's height, in CSS pixels. */
  h: number;
}

const SQUARE_EPSILON = 1e-6;

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function snapSize(cssSize: number, dpr: number): number {
  if (!(cssSize > 0)) return 0;
  return Math.max(1, Math.round(cssSize * dpr));
}

/**
 * Computes CSS-pixel corrections that move a resting image box onto the
 * physical pixel grid. The origin and size are snapped separately, so the
 * snapped size does not change as the box moves. Square boxes keep equal
 * width and height.
 */
export function snapArt(rect: DOMRectReadOnly, dpr: number): ArtSnap {
  if (!Number.isFinite(dpr) || dpr <= 0) {
    throw new RangeError(`snapArt: dpr must be a positive finite number, got ${dpr}`);
  }

  const left = rect.left;
  const top = rect.top;
  const width = Math.max(0, rect.width);
  const height = Math.max(0, rect.height);

  const physicalLeft = Math.round(left * dpr);
  const physicalTop = Math.round(top * dpr);

  const isSquare = Math.abs(width - height) < SQUARE_EPSILON;
  const physicalWidth = snapSize(width, dpr);
  const physicalHeight = isSquare ? physicalWidth : snapSize(height, dpr);

  return {
    x: normalizeZero(physicalLeft / dpr - left),
    y: normalizeZero(physicalTop / dpr - top),
    w: normalizeZero(physicalWidth / dpr - width),
    h: normalizeZero(physicalHeight / dpr - height),
  };
}

/**
 * Snaps a resting icon body (plate and artwork) as one piece: the body moves onto the physical grid, and the
 * artwork's correction is measured from the body, so it does not depend on where the tile sits. Magnification
 * scales the body, so the artwork keeps the same place on its plate at every size.
 */
export function snapBody(body: DOMRectReadOnly, art: DOMRectReadOnly, dpr: number): { body: ArtSnap; art: ArtSnap } {
  const b = snapArt(body, dpr);
  const rel = { left: art.left - body.left, top: art.top - body.top, width: art.width, height: art.height } as DOMRectReadOnly;
  return { body: { x: b.x, y: b.y, w: 0, h: 0 }, art: snapArt(rel, dpr) };
}

/** Snap the resting size and fixed baseline once. The magnified body and its
 * centering offset stay continuous, even at fractional display scales. */
export function bodyBox(tile:number, body:number, scale:number, dpr:number) {
  const size = Math.round(body*dpr)/dpr*scale;
  return {size, x:(tile*scale-size)/2, y:Math.round((tile-body)*dpr/2)/dpr};
}
