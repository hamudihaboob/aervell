import { describe, expect, it } from "vitest";
import { reach } from "./Desk";

describe("reach", () => {
  it("goes all the way when the target is free", () => expect(reach(0, 300, () => true)).toBe(300));
  it("stops against an obstacle, never inside it", () => {
    const v = reach(0, 300, x => x <= 120);
    expect(v).toBeLessThanOrEqual(120);
    expect(v).toBeGreaterThanOrEqual(119);
  });
  it("works backwards", () => {
    const v = reach(300, 0, x => x >= 80);
    expect(v).toBeGreaterThanOrEqual(80);
    expect(v).toBeLessThanOrEqual(81);
  });
});
