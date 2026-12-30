import { expect, it } from "vitest";
import { makePreset, parsePreset, changes, type Screen } from "./presets";

const screens: Screen[] = [["private-display", 1920, 1080]];
const key = "desk.widgets.private-display";
const settings = { "dock.size": 70, "island.calendar": "private-url", "dock.folders": ["private-path"],
  [key]: [{ id: "private-id", src: "private-photo", kind: "image", size: "small", style: "glass", row: 0, col: 1 }] };

it("shares only layout and appearance and preserves the receiving PC's picture", () => {
  const file = JSON.stringify(makePreset(settings, screens));
  expect(file).not.toContain("private");
  const preset = parsePreset(file);
  expect(changes(preset, settings, screens)[key]).toEqual(settings[key]);
  expect(changes(preset, {}, [["other", 800, 600]])["desk.widgets.other"]).toMatchObject([{ kind: "image", col: 1 }]);
  expect(changes(preset, {}, screens)).not.toHaveProperty("island.calendar");
});
it("rejects malformed, oversized and unsupported presets and ignores injected keys", () => {
  const preset = makePreset(settings, screens);
  for (const bad of [null, {}, { ...preset, version: 4 }, { ...preset, screens: [[null]] },
    { ...preset, screens: Array(50).fill([]) }, { ...preset, options: { ...preset.options, "dock.size": 999 } }])
    expect(() => parsePreset(JSON.stringify(bad))).toThrow();
  const raw = JSON.stringify({ ...preset, options: { ...preset.options, "dock.pins": "untrusted" } });
  expect(JSON.stringify(parsePreset(raw))).not.toContain("untrusted");
});
it("preserves empty desktops and leaves extra monitors alone", () => {
  const preset = makePreset({ [key]: [] }, screens);
  expect(changes(preset, {}, [...screens, ["extra", 800, 600]])[key]).toEqual([]);
  expect(changes(preset, {}, [...screens, ["extra", 800, 600]])).not.toHaveProperty("desk.widgets.extra");
});
