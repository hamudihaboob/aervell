import { expect, it, vi } from "vitest";
import { optics, setEco, setOptics, watchOptics, Adaptation, shadeFor } from "./optics";

it("defaults to Clear and keeps independent finish values", () => {
  expect(optics({})).toEqual({ tint: .15, blur: 1, refract: 1 });
  const tinted = { "general.finish": "Tinted", "general.clearTint": 32 };
  expect(optics(tinted).tint).toBe(.65);
  expect(optics({ ...tinted, "general.tintedTint": 72 }).tint).toBe(.72);
  expect(optics({ ...tinted, "general.finish": "Clear" }).tint).toBe(.32);
  expect(optics({ "general.finish": "bad", "general.clearTint": -1, "general.blur": 300, "general.refraction": NaN }))
    .toEqual({ tint: 0, blur: 2, refract: 1 });
});

it("updates open surfaces and late subscribers without duplicate or stale draws", () => {
  const a = vi.fn(), b = vi.fn();
  const off = watchOptics(a);
  setOptics({ "general.blur": 55 });
  const close = watchOptics(b);
  setOptics({ "general.blur": 55 });
  expect(a).toHaveBeenCalledTimes(2);
  expect(b).toHaveBeenCalledTimes(1);
  expect(b.mock.calls[0][0].blur).toBe(.55);
  setEco(true);
  expect(b.mock.calls[1][1]).toBe(true);
  off(); close(); setEco(false); setOptics({});
  expect(a).toHaveBeenCalledTimes(3);
});

it("uses one shade curve for the dock and popups", () => {
  expect(shadeFor("popup", 1, .15)).toBeGreaterThan(.45);
  expect(shadeFor("popup", 0, .15)).toBeLessThan(.2);
  for (const l of [0, .35, 1]) expect(shadeFor("dock", l, .15)).toBe(shadeFor("popup", l, .15));
  expect(shadeFor("popup", .4, .65)).toBeGreaterThan(shadeFor("popup", .4, .15));
});

it("settles within 250 ms, accelerates large changes and skips motion when requested", () => {
  const a = new Adaptation();
  a.target(.2, 0);
  expect(a.at(0)).toBe(.2);
  a.target(.4, 10);
  expect(a.at(135)).toBeCloseTo(.3);
  a.target(.4, 140);
  expect(a.at(260)).toBe(.4);
  expect(a.active).toBe(false);
  a.target(.95, 300);
  expect(a.at(420)).toBe(.95);
  a.target(.1, 450, true);
  expect(a.at(450)).toBe(.1);
  expect(a.active).toBe(false);
});

it("reverses smoothly and ignores tiny capture noise", () => {
  const a = new Adaptation();
  a.target(.1, 0); a.target(.9, 10);
  const mid = a.at(70);
  a.target(.1, 70);
  expect(a.at(70)).toBe(mid);
  expect(a.at(400)).toBe(.1);
  a.target(.101, 401);
  expect(a.active).toBe(false);
});

it("follows a continuously brightening wallpaper instead of restarting the ease-in every frame", () => {
  const a = new Adaptation();
  for (let i = 0; i <= 60; i++) a.target(i / 60, i * 16);
  expect(a.at(960)).toBeGreaterThan(.85);
  expect(a.at(1210)).toBe(1);
});

it("shields popup text from midtones and bright skies while leaving dark scenery visible", () => {
  const clear = (lum: number) => shadeFor("popup", lum, .15);
  expect(clear(.5)).toBeGreaterThan(.36);
  expect(clear(.95)).toBeGreaterThan(.55);
  expect(clear(.05)).toBeLessThan(.2);
  expect(shadeFor("popup", 1, 1)).toBeLessThan(.94);
});

it("asks for a new drawing only for a brightness step that shows, and for the last one", () => {
  const a = new Adaptation();
  a.target(.5, 0);
  a.target(.6, 1000);
  expect(a.due(1010, .5)).toBe(false);
  expect(a.due(1125, .5)).toBe(true);
  expect(a.due(1240, .5999)).toBe(false);
  expect(a.due(1250, .5999)).toBe(true);
  expect(a.active).toBe(false);
});
