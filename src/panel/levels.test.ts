import { expect, it } from "vitest";
import { hold, take } from "./levels";

const old = { volume: [40, false] as [number, boolean], brightness: 70, wifi: true };
const free = { volume: true, brightness: true };

it("follows a change made elsewhere", () => {
  expect(take(old, { volume: [42, false] }, free).volume).toEqual([42, false]);
  expect(take(old, { volume: [40, true] }, free).volume).toEqual([40, true]);
  expect(take(old, { brightness: 10 }, free).brightness).toBe(10);
});

it("keeps the slider under the pointer and still takes the rest", () => {
  const s = take(old, { volume: [10, false], brightness: 10, wifi: false }, { volume: false, brightness: true });
  expect(s).toEqual({ volume: [40, false], brightness: 10, wifi: false });
});

it("does not redraw for a reading that changes nothing", () => {
  expect(take(old, { volume: [40, false] }, free)).toBe(old);
});

it("lets go at once when the change was refused", () => {
  const h = hold(300, () => 0);
  h.touch(); h.drop();
  expect(h.free()).toBe(true);
});

it("lets go once the last touch has settled", () => {
  let t = 0;
  const h = hold(300, () => t);
  expect(h.free()).toBe(true);
  h.touch(); t = 200; h.touch(); t = 450;
  expect(h.free()).toBe(false);
  t = 500;
  expect(h.free()).toBe(true);
});
