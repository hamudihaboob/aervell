import { expect, it, vi } from "vitest";
import { followSettings, applyDesign } from "./design";
import { designTokens, insetCorner } from "./design-tokens";
import { glassParams } from "./settings-bar";

it("resolves legacy flat settings without changing saved values", () => {
  const saved = Object.freeze({ "general.roundness": 9, "general.animSpeed": 200, "general.solidOpacity": 0 });
  const d = designTokens(saved);
  expect(d.version).toBe(1);
  expect(d.surface).toMatchObject({ solid: 0, glass: 1, percent: 35, radius: 12.46 });
  // The Dock's corner (26.4 px at 56 px tiles) scales with the same percent.
  expect(glassParams(saved).radius).toBe(Math.round(26.4 * d.surface.percent) / 100);
  expect(d.durationScale).toBe(.5);
  expect(d.pop).toBe("Balanced");
  expect(d.spring).toEqual({ response: .28, ratio: .85 });
  expect(designTokens({"general.popStyle":"Jelly"}).pop).toBe("Jelly");
});

it("reads the saved 0-26 px roundness as a percent of Tahoe", () => {
  const at = (v?: unknown) => designTokens(v === undefined ? {} : { "general.roundness": v }).surface;
  // Tahoe at 100 %: panel 36, 12 px inset 24, Dock 29 clamped to half the 44 px bar.
  expect(at(26)).toMatchObject({ percent: 100, radius: 36, inset: 24, dock: 22 });
  expect(at(13)).toMatchObject({ percent: 50, radius: 18, inset: 6, dock: 14.5 });
  expect(at(0)).toMatchObject({ percent: 0, radius: 0, inset: 0, dock: 0 });
  expect(at(40)).toMatchObject({ percent: 100, radius: 36 });
  expect(at()).toMatchObject({ percent: 100, radius: 36 });
});

it("clamps an inset corner to the padding and half the short side", () => {
  expect(insetCorner(36, 12, 100)).toBe(24);
  expect(insetCorner(36, 12, 30)).toBe(15);
  expect(insetCorner(10, 12, 100)).toBe(0);
});

it("validates malformed tokens before CSS or animation use", () => {
  const d = designTokens({ "general.animSpeed": NaN, "general.popStyle": "unknown", "general.popWobble": 105, "general.glassOpacity": -1 });
  expect([d.durationScale, d.pop, d.wobble, d.surface.glass]).toEqual([1, "Balanced", 1, 0]);
});

it("updates every CSS token before notifying geometry consumers and skips unchanged writes", () => {
  const values = new Map<string,string>();
  const setProperty = vi.fn((k: string, v: string) => values.set(k, v));
  const root = { style: { getPropertyValue: (k: string) => values.get(k), setProperty }, dataset: {} } as unknown as HTMLElement;
  const notify = vi.fn(() => expect(values.get("--speed")).toBe("2"));
  const cfg = { "general.animSpeed": 50, "general.popStyle": "Off" };
  applyDesign(cfg, root, notify);
  expect(root.dataset.pop).toBe("Off");
  expect(values.get("--glass-blur")).toBe("1");
  expect(values.get("--surface-corner")).toBe("36px");
  expect(values.get("--inset-corner")).toBe("24px");
  setProperty.mockClear();
  applyDesign(cfg, root, notify);
  expect(setProperty).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledTimes(1);
});

it("keeps live previews ahead of a late snapshot and detaches cleanly", async () => {
  const publish = vi.fn(), stop = vi.fn();
  let send!: (id: string, value: unknown) => void;
  const sub = followSettings(publish, async fn => { send = fn; return stop; }, async () => {
    send("general.roundness", 7);
    return { "general.roundness": 22, "other": true };
  });
  await sub.ready;
  expect(publish.mock.calls[0][0]).toEqual({ "general.roundness": 7, other: true });
  send("general.roundness", 12);
  expect(publish.mock.calls[1][0]["general.roundness"]).toBe(12);
  sub.dispose();
  send("general.roundness", 16);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledOnce();
});

it("does not deliver to a window closed during subscription", async () => {
  const stop = vi.fn(), publish = vi.fn(), read = vi.fn();
  const sub = followSettings(publish, async () => stop, read);
  sub.dispose();
  await sub.ready;
  expect(stop).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
