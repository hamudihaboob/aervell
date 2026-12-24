import { expect, it } from "vitest";
import { nearest, confine, ride, rubberBand, soft, step, stretch } from "./gel";

it("resists the pull and never passes its limit", () => {
  expect(rubberBand(0, 10)).toBe(0);
  expect(rubberBand(-40, 10)).toBe(-rubberBand(40, 10));
  expect(rubberBand(1e5, 10)).toBeLessThan(10);
  expect(rubberBand(40, 10)).toBeGreaterThan(rubberBand(20, 10));
});

it("stretches along the pull, thins across it and rests at the original shape", () => {
  const rest = { x: 0, v: 0 };
  expect(stretch(rest, rest, 66, 66)).toEqual([1, 1]);
  const [x, y] = stretch({ x: 12, v: 0 }, rest, 66, 66);
  expect(x).toBeGreaterThan(1);
  expect(y).toBeLessThan(1);
  expect(stretch({ x: 900, v: 900 }, rest, 144, 66)[0]).toBeLessThanOrEqual(1.12);
});

it("drops a dragged knob on the nearest item that can be picked", () => {
  expect(nearest([true, true, true], 1.4)).toBe(1);
  expect(nearest([true, false, true], 1.3)).toBe(2);
  expect(nearest([false, false], 1)).toBe(-1);
});

it("swings past the goal like gel, then settles exactly on it", () => {
  const s = { x: 1, v: 0 };
  let low = 0, frames = 0;
  while (step(s, 0, 1 / 60, { response: .5, ratio: .58 }) && frames++ < 300) low = Math.min(low, s.x);
  expect(low).toBeLessThan(-.05);
  expect(s).toEqual({ x: 0, v: 0 });
  expect(frames).toBeLessThan(120);
});

it("slows a pulled tile down before its neighbour and never lets it touch", () => {
  expect(soft(1, 6)).toBe(1);
  expect(soft(500, 6)).toBeLessThanOrEqual(6);
  // No jump in speed where it starts to slow.
  expect((soft(3.01, 6) - soft(3, 6)) / .01).toBeCloseTo(1, 1);
  const [travel, scale] = confine(10, 1.15, 66, 33, 6, 6);
  expect(travel + 33 * (scale - 1)).toBeLessThan(6);
  expect(scale).toBeGreaterThanOrEqual(1);
  expect(travel).toBeGreaterThan(3);
  // With free space around it, nothing changes.
  const [far, same] = confine(10, 1.15, 144, 32, Infinity, Infinity);
  expect(far).toBeCloseTo(10);
  expect(same).toBeCloseTo(1.15);
});

it("carries text along with the glass under it", () => {
  expect(ride(100, 32, 0, 1)).toBe(0);
  // At the pivot only the travel counts; further out the stretch adds to it.
  expect(ride(32, 32, 5, 1.1)).toBe(5);
  expect(ride(132, 32, 5, 1.1)).toBeCloseTo(15);
});
