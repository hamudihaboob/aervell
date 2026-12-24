import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { bodyBox, separatorRatio, snapArt, snapBody } from './dock-geometry';

function rect(x: number, y: number, width: number, height: number): DOMRectReadOnly {
  return {
    x,
    y,
    width,
    height,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    toJSON() {
      return { x, y, width, height };
    },
  } as DOMRectReadOnly;
}

function expectOnPhysicalGrid(value: number, dpr: number): void {
  const physical = value * dpr;
  expect(Math.abs(physical - Math.round(physical))).toBeLessThan(1e-9);
}

function expectSnapped(r: DOMRectReadOnly, dpr: number): void {
  const s = snapArt(r, dpr);
  expectOnPhysicalGrid(r.left + s.x, dpr);
  expectOnPhysicalGrid(r.top + s.y, dpr);
  expectOnPhysicalGrid(r.width + s.w, dpr);
  expectOnPhysicalGrid(r.height + s.h, dpr);
}

describe('separatorRatio', () => {
  it('is 0.45', () => {
    expect(separatorRatio).toBe(0.45);
  });
});

describe('snapArt', () => {
  it('snaps at 100% scaling', () => {
    const s = snapArt(rect(10.3, 20.6, 40, 40), 1);
    expect(s.x).toBeCloseTo(-0.3, 9);
    expect(s.y).toBeCloseTo(0.4, 9);
    expect(s.w).toBe(0);
    expect(s.h).toBe(0);
  });

  it('returns zero corrections for an already aligned box at 100%', () => {
    expect(snapArt(rect(8, 12, 48, 48), 1)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('snaps at 125% scaling', () => {
    const r = rect(10, 10, 40, 40);
    const s = snapArt(r, 1.25);
    // 10 * 1.25 = 12.5 -> 13 physical -> 10.4 CSS
    expect(s.x).toBeCloseTo(0.4, 9);
    expect(s.y).toBeCloseTo(0.4, 9);
    // 40 * 1.25 = 50 physical, already whole
    expect(s.w).toBeCloseTo(0, 9);
    expect(s.h).toBeCloseTo(0, 9);
    expectSnapped(r, 1.25);
  });

  it('snaps at 150% scaling', () => {
    const r = rect(1, 1, 33, 33);
    const s = snapArt(r, 1.5);
    // 1.5 -> 2 physical -> 1.3333 CSS
    expect(s.x).toBeCloseTo(1 / 3, 9);
    expect(s.y).toBeCloseTo(1 / 3, 9);
    // 49.5 -> 50 physical -> 33.3333 CSS
    expect(s.w).toBeCloseTo(1 / 3, 9);
    expect(s.h).toBeCloseTo(1 / 3, 9);
    expectSnapped(r, 1.5);
  });

  it('handles negative coordinates', () => {
    const r = rect(-10.3, -5.5, 24, 24);
    const s = snapArt(r, 1.5);
    // -15.45 -> -15 physical -> -10 CSS
    expect(s.x).toBeCloseTo(0.3, 9);
    // -8.25 -> -8 physical -> -5.3333 CSS
    expect(s.y).toBeCloseTo(-16 / 3 + 5.5, 9);
    expectSnapped(r, 1.5);
  });

  it('handles negative coordinates at 100% and 125%', () => {
    expectSnapped(rect(-3.7, -0.2, 32, 32), 1);
    expectSnapped(rect(-3.7, -0.2, 32, 32), 1.25);
    const s = snapArt(rect(-0.2, -0.2, 10, 10), 1);
    expect(Object.is(s.x, -0)).toBe(false);
    expect(s.x).toBeCloseTo(0.2, 9);
  });

  it('preserves equal dimensions for squares', () => {
    for (const dpr of [1, 1.25, 1.5]) {
      const r = rect(-7.13, 3.91, 40.3, 40.3);
      const s = snapArt(r, dpr);
      expect(r.width + s.w).toBe(r.height + s.h);
      expectSnapped(r, dpr);
    }
  });

  it('keeps snapped size stable regardless of position', () => {
    const a = snapArt(rect(0.1, 0, 37.7, 37.7), 1.25);
    const b = snapArt(rect(0.5, 0, 37.7, 37.7), 1.25);
    const c = snapArt(rect(-0.9, 0, 37.7, 37.7), 1.25);
    expect(a.w).toBeCloseTo(b.w, 9);
    expect(a.w).toBeCloseTo(c.w, 9);
  });

  it('snaps non-square boxes independently', () => {
    const r = rect(2.2, 3.3, 30.1, 20.7);
    expectSnapped(r, 1.25);
    expectSnapped(r, 1.5);
  });

  it('rejects invalid dpr', () => {
    expect(() => snapArt(rect(0, 0, 10, 10), 0)).toThrow(RangeError);
    expect(() => snapArt(rect(0, 0, 10, 10), -1)).toThrow(RangeError);
    expect(() => snapArt(rect(0, 0, 10, 10), Number.NaN)).toThrow(RangeError);
  });
});

describe('snapBody', () => {
  it('snaps the whole body, and the artwork relative to it, so both stay on the grid', () => {
    for (const dpr of [1, 1.25, 1.5]) {
      const body = rect(786.7, 70.3, 37, 37), art = rect(790.03, 73.8, 30.6, 29.9);
      const s = snapBody(body, art, dpr);
      expect(s.body.w).toBe(0);
      expect(s.body.h).toBe(0);
      expectOnPhysicalGrid(body.left + s.body.x, dpr);
      expectOnPhysicalGrid(body.top + s.body.y, dpr);
      // The artwork is translated together with the body, so its own correction is measured from the body.
      expectOnPhysicalGrid(art.left - body.left + s.art.x, dpr);
      expectOnPhysicalGrid(art.top - body.top + s.art.y, dpr);
      expectOnPhysicalGrid(art.width + s.art.w, dpr);
    }
  });

  it('locks the artwork to its plate wherever the tile sits', () => {
    const at = (x: number) => snapBody(rect(x, 70, 37, 37), rect(x + 3.23, 73.2, 30.5, 30.5), 1.25).art;
    for (const x of [780.6, 0.37]) for (const k of ['x', 'y', 'w', 'h'] as const) expect(at(x)[k]).toBeCloseTo(at(786.7)[k], 9);
  });
});

describe('magnified body', () => {
  it('uses the same artwork transform before, during and after hover', () => {
    const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
    expect(css).toContain('translateX(var(--shift)) scale(var(--magnification))');
    expect(css).toContain('translateY(var(--shift)) scale(var(--magnification))');
    expect(css).not.toMatch(/art-snap|--art-[xywh]/);
  });

  it('keeps the center fixed relative to each tile across fractional scale changes', () => {
    for(const dpr of [1,1.25,1.5,2]) {
      const rest=bodyBox(48,37,1,dpr);
      expectOnPhysicalGrid(rest.size,dpr);
      for(let s=1;s<=1.65;s+=.0137) {
        const b=bodyBox(48,37,s,dpr);
        expect(b.size).toBeCloseTo(rest.size*s,9);
        expect(b.x+b.size/2).toBeCloseTo(24*s,9);
        expect(b.x).toBeCloseTo(rest.x*s,9);
      }
    }
  });

  it('keeps the gap to the screen edge fixed, so icons grow away from their baseline', () => {
    for (const dpr of [1, 1.25, 1.5]) {
      const rest = bodyBox(48, 37, 1, dpr).y;
      expect(Math.abs(rest - 5.5)).toBeLessThanOrEqual(0.5 / dpr + 1e-9);
      for (let s = 1; s <= 1.7; s += 0.01) expect(bodyBox(48, 37, s, dpr).y).toBe(rest);
    }
  });

  it('never shrinks while the tile grows', () => {
    let last = 0;
    for (let s = 1; s <= 1.7; s += 0.001) { const b = bodyBox(56, 43, s, 1.25); expect(b.size).toBeGreaterThanOrEqual(last); last = b.size; }
  });

  it('keeps the resting size', () => expect(bodyBox(56, 43, 1, 1).size).toBe(43));
});
