// Dock step 1: macOS layout on Liquid Glass.
import { describe, expect, it } from "vitest";
import { barStyle, dockMetrics, dockTile, glassParams, magnifyScale } from "./settings-bar";
import { iconBox, PLATES } from "./icon";
import { PAGES } from "./settings/features";

describe("dock geometry", () => {
  it("trims the glass without changing icon size or pitch", () => {
    expect(dockMetrics(48)).toMatchObject({ tile: 48, body: 37, height: 56, pad: 4 });
    expect(dockMetrics(56)).toEqual({ tile: 56, body: 43, pad: 5, height: 66, radius: 26.4 });
    expect(dockMetrics(32)).toMatchObject({ body: 25, height: 38 });
    expect(dockMetrics(96)).toMatchObject({ body: 74, height: 112 });
    for (const t of [32, 56, 80, 96]) {
      const d = dockMetrics(t);
      expect(d.height / d.body).toBeGreaterThan(1.48);
      expect(d.height / d.body).toBeLessThan(1.56);
    }
  });
  it("reads the saved tile size, clamped to 32-96, default 56", () => {
    expect(dockTile({})).toBe(56);
    expect(dockTile({ "dock.size": 20 })).toBe(32);
    expect(dockTile({ "dock.size": 80 })).toBe(80);
  });
  it("sizes the bar and its glass from the tile", () => {
    expect(barStyle({}).height).toBe(66);
    expect(barStyle({ "dock.size": 32 }).height).toBe(38);
    expect(barStyle({}).radius).toBe(26.4);
    expect(glassParams({}).radius).toBe(26.4);
    expect(barStyle({ "general.roundness": 13 }).radius).toBe(13.2);
  });
});

describe("magnification", () => {
  it("peaks under the pointer and fades to nothing 2.5 tiles away", () => {
    expect(magnifyScale(0, 56, 0.3)).toBeCloseTo(1.3);
    expect(magnifyScale(140, 56, 0.3)).toBe(1);
    expect(magnifyScale(500, 56, 0.3)).toBe(1);
    expect(magnifyScale(70, 56, 0.3)).toBeCloseTo(1.15);
  });
  it("falls off monotonically", () => {
    let last = Infinity;
    for (let d = 0; d <= 150; d += 5) { const s = magnifyScale(d, 56, 0.3); expect(s).toBeLessThanOrEqual(last); last = s; }
  });
});

/** A w x h RGBA image painted by f(x, y) => [r, g, b, a]. */
const paint = (w: number, h: number, f: (x: number, y: number) => number[]) => {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(f(x, y), (y * w + x) * 4);
  return px;
};

describe("adaptive icon boxes", () => {
  const clear = [0, 0, 0, 0], blue = [20, 120, 220, 255];
  const disc = paint(64, 64, (x, y) => Math.hypot(x - 32, y - 32) < 18 ? blue : clear);

  it("preserves an existing tile and centers its visible bounds", () => {
    const tile = paint(64, 64, (x, y) => x >= 4 && x < 52 && y >= 8 && y < 56 ? blue : clear);
    const box = iconBox(tile, 64, 64);
    expect(box.kind).toBe("own");
    expect(box.size).toBeCloseTo(64 / 48);
    expect(box.left).toBeCloseTo(-4 / 48);
    expect(box.top).toBeCloseTo(-8 / 48);
  });

  it("samples hue for a circular logo and ignores transparent padding", () => {
    const box = iconBox(disc, 64, 64);
    expect(box.kind).toBe("tinted");
    expect(box.hue).toBe(210);
    expect(box.size * 35 / 64).toBeCloseTo(.78, 1);
  });

  it("uses contrasting backgrounds for monochrome artwork even at 32 px", () => {
    const mark = (v: number) => paint(32, 32, (x,y) => x > 4 && x < 28 && y > 6 && y < 26 ? [v,v,v,255] : clear);
    expect(iconBox(mark(240), 32, 32).kind).toBe("dark");
    expect(iconBox(mark(20), 32, 32).kind).toBe("pearl");
  });

  it("matches the approved Explorer and Firefox treatments without boxing the bin", () => {
    expect(iconBox(disc, 64, 64, "File Explorer.lnk").kind).toBe("sky");
    expect(iconBox(disc, 64, 64, "C:\\Windows\\EXPLORER.exe").kind).toBe("sky");
    expect(iconBox(disc, 64, 64, "Firefox.lnk").kind).toBe("violet");
    expect(iconBox(disc, 64, 64, "shell:RecycleBinFolder").kind).toBe("bare");
    expect(iconBox(disc, 64, 64, "MyFirefox.exe").kind).toBe("tinted");
  });

  it("retains non-square aspect ratios", () => {
    const box = iconBox(paint(64, 32, () => blue), 64, 32);
    expect(box.height).toBeCloseTo(box.size / 2);
  });

  it("handles empty icons without invalid sizing", () => {
    expect(iconBox(paint(32,32,()=>clear),32,32)).toMatchObject({kind:"bare",size:1});
  });

  it("keeps symmetric artwork exactly on its geometric center", () => {
    const box = iconBox(disc, 64, 64), unit = box.size / 64;
    expect(box.left).toBeCloseTo(.5 - 32.5 * unit, 12);
    expect(box.top).toBeCloseTo(.5 - 32.5 * unit, 12);
  });

  it("nudges padded artwork toward its opaque core, ignoring a faint shadow, by at most 2.5%", () => {
    const art = paint(64, 64, (x, y) => x >= 16 && x < 48 ? (y >= 20 && y < 52 ? blue : y >= 10 && y < 20 ? [0, 0, 0, 60] : clear) : clear);
    const box = iconBox(art, 64, 64), unit = box.size / 64;
    expect(box.left).toBeCloseTo(.5 - 32 * unit, 12);
    expect(box.top).toBeCloseTo(.5 - 31 * unit - .025, 12);
  });

  it("shifts lopsided artwork only partway toward its visual mass", () => {
    const art = paint(64, 64, (x, y) => Math.hypot(x - 32, y - 32) < 18 ? [20, 120, 220, x < 32 ? 255 : 170] : clear);
    const box = iconBox(art, 64, 64), unit = box.size / 64, shift = box.left - (.5 - 32.5 * unit);
    expect(shift).toBeGreaterThan(0);
    expect(shift).toBeLessThan(.025);
    expect(box.top).toBeCloseTo(.5 - 32.5 * unit, 12);
  });

  it("never pushes full-bleed artwork past the body edge", () => {
    const art = paint(64, 40, (x) => [20, 120, 220, x < 32 ? 255 : 170]);
    const box = iconBox(art, 64, 40, "shell:RecycleBinFolder");
    expect(box.size).toBeCloseTo(1);
    expect(box.left).toBeCloseTo(0, 12);
    expect(box.top).toBeCloseTo(.5 - 20 / 64, 12);
  });
});

describe("dock settings", () => {
  const dock = PAGES.find((p) => p.id === "dock")!;
  const ids = dock.sections.flatMap((s) => s.features.map((f) => f.id));
  it("offers the icon size and hides the connected-bar layout for now", () => {
    expect(ids).toContain("dock.size");
    expect(ids).not.toContain("general.barStyle");
  });
});

describe("plate-free Dock icons (plates come back later)", () => {
  const clear = [0, 0, 0, 0], blue = [20, 120, 220, 255];
  const disc = paint(64, 64, (x, y) => Math.hypot(x - 32, y - 32) < 18 ? blue : clear);
  const tile = paint(64, 64, (x, y) => x >= 4 && x < 52 && y >= 8 && y < 56 ? blue : clear);

  it("ships with plates off", () => expect(PLATES).toBe(false));

  it("shows every icon bare, an existing tile at full size", () => {
    for (const path of ["", "File Explorer.lnk", "Firefox.lnk", "shell:RecycleBinFolder"])
      expect(iconBox(disc, 64, 64, path, false).kind).toBe("bare");
    const box = iconBox(tile, 64, 64, "", false);
    expect(box.kind).toBe("bare");
    expect(box.size).toBeCloseTo(64 / 48);
  });

  it("sizes a bare logo by its visible bounds like the Recycle Bin", () => {
    const logo = iconBox(disc, 64, 64, "", false), bin = iconBox(disc, 64, 64, "shell:RecycleBinFolder", false);
    expect(logo.size).toBeCloseTo(bin.size);
    expect(logo.size * 35 / 64).toBeGreaterThan(.9);
  });
});

it("centers the Bin silhouette despite an asymmetric translucent shadow",()=>{
  const px=paint(64,64,(x,y)=>x>=14 && x<42 && y>=6 && y<54 ?
    [235,235,240,255] : x>=12 && x<55 && y>=9 && y<61 ? [0,0,0,80] : [0,0,0,0]);
  const b=iconBox(px,64,64,"shell:RecycleBinFolder",false);
  expect(b.left+28*b.size/64).toBeCloseTo(.5,8);
  expect(b.top+30*b.size/64).toBeCloseTo(.5,8);
});
