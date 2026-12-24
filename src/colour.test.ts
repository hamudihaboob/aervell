import { describe, expect, it } from "vitest";
import { darkInk, GLASS_LIFT, glassLuma } from "./colour";

describe("dock ink", () => {
  it("frost_white_over_dark_backdrop_keeps_light_text", () => {
    const l = glassLuma(0.1, 0.18, [240, 243, 247]);
    expect(l).toBeLessThan(0.4);
    expect(darkInk(l, true)).toBe(false);
  });
  it("uses the same lift, blur and clarity across glass surfaces", async () => {
    const { cornerProfile, fragmentShader } = await import("./glass");
    for (const surface of ["dock", "popup"] as const) {
      const shader = fragmentShader(cornerProfile(surface));
      expect(shader).toContain(`col = mix(col, vec3(1.), ${GLASS_LIFT} + .2 * TINT);`);
      // MacShell optics (2026-12-16): Gaussian spiral blur and the adaptive tint, no dark outline.
      expect(shader).toContain("vec3 glassBlur(");
      expect(shader).toContain("float veil = clamp(.231 * mix(.78, 1.28, smoothstep(.3, .8, luma))");
      expect(shader).not.toContain("float hairline");
    }
  });
  it("bright_backdrop_takes_dark_text", () => {
    expect(darkInk(glassLuma(0.85, 0.18, [240, 243, 247]), false)).toBe(true);
    expect(darkInk(glassLuma(0.9, 0, [16, 18, 24]), false)).toBe(true);
  });
  it("ink_holds_between_thresholds", () => {
    expect(darkInk(0.55, true)).toBe(true);
    expect(darkInk(0.55, false)).toBe(false);
  });
});
