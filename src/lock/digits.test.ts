import { expect, it } from "vitest";
import { drawable, layout, lineWidth, MIDDLE, PIECE, pieces, SMALL, strokes, TALL } from "./digits";
import { placeFor } from "./TallTime";

it("draws each digit with the same points at every height, so it stretches without a jump", () => {
  for (const n of "0123456789") {
    const count = (h: number) => strokes(n, h).map(s => s.points.length).join();
    for (const h of [SMALL, MIDDLE, 300, TALL]) {
      expect(count(h)).toBe(count(TALL));
      const half = lineWidth(h) / 2;
      for (const [x, y] of strokes(n, h).flatMap(s => s.points)) {
        expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(108 + half);
        expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(h);
      }
      // The shader has room for 128 pieces a digit.
      expect(pieces(n, h).length / PIECE).toBeLessThanOrEqual(128);
      expect(pieces(n, h).every(Number.isFinite)).toBe(true);
    }
  }
});

it("puts the small time and the date side by side in the middle", () => {
  const p = placeFor("line", "02:25", 1000, 150), wide = layout("02:25", SMALL).width * p.scale;
  const dateLeft = 500 + p.date - 75, dateRight = dateLeft + 150;
  expect(dateLeft).toBeGreaterThan(p.x + wide);
  expect(p.x).toBeCloseTo(1000 - dateRight);
});

it("leaves other scripts and separators as text", () => {
  expect(["9:05", "23:59", "9.05", "٩:٠٥"].map(drawable)).toEqual([true, true, false, false]);
});
