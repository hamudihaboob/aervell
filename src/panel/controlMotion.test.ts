import { readFileSync } from "node:fs";
import { tileOffset } from "./controlMotion";
import { describe, expect, it } from "vitest";
import { morphTime, mixBounds, popupScale, handoff, controlPose, tilePose, tileDelay } from "./controlMotion";

describe("Control Center motion", () => {
  it("keeps the same right-anchored width when leaving the tile grid", () => {
    const css = readFileSync(new URL("./panel.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.panel\.quick\s*\{\s*width:\s*300px/);
    expect(css.match(/\.quick:has\(\.qs-top\)\s*\{([^}]*)\}/)?.[1]).not.toMatch(/\bwidth:/);
  });
  it("keeps menu handoffs short without speeding up status popups", () => {
    expect(morphTime(true, 1)).toBe(145);
    expect(morphTime(false, 1)).toBe(235);
    expect(morphTime(true, 0)).toBe(0);
    expect(morphTime(true, .5)).toBe(72.5);
  });
  it("preserves the current glass bounds when a morph reverses", () => {
    const a = { x: 16, y: 24, width: 160, height: 110 };
    const b = { x: 200, y: 24, width: 300, height: 450 };
    const mid = mixBounds(a, b, .5);
    expect(mid).toEqual({ x: 108, y: 24, width: 230, height: 280 });
    expect(mixBounds(mid, a, 0)).toEqual(mid);
    expect(mixBounds(mid, a, 1)).toEqual(a);
  });
  it("scales reference panels for the 24 px menu bar", () => {
    const scale = popupScale(24,1920,1080);
    expect([300,320,330,310].map(w=>Math.round(w*scale))).toEqual([280,299,308,289]);
    expect(popupScale(28,1920,1080)).toBe(1);
    expect(popupScale(24,960,540)).toBeCloseTo(.7*scale);
  });
  it("switches directly between right-hand controls but leaves the left menus alone", () => {
    expect(handoff("quick", "wifi")).toBe(true);
    expect(handoff("tray", "volume")).toBe(true);
    expect(handoff("window", "quick")).toBe(false);
    expect(handoff("calendar", "system")).toBe(false);
  });
  it("stages the four columns by position and caps the slider delay", () => {
    expect([tileDelay(0,0), tileDelay(0,2), tileDelay(1,0), tileDelay(3,3), tileDelay(5,0)]).toEqual([0,36,55,219,220]);
  });
  it("rises 16 px, overshoots, then settles without lingering blur", () => {
    expect(tilePose(-1)).toEqual({ y: 16, opacity: 0 });
    expect(tilePose(270).y).toBeLessThan(0);
    expect(tilePose(460)).toEqual({ y: 0, opacity: 1 });
  });
  it("opens from its button, settles at 1 and never clips the panel", () => {
    expect(controlPose(0, true)).toEqual({ scale: .94, opacity: 0 });
    for (let i = 0; i <= 100; i++) expect(controlPose(i / 100, true).scale).toBeLessThanOrEqual(1);
    expect(controlPose(1, true)).toEqual({ scale: 1, opacity: 1 });
  });
  it("starts an interrupted fold at the current scale", () => {
    const mid = controlPose(.08, true);
    expect(controlPose(0, false, (mid.scale - .94) / .06).scale).toBeCloseTo(mid.scale);
  });
  it("folds quickly without bouncing back", () => {
    expect(controlPose(0, false).scale).toBe(1);
    expect(controlPose(.5, false).scale).toBeLessThan(.96);
    expect(controlPose(1, false).opacity).toBe(0);
  });
});

it("keeps a tile centered on the moving glass in panel-local pixels", () => {
  const tile = {x: 40, y: 30, width: 120, height: 60};
  const glass = {x: 20, y: 10, width: 240, height: 140};
  expect(tileOffset(tile, glass, .8)).toEqual([50, 25]);
  expect(tileOffset(tile, tile, 1.25)).toEqual([0, 0]);
});
