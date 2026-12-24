import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { tintSolid } from "./look";

it("uses a floating-point corner multiplier even when popup stretch is exactly one", async () => {
  const { cornerProfile, fragmentShader } = await import("./glass");
  for (const kind of ["popup", "dock"] as const) {
    const source = fragmentShader(cornerProfile(kind));
    expect(source.match(/vec2 radii = .*/)?.[0]).toMatch(/vec2\(float\([\d.]+\) \* r\)/);
  }
});

it("only tints manually selected Solid when transparency is allowed", () => {
  expect(tintSolid("Solid", "manual")).toBe(true);
  expect(tintSolid("Solid", "transparency")).toBe(false);
  expect(tintSolid("Eco", "manual")).toBe(false);
  expect(tintSolid("Glass", "normal")).toBe(false);
});

it("shares the surface and edge across dock, panels and Network", () => {
  for (const path of ["./motion.css", "./styles.css", "./widgets/network.css"]) {
    const css = readFileSync(new URL(path, import.meta.url), "utf8");
    expect(css).toContain("var(--solid-surface)");
    expect(css).toContain("var(--solid-edge)");
  }
});

it("draws the Dock with macOS's 1.55 curve at its own corner (Dock step 1)", async () => {
  const { cornerProfile } = await import("./glass");
  const css = readFileSync(new URL("./motion.css", import.meta.url), "utf8");
  const profile = cornerProfile("dock");
  expect(profile.stretch).toBe(1);
  expect(profile.power).toBeCloseTo(2 ** 1.55);
  expect(css).not.toContain("superellipse(1.09)");
  expect(css).not.toContain("* 24 / 22");
});

it("draws popups and their inset modules with Tahoe's 1.55 curve in CSS and the shader", async () => {
  const { cornerProfile } = await import("./glass");
  const profile = cornerProfile("popup");
  expect(profile.stretch).toBe(1);
  expect(profile.power).toBeCloseTo(2 ** 1.55);
  const motion = readFileSync(new URL("./motion.css", import.meta.url), "utf8");
  expect(motion).toContain("corner-shape: superellipse(1.55)");
  expect(motion).toContain("var(--inset-corner)");
});

it("uses the top menu radius for dock actions, top menus and their submenus", () => {
  const css = readFileSync(new URL("./panel/panel.css", import.meta.url), "utf8");
  expect(css).toContain(":root :is(.left-menu .panel, .panel.dock-menu)");
  expect(css).toContain(":root :is(.left-menu .mlist, .left-menu .morph-fill, .panel.dock-menu)");
  expect(css).toMatch(/\.panel\.dock-menu\)\s*\{\s*--surface-corner: var\(--r-menu\)/);
});

it("shares the dock finish across tiles, menus and tooltips", async () => {
  const { cornerProfile, fragmentShader } = await import("./glass");
  for (const surface of ["dock", "popup"] as const) {
    const source = fragmentShader(cornerProfile(surface));
    const finish = source.slice(source.indexOf("float veil ="), source.indexOf("float band ="));
    expect(finish).toContain("float fE =");
    expect(finish).not.toMatch(/popup|pills\[|dockGlass|veil = max/);
  }
});

it("limits side shading to the rim and skips distant gradient samples", async () => {
  const { cornerProfile, fragmentShader } = await import("./glass");
  for (const surface of ["popup", "dock"] as const) {
    const source = fragmentShader(cornerProfile(surface));
    expect(source).toContain("smoothstep(-2. * dpr, 0., dn)");
    expect(source).toContain("d >= -bz - 3. * dpr && d < 3. * dpr");
  }
});

it("casts Control Center tile shadows from every tile with the MacShell token values", async () => {
  const { cornerProfile, fragmentShader } = await import("./glass");
  const { SHADOW } = await import("./ui/tokens");
  expect(SHADOW).toEqual({ offset: 3, inset: 2, reach: 9, alpha: 0.135 });
  const source = fragmentShader(cornerProfile("popup"));
  // Union over all tiles, so a neighbour's nearer edge never cuts a shadow at the midline of the gap.
  const body = source.slice(source.indexOf("float tileShadow"), source.indexOf("int popupOwner"));
  expect(body).toMatch(/for \(int i = 0;/);
  expect(body).not.toContain("popupOwner");
  expect(body).toContain(SHADOW.alpha.toFixed(3));
});
