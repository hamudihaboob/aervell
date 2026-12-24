import { expect, it } from "vitest";
import { clockText, tickOpacity } from "./Clock";

it("shows the widget clock in the chosen 12 or 24-hour format", () => {
  expect(clockText(new Date(2026, 11, 18, 15, 41), true)).toBe("3:41");
  expect(clockText(new Date(2026, 11, 18, 0, 5), true)).toBe("12:05");
  expect(clockText(new Date(2026, 11, 18, 15, 41), false)).toBe("15:41");
  expect(clockText(new Date(2026, 11, 18, 9, 5), false)).toBe("09:05");
});

it("turns the seconds trail at the full minute instead of starting it over", () => {
  for (const [from, to] of [[58, 59], [59, 0], [0, 1]]) {
    expect(tickOpacity(to, to)).toBeCloseTo(.98);
    for (let i = 0; i < 60; i++) if (i !== to) expect(Math.abs(tickOpacity(i, to) - tickOpacity(i, from))).toBeLessThan(.02);
  }
});
