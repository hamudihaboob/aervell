import { describe, expect, it } from "vitest";
import { DEFAULT_WIDGETS, keepRemoved, widgetList } from "./list";

describe("widgetList", () => {
  it("widget_list_unknown_ids_dropped", () => {
    // widget.cpu was removed in the strip-down: a saved list that still holds it loses it.
    expect(widgetList(["widget.cpu", "widget.stripe", "widget.clock", 7, "widget.battery", "widget.clock"])).toEqual(["widget.clock", "widget.battery"]);
  });
  it("defaults when unset or not a list", () => {
    expect(widgetList(undefined)).toEqual(DEFAULT_WIDGETS);
    expect(widgetList("widget.clock")).toEqual(DEFAULT_WIDGETS);
    expect(DEFAULT_WIDGETS).toEqual(["widget.now-playing", "widget.network", "widget.volume", "widget.battery", "widget.clock"]);
  });
  it("keeps an empty list empty", () => {
    expect(widgetList([])).toEqual([]);
  });
});

describe("keepRemoved", () => {
  it("saving_keeps_removed_widgets_on_disk", () => {
    // The spec ignores old widgets but never wipes them: they come back when rebuilt.
    expect(keepRemoved(["widget.clock", "widget.cpu", 7], ["widget.battery", "widget.clock"])).toEqual(["widget.battery", "widget.clock", "widget.cpu"]);
    expect(keepRemoved(undefined, ["widget.clock"])).toEqual(["widget.clock"]);
  });
});

it("keeps the same cover when a media update resends its bytes", async () => {
  const { sameBytes } = await import("./NowPlaying");
  expect(sameBytes([1, 2, 3], [1, 2, 3])).toBe(true);
  expect(sameBytes([1, 2, 3], [1, 2, 4])).toBe(false);
  expect(sameBytes([1, 2], [1, 2, 3])).toBe(false);
});
