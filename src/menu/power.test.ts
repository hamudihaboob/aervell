import { describe, expect, it } from "vitest";
import { confirmPower, CONFIRM_MS } from "./power";

describe("confirmPower", () => {
  it("power_needs_confirm", () => {
    // Lock and Sleep act at once.
    expect(confirmPower("lock", 1000, null)).toBe(true);
    expect(confirmPower("sleep", 1000, null)).toBe(true);
    // Restart and Shut down need a second click soon after the first.
    expect(confirmPower("restart", 1000, null)).toBe(false);
    expect(confirmPower("restart", 2000, 1000)).toBe(true);
    expect(confirmPower("shutdown", 1000, null)).toBe(false);
    expect(confirmPower("shutdown", 1000 + CONFIRM_MS - 1, 1000)).toBe(true);
    // Too late: the first click has lapsed.
    expect(confirmPower("shutdown", 1000 + CONFIRM_MS, 1000)).toBe(false);
  });
  it("signout_needs_confirm", () => {
    expect(confirmPower("signout", 1000, null)).toBe(false);
    expect(confirmPower("signout", 2000, 1000)).toBe(true);
  });
  it("double_click_does_not_confirm", () => {
    expect(confirmPower("restart", 1300, 1000)).toBe(false);
    expect(confirmPower("shutdown", 1499, 1000)).toBe(false);
    expect(confirmPower("shutdown", 1500, 1000)).toBe(true);
  });
});
