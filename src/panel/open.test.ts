import { describe, expect, it, vi } from "vitest";

const calls: unknown[][] = [];
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => calls.push(a) }));
const { openFromKey } = await import("./open");

/** A stand-in element: its rect, and a dock (data-pos) with one pill around it. */
const el = (left: number, width: number) => {
  const rect = { left, top: 100, width, height: 40, right: left + width, bottom: 140 };
  const pill = { getBoundingClientRect: () => rect };
  const dock = { dataset: { pos: "Bottom" }, querySelectorAll: () => [pill] };
  return { getBoundingClientRect: () => rect, closest: (s: string) => (s === "[data-pos]" ? dock : pill) };
};

describe("openFromKey", () => {
  it("open_from_key_falls_back_to_the_dock", () => {
    calls.length = 0;
    const dock = el(500, 300);
    const root = { querySelector: (s: string) => (s === ".dock" ? dock : null) };
    openFromKey("quick", root as unknown as ParentNode);
    expect(calls).toEqual([["panel", { kind: "quick", rect: [500, 100, 300, 40], pills: [500, 300] }]]);
  });

  it("open_from_key_uses_the_matching_part", () => {
    calls.length = 0;
    const clock = el(900, 80);
    const root = { querySelector: (s: string) => (s === '[data-panel="calendar"]' ? clock : el(500, 300)) };
    openFromKey("calendar", root as unknown as ParentNode);
    expect(calls[0]).toEqual(["panel", { kind: "calendar", rect: [900, 100, 80, 40], pills: [900, 80] }]);
  });
});
