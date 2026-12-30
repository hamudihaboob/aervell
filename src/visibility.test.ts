import { describe, expect, it } from "vitest";
import { shown } from "./visibility";

describe("dock visibility", () => {
  it("always_shown", () => {
    expect(shown("Always", { reveal: false, desktop: false })).toBe(true);
  });
  it("peek_hidden_until_edge", () => {
    expect(shown("Peek", { reveal: false, desktop: true })).toBe(false);
    expect(shown("Peek", { reveal: true, desktop: false })).toBe(true);
  });
  it("desktop_only_hides_over_windows", () => {
    expect(shown("Only on desktop", { reveal: false, desktop: false })).toBe(false);
    expect(shown("Only on desktop", { reveal: false, desktop: true })).toBe(true);
  });
  it("desktop_only_still_peeks_at_the_edge", () => {
    expect(shown("Only on desktop", { reveal: true, desktop: false })).toBe(true);
  });
  it("hides only on overlap and allows edge reveal", () => {
    const state = { reveal: false, desktop: false, overlap: true };
    expect(shown("Smart hide", state)).toBe(false);
    expect(shown("Smart hide", { ...state, reveal: true })).toBe(true);
    expect(shown("Smart hide", { ...state, overlap: false })).toBe(true);
  });
  it("unknown_mode_is_always", () => {
    expect(shown("Sometimes", { reveal: false, desktop: false })).toBe(true);
  });
});
