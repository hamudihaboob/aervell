import { describe, expect, it } from "vitest";
import { appsFor, kept } from "./apps";

const a = (name: string, monitor: number, running: boolean, pinned = false) => ({ name, monitor, running, pinned });

it("keeps the same list when nothing changed", () => {
  const list = [{ id: "a", count: 1 }];
  expect(kept(list, [{ id: "a", count: 1 }])).toBe(list);
  expect(kept(list, [{ id: "a", count: 2 }])[0].count).toBe(2);
});

describe("appsFor", () => {
  const list = [a("Pinned idle", 0, false, true), a("Pinned here", 1, true, true), a("Pinned there", 2, true, true), a("Here", 1, true), a("There", 2, true)];

  it("apps_on_window_screen_only", () => {
    // A running app shows on the dock of the screen its window is on; pinned apps stay on every dock.
    expect(appsFor(1, list, "Window's screen").map((x) => x.name)).toEqual(["Pinned idle", "Pinned here", "Pinned there", "Here"]);
    expect(appsFor(2, list, "Window's screen").map((x) => x.name)).toEqual(["Pinned idle", "Pinned here", "Pinned there", "There"]);
  });

  it("every_screen_keeps_all", () => {
    expect(appsFor(1, list, "Every screen")).toEqual(list);
    expect(appsFor(1, list, undefined)).toEqual(list);
  });

  it("unknown_bar_monitor_keeps_all", () => {
    // Before the bar learns its screen (0), nothing is hidden.
    expect(appsFor(0, list, "Window's screen")).toEqual(list);
  });
});
