import { describe, expect, it } from "vitest";
import { parts, rate } from "./format";

describe("widget numbers", () => {
  it("rate_picks_a_unit", () => {
    expect(rate(0)).toBe("0 KB/s");
    expect(rate(900)).toBe("0.9 KB/s");
    expect(rate(250_000)).toBe("250 KB/s");
    expect(rate(3_500_000)).toBe("3.5 MB/s");
    expect(rate(150_000_000)).toBe("150 MB/s");
    expect(rate(1_200_000_000)).toBe("1.2 GB/s");
    expect(rate(999_999)).toBe("1 MB/s");
  });
  it("parts_split_number_from_unit", () => {
    expect(parts("3.3 MB/s")).toEqual(["3.3", "MB/s"]);
    expect(parts("182 GB")).toEqual(["182", "GB"]);
    expect(parts("EN")).toEqual(["EN", ""]);
    expect(parts("Muted now")).toEqual(["Muted now", ""]);
  });
});
