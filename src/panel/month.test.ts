import { describe, expect, it } from "vitest";
import { monthGrid, weekdays, shiftMonth } from "./month";

it("keeps month navigation inside short months and crosses years", () => {
  expect(shiftMonth(new Date(2024, 0, 31), 1)).toEqual(new Date(2024, 1, 29));
  expect(shiftMonth(new Date(2025, 2, 31), -1)).toEqual(new Date(2025, 1, 28));
  expect(shiftMonth(new Date(2025, 0, 1), -1)).toEqual(new Date(2024, 11, 1));
});

describe("monthGrid", () => {
  it("starts on the week start and fills six weeks", () => {
    // December 2026 begins on a Tuesday.
    const g = monthGrid(2026, 11, 1);
    expect(g).toHaveLength(42);
    expect(g[0]).toEqual({ day: 30, month: 10, year: 2026, inMonth: false });
    expect(g[1]).toEqual({ day: 1, month: 11, year: 2026, inMonth: true });
    expect(g[41]).toEqual({ day: 10, month: 0, year: 2027, inMonth: false });
  });

  it("follows a Sunday week start", () => {
    const g = monthGrid(2026, 11, 0);
    expect(g[0].day).toBe(29);
    expect(g[2]).toMatchObject({ day: 1, inMonth: true });
  });

  it("puts the 1st in the first cell when the month begins on the week start", () => {
    // February 2027 begins on a Monday.
    expect(monthGrid(2027, 1, 1)[0]).toEqual({ day: 1, month: 1, year: 2027, inMonth: true });
  });
});

describe("weekdays", () => {
  it("rotates the short names to the week start", () => {
    expect(weekdays("en-US", 1)).toEqual(["M", "T", "W", "T", "F", "S", "S"]);
    expect(weekdays("en-US", 0)[0]).toBe("S");
  });
});
