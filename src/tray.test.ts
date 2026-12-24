import { describe, expect, it } from "vitest";
import { trayColumns, trayPoint } from "./tray";

describe("trayColumns", () => {
  it("keeps 4 columns up to 16 icons", () => {
    expect([0, 1, 11, 16].map(trayColumns)).toEqual([4, 4, 4, 4]);
  });
  it("grows wider, never past 6 rows, up to 8 columns", () => {
    expect([17, 25, 26, 36, 37, 42, 43, 48].map(trayColumns)).toEqual([5, 5, 6, 6, 7, 7, 8, 8]);
    for (let n = 1; n <= 48; n++) expect(Math.ceil(n / trayColumns(n))).toBeLessThanOrEqual(6);
  });
  it("stops at 8 columns and scrolls past 48 icons", () => {
    expect([49, 120].map(trayColumns)).toEqual([8, 8]);
  });
});

describe("tray context menu anchor", () => {
  const box = {left:123.5,top:18.25,width:38,height:38};
  it("uses the actual click within the icon", () => {
    expect(trayPoint(box, 129, 25)).toEqual([129,25]);
  });
  it("anchors keyboard requests to the icon instead of the screen corner", () => {
    expect(trayPoint(box, 0, 0)).toEqual([142.5,37.25]);
    expect(trayPoint(box)).toEqual([142.5,37.25]);
  });
});
