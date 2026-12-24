import { iconPixels } from "./icon";
import { describe, expect, test } from "vitest";
import { surfaceStyle, DEFAULTS, mergeProgress, wobble, barStyle, glassParams, hitRect, hoverPoint, hoverStrength } from "./settings-bar";

test("hover sliders: 0 off, 50 % today's strength (the default), 100 % the original", () => {
  expect(hoverStrength({})).toEqual({ zoom: 0.3, deform: 0.5 });
  expect(hoverStrength({ "dock.zoom": 0, "dock.bulge": 0 })).toEqual({ zoom: 0, deform: 0 });
  expect(hoverStrength({ "dock.zoom": 100, "dock.bulge": 100 })).toEqual({ zoom: 0.6, deform: 1 });
  expect(hoverStrength({ "dock.zoom": 250, "dock.bulge": "x" })).toEqual({ zoom: 0.6, deform: 0.5 });
});

describe("glassParams", () => {
  test("calibrated defaults match the old shader constants", () => {
    expect(glassParams({})).toEqual({
      refract: 36.4, clarity: 0.644, frost: 0.2, rim: 1.05, vibrancy: 1.38, tint: 0.0236,
      tintRgb: [16, 18, 24], radius: 26.4, outline: true, clear: false, backdrop: true,
    });
    // The corner follows the 66 px Dock (dock.test.ts); everything else is the calibrated preset.
    expect(glassParams({})).toEqual({ ...DEFAULTS, radius: 26.4 });
  });

  test("saved appearance values are ignored since the strip-down", () => {
    const old = { "appearance.clearMode": true, "appearance.glassStyle": "Smoked", "appearance.surface": "Frost White",
      "appearance.radius": 8, "appearance.refraction": 120, "advanced.backdrop": false, "appearance.height": 60, "appearance.accent": "Rose" };
    expect(glassParams(old)).toEqual(glassParams({}));
    const b = barStyle(old);
    expect([b.height, b.radius, b.accent]).toEqual([66, 26.4, barStyle({}).accent]);
  });
});

describe("barStyle", () => {
  test("defaults: the 66 px Dock of 56 px tiles, 4 px from the edge", () => {
    const b = barStyle({});
    expect(b.height).toBe(66);
    expect(b.edge).toBe(4);
    expect(b.radius).toBe(26.4);
    expect(b.full).toBe(false);
  });
});

describe("dock position", () => {
  const rect = { left: 100, top: 10, width: 44, height: 200, right: 144, bottom: 210 };
  test("barStyle reads the position, unknown is Bottom", () => {
    expect(barStyle({ "general.position": "Left" }).pos).toBe("Left");
    expect(barStyle({ "general.position": "Up" }).pos).toBe("Bottom");
  });
  test("hoverPoint: bottom uses x along and y across, +1 at the inner (top) rim", () => {
    const r = { left: 0, top: 50, width: 300, height: 44, right: 300, bottom: 94 };
    expect(hoverPoint("Bottom", 120, 50, r, 110)).toEqual({ along: 120, across: 1 });
    expect(hoverPoint("Top", 120, 50, r, 110)).toEqual({ along: 120, across: -1 });
  });
  test("hoverPoint: vertical docks use y (canvas up) along and x across", () => {
    // Left dock: the inner rim is the right one.
    expect(hoverPoint("Left", 144, 60, rect, 400)).toEqual({ along: 340, across: 1 });
    expect(hoverPoint("Right", 144, 60, rect, 400)).toEqual({ along: 340, across: -1 });
  });
  test("hitRect grows the dock toward the screen interior", () => {
    expect(hitRect("Bottom", rect, 30)).toEqual([100, -20, 44, 230]);
    expect(hitRect("Top", rect, 30)).toEqual([100, 10, 44, 230]);
    expect(hitRect("Left", rect, 30)).toEqual([100, 10, 74, 200]);
    expect(hitRect("Right", rect, 30)).toEqual([70, 10, 74, 200]);
  });
});

test("connected glass touches the edge even with a saved floating offset", () => {
  expect(barStyle({"general.edge": 16}, true)).toMatchObject({edge: 0, radius: 0, full: true});
  expect(barStyle({"general.edge": 16}, false).edge).toBe(16);
});
test("hover raster retains oversampling after a DPI change", () => {
  expect(iconPixels(24, .3, 1)).toBe(63);
  expect(iconPixels(24, .3, 2)).toBe(125);
});

test("merge eases in and out over 220 ms with a gentle middle and respects reduced motion", () => {
  expect(mergeProgress(0, 100, false)).toBe(0);
  expect(mergeProgress(55, 100, false)).toBeCloseTo(.1464, 3);
  expect(mergeProgress(110, 100, false)).toBeCloseTo(.5);
  expect(mergeProgress(165, 100, false)).toBeCloseTo(.8536, 3);
  expect(mergeProgress(220, 100, false)).toBe(1);
  // Peak speed about 1.57x linear: a calm sweep, not a snap.
  expect(mergeProgress(115, 100, false) - mergeProgress(105, 100, false)).toBeLessThan(.0715);
  expect(mergeProgress(110, 200, false)).toBe(1);
  expect(mergeProgress(0, 100, true)).toBe(1);
});

test("wobble sways about 2.5 px, swings back smaller and settles within 450 ms", () => {
  expect(wobble(0, 100, false)).toBe(0);
  expect(wobble(45, 100, false)).toBeGreaterThan(2.3);
  expect(wobble(45, 100, false)).toBeLessThan(2.7);
  expect(wobble(146, 100, false)).toBeLessThan(-0.7);
  expect(wobble(146, 100, false)).toBeGreaterThan(-1.2);
  expect(wobble(450, 100, false)).toBe(0);
  expect(wobble(900, 100, false)).toBe(0);
  expect(wobble(225, 200, false)).toBe(0);
  expect(wobble(45, 100, true)).toBe(0);
});

test("keeps independent opacity and shares corner sizes with square connected bars", () => {
  expect(surfaceStyle({})).toEqual({glass:1,solid:.84,percent:100,radius:36,inset:24,dock:22});
  const s = {"general.glassOpacity":65,"general.solidOpacity":40,"general.roundness":9};
  expect(surfaceStyle(s)).toMatchObject({glass:.65,solid:.4,dock:10.04});
  // The Dock's own corner (26.4 px) at the displayed 35 %.
  expect(glassParams(s).radius).toBe(9.24);
  expect(barStyle(s).radius).toBe(9.24);
  expect(barStyle(s,true).radius).toBe(0);
  expect(surfaceStyle({"general.roundness":-1,"general.solidOpacity":120,"general.glassOpacity":0})).toEqual({glass:0,solid:1,percent:0,radius:0,inset:0,dock:0});
});
