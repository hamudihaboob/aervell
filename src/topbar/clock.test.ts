import { describe, expect, it } from "vitest";
import { clockText, msToNextMinute } from "./clock";

describe("menu bar clock", () => {
  it("reads weekday, day, month, then the time, like macOS", () => {
    expect(clockText(new Date(2026, 11, 13, 20, 32), "en-GB")).toEqual({ date: "Sun 13 Dec", time: "20:32" });
  });
  it("drops the comma some locales put after the weekday", () => {
    expect(clockText(new Date(2026, 11, 13, 9, 5), "en-US").date).not.toContain(",");
  });
  it("has no leading zero on the hour, like macOS", () => {
    expect(clockText(new Date(2026, 11, 13, 20, 59), "en-US").time).toBe("8:59 PM");
    expect(clockText(new Date(2026, 11, 13, 9, 5), "en-GB").time).toBe("09:05");
  });

  it("follows the 12/24-hour setting over the locale", () => {
    expect(clockText(new Date(2026, 11, 13, 20, 59), "en-GB", true).time).toBe("8:59 pm");
    expect(clockText(new Date(2026, 11, 13, 20, 59), "en-US", false).time).toBe("20:59");
  });
  it("ticks on the minute", () => {
    expect(msToNextMinute(new Date(2026, 11, 13, 20, 32, 59, 500))).toBe(500);
    expect(msToNextMinute(new Date(2026, 11, 13, 20, 32, 0, 0))).toBe(60_000);
  });
});
